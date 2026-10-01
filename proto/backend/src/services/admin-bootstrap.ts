import { prisma } from '../prisma.js';

// Local operator workflow only. Never route this function through GraphQL.
export async function bootstrapAdmin(userId: string, email: string) {
  return prisma.$transaction(async db => {
    if (await db.user.count({ where: { role: 'ADMIN' } })) throw new Error('An admin already exists');
    const user = await db.user.findUnique({ where: { id: userId }, select: { id: true, email: true } });
    if (!user || user.email !== email) throw new Error('User ID and email must match an existing account');
    await db.user.update({ where: { id: userId }, data: { role: 'ADMIN' } });
    return user.id;
  });
}
