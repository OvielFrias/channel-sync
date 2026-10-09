import { seedDemoEnvironment } from '../src/services/seed-data.js';
import { prisma } from '../src/prisma.js';

try {
  console.log('Seeding demo environment...');
  const res = await seedDemoEnvironment();
  console.log('Demo environment seeded successfully!', res);
} catch (error) {
  console.error('Seed failed:', error);
  process.exitCode = 1;
} finally {
  await prisma.$disconnect();
}
