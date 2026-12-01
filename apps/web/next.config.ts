import type { NextConfig } from 'next';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Monorepo: the one .env file lives at the repo root, not in apps/web.
// On Vercel there is no .env file; variables come from the project settings.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const envFile = `${repoRoot}.env`;
if (existsSync(envFile)) process.loadEnvFile(envFile);

const config: NextConfig = {
  outputFileTracingRoot: repoRoot,
  serverExternalPackages: ['postgres'],
  agentRules: false, // don't write an AGENTS.md into the repo on `next dev`
};

export default config;
