import { connect as connectTls, type TLSSocket } from 'node:tls';
import { frontendPublicUrl, frontendOrigin, apiPublicUrl } from './public-url.js';

const smtpConfiguration = () => {
  const host = process.env.SMTP_HOST?.trim();
  const username = process.env.SMTP_USER;
  const password = process.env.SMTP_PASSWORD;
  const from = process.env.SMTP_FROM?.trim();
  if (!host || !username || !password || !from) return null;
  const port = Number(process.env.SMTP_PORT || 465);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SMTP_PORT must be a valid port number');
  return { host, port, username, password, from };
};

export function passwordResetEmailConfigured(): boolean {
  return smtpConfiguration() !== null;
}

type SmtpReply = { code: number; lines: string[] };

/** A small implicit-TLS SMTP client, using Node's built-in TLS support. */
class SmtpConnection {
  private buffer = '';
  private lines: string[] = [];
  private waiters: Array<{ resolve: (line: string) => void; reject: (error: Error) => void }> = [];

  constructor(private readonly socket: TLSSocket) {
    socket.setTimeout(15_000, () => socket.destroy(new Error('SMTP connection timed out')));
    socket.on('data', chunk => {
      this.buffer += chunk.toString('utf8');
      let newline: number;
      while ((newline = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, newline).replace(/\r$/, '');
        this.buffer = this.buffer.slice(newline + 1);
        const waiter = this.waiters.shift();
        if (waiter) waiter.resolve(line);
        else this.lines.push(line);
      }
    });
    socket.on('error', error => {
      for (const waiter of this.waiters.splice(0)) waiter.reject(error);
    });
    socket.on('close', () => {
      for (const waiter of this.waiters.splice(0)) waiter.reject(new Error('SMTP connection closed'));
    });
  }

  private readLine(): Promise<string> {
    const line = this.lines.shift();
    if (line !== undefined) return Promise.resolve(line);
    return new Promise((resolve, reject) => this.waiters.push({ resolve, reject }));
  }

  async reply(): Promise<SmtpReply> {
    const lines: string[] = [];
    let code: number | undefined;
    while (true) {
      const line = await this.readLine();
      const match = /^(\d{3})([ -])/.exec(line);
      if (!match) throw new Error('Invalid SMTP reply');
      code ??= Number(match[1]);
      if (Number(match[1]) !== code) throw new Error('Inconsistent SMTP reply');
      lines.push(line.slice(4));
      if (match[2] === ' ') return { code, lines };
    }
  }

  async command(value: string, expected: number): Promise<SmtpReply> {
    this.socket.write(value + '\r\n');
    const response = await this.reply();
    if (response.code !== expected) throw new Error(`SMTP command failed (${response.code})`);
    return response;
  }
}

function encodedHeader(value: string): string {
  return `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;
}

export async function sendPasswordResetEmail(email: string, resetUrl: string): Promise<void> {
  const config = smtpConfiguration();
  if (!config) throw new Error('Password reset email is not configured');
  const fromAddress = /<([^<>]+)>/.exec(config.from)?.[1] ?? config.from;
  if (!/^[^\s<>@]+@[^\s<>@]+$/.test(fromAddress) || /[\r\n]/.test(config.from)) {
    throw new Error('SMTP_FROM must contain a valid email address');
  }

  const socket = connectTls({ host: config.host, port: config.port, servername: config.host });
  const smtp = new SmtpConnection(socket);
  try {
    await new Promise<void>((resolve, reject) => {
      socket.once('secureConnect', resolve);
      socket.once('error', reject);
    });
    const greeting = await smtp.reply();
    if (greeting.code !== 220) throw new Error(`SMTP greeting failed (${greeting.code})`);
    await smtp.command(`EHLO ${process.env.SMTP_HELO_NAME || 'channelsync.local'}`, 250);
    await smtp.command('AUTH LOGIN', 334);
    await smtp.command(Buffer.from(config.username).toString('base64'), 334);
    await smtp.command(Buffer.from(config.password).toString('base64'), 235);
    await smtp.command(`MAIL FROM:<${fromAddress}>`, 250);
    await smtp.command(`RCPT TO:<${email}>`, 250);
    await smtp.command('DATA', 354);

    const text = [
      'We received a request to reset the password for your ChannelSync account.',
      '',
      `Use this one-time link within 30 minutes: ${resetUrl}`,
      '',
      'If you did not request this, you can ignore this email.',
    ].join('\r\n');
    const message = [
      `From: ${config.from}`,
      `To: ${email}`,
      `Subject: ${encodedHeader('Reset your ChannelSync password')}`,
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(text, 'utf8').toString('base64').match(/.{1,76}/g)?.join('\r\n') ?? '',
      '.',
    ].join('\r\n');
    socket.write(message + '\r\n');
    const accepted = await smtp.reply();
    if (accepted.code !== 250) throw new Error(`SMTP message rejected (${accepted.code})`);
    await smtp.command('QUIT', 221);
  } finally {
    socket.destroy();
  }
}

export function passwordResetLink(token: string): string {
  const origin = frontendPublicUrl() || frontendOrigin() || apiPublicUrl();
  if (!origin) throw new Error('Set FRONTEND_ORIGIN or API_PUBLIC_URL to build password reset links');
  const url = new URL('/reset-password', origin);
  if (process.env.NODE_ENV === 'production' && url.protocol !== 'https:') {
    throw new Error('Password reset links must use HTTPS in production');
  }
  url.hash = token;
  return url.toString();
}
