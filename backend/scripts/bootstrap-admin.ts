import { bootstrapAdmin } from '../src/services/admin-bootstrap.js';
import { prisma } from '../src/prisma.js';

const [userId, email] = process.argv.slice(2);
try {
  if (!userId || !email) throw new Error('Usage: npm run admin:bootstrap -- <existing-user-id> <exact-email>');
  await bootstrapAdmin(userId, email);
  console.log('Selected account promoted to ADMIN.');
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Admin bootstrap failed');
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
