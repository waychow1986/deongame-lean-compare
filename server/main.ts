import { buildApp } from './app.js';
import { createPool, dbSchema, migrate, waitForDb } from './db.js';
import { logger } from './log.js';

process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'uncaught exception');
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  logger.fatal({ err }, 'unhandled rejection');
  process.exit(1);
});

async function main(): Promise<void> {
  const db = createPool();
  await waitForDb(db);
  await migrate(db, dbSchema());
  const { app } = await buildApp({
    db,
    botDelayMs: Number(process.env.BOT_DELAY_MS ?? 600),
    pokerNextHandDelayMs: Number(process.env.POKER_NEXT_HAND_DELAY_MS ?? 5000),
    dealControlKey: process.env.AIDH_SECRET_DEAL_CONTROL_KEY || undefined,
  });
  const port = Number(process.env.PORT ?? 8080);
  await app.listen({ port, host: '0.0.0.0' });
  logger.info({ port }, 'server listening');
}

main().catch((err) => {
  logger.fatal({ err }, 'startup failed');
  process.exit(1);
});
