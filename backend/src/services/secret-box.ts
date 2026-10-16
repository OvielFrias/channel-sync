import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

// Third-party secrets (Shopify app secrets, access tokens) are encrypted at rest
// so a copied database file does not grant store access. AES-256-GCM, stored as
// base64(iv | authTag | cipherText).
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

function encryptionKey(): Buffer {
  const key = Buffer.from(process.env.CREDENTIAL_ENCRYPTION_KEY ?? '', 'base64');
  if (key.length !== 32) throw new Error('CREDENTIAL_ENCRYPTION_KEY must be 32 random bytes, base64-encoded');
  return key;
}

export function encryptSecret(plainText: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const cipherText = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), cipherText]).toString('base64');
}

export function decryptSecret(stored: string): string {
  const bytes = Buffer.from(stored, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), bytes.subarray(0, IV_BYTES));
  decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + AUTH_TAG_BYTES));
  return Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + AUTH_TAG_BYTES)), decipher.final()]).toString('utf8');
}
