import { startServer } from './app.js';

// No top-level `await` in this file: some Node hosts (e.g. Hostinger's
// lsnode.js) load the entry file with `require()`, which cannot load an ESM
// module that has top-level await, even on a branch that never runs in
// production — Node flags the whole module from the syntax alone
// (ERR_REQUIRE_ASYNC_MODULE). Keep every `await` inside this function body.
async function bootstrap() {
  // Load .env in development when present
  if (process.env.NODE_ENV !== 'production') {
    try {
      const { config } = await import('dotenv');
      config();
    } catch {
      // dotenv optional
    }
  }

  await startServer();
}

bootstrap().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
