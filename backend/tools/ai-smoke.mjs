// Sends one tiny non-streaming and one tiny streaming request through the AI
// provider configured in backend/.env. Run it with `pnpm ai:smoke` (which
// builds first). It prints the outcome only: never the key, headers or request.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';

const require = createRequire(import.meta.url);

config({
  path: fileURLToPath(new URL('../.env', import.meta.url)),
  quiet: true,
});

const { aiSmokeMain } = require('../dist/ai/ai-smoke.js');

process.exitCode = await aiSmokeMain(process.env, (line) =>
  process.stdout.write(`${line}\n`),
);
