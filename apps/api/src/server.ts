import { buildApp } from './app.js';
import { env, prisma } from '@grid/core';

const app = await buildApp();

const host = process.env.HOST ?? (env.isProduction ? '0.0.0.0' : '127.0.0.1');

try {
  await app.listen({ port: env.port, host });
  app.log.info(`API listening on http://${host}:${env.port} (${env.nodeEnv})`);
  if (!process.env.RESEND_API_KEY) app.log.warn('RESEND_API_KEY missing: campaigns will pause rather than report delivery.');
  if (!process.env.GEMINI_API_KEY) app.log.warn('GEMINI_API_KEY missing: heuristic planner and template copy are active.');
  if (!process.env.GOOGLE_MAPS_API_KEY) app.log.info(`Discovery provider: OpenStreetMap Overpass (${env.overpassUrl}).`);
} catch (error) {
  app.log.error(error);
  process.exit(1);
}

const shutdown = async (signal: string) => {
  app.log.info(`${signal} received, shutting down`);
  await app.close();
  await prisma.$disconnect();
  process.exit(0);
};

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
