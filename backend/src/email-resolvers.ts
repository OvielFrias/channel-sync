import { prisma } from './prisma.js';
import type { Context } from './context.js';
import { badInput, boundedText, managedClient } from './access.js';
import { safeIntegration } from './client-resolvers.js';
import { emailPlatform, fetchEmailAccount, saveEmailAccount } from './services/email-platforms.js';

export const emailMutations = {
  // Write-only: the key is checked with the provider, stored encrypted, and never read back.
  connectEmailPlatform: async (_: unknown, args: { clientId: string; platform: string; apiKey: string }, ctx: Context) => {
    const platform = emailPlatform(args.platform);
    const apiKey = boundedText(args.apiKey, 'apiKey');
    if (platform === 'klaviyo' && !apiKey.startsWith('pk_')) {
      return badInput('Use a Klaviyo private API key. It starts with pk_.');
    }
    // Check access before calling the provider, so a caller without it triggers no outbound request.
    await managedClient(ctx, args.clientId);
    const account = await fetchEmailAccount(platform, apiKey);
    return prisma.$transaction(async db => {
      await managedClient(ctx, args.clientId, db);
      const integrationId = await saveEmailAccount(db, { clientId: args.clientId, platform, apiKey, account });
      return db.integration.findUniqueOrThrow({ where: { id: integrationId }, select: safeIntegration });
    });
  },
};
