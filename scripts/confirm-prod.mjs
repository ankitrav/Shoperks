#!/usr/bin/env node
// Gate in front of every production Shopify command in shopify-app/package.json (deploy:prod).
// Passes only when a person sets SHOPERKS_CONFIRM_PROD to the production app handle, e.g.
//   SHOPERKS_CONFIRM_PROD=shoperks-rewards npm run deploy:prod
// and the production config really is the production app. Prints what is about to be targeted.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const tomlPath = process.env.CONFIRM_PROD_TOML || join(root, 'shopify-app/shopify.app.shoperks.toml');
const PROD_CLIENT_ID = 'f8fafa2631a520fdb037fa9649af2d95';

const toml = readFileSync(tomlPath, 'utf8');
const field = (k) => (toml.match(new RegExp(`^${k}\\s*=\\s*"([^"]*)"`, 'm')) || [])[1] || '';
const handle = field('handle');
const clientId = field('client_id');

if (clientId !== PROD_CLIENT_ID || !handle) {
  console.error(`confirm-prod: ${tomlPath} is not the production app config (client_id ${clientId || 'missing'})`);
  process.exit(1);
}
const given = process.env.SHOPERKS_CONFIRM_PROD || '';
if (given !== handle) {
  console.error([
    'confirm-prod: REFUSED. This command targets the LIVE Shoperks app (App Store listing).',
    `  app handle ${handle}, client id ${clientId}`,
    `  To confirm, run it again with SHOPERKS_CONFIRM_PROD=${handle}`,
    '  For testing use the staging scripts instead (npm run dev, npm run deploy:staging).',
  ].join('\n'));
  process.exit(1);
}
console.error(`confirm-prod: confirmed for ${handle} (${clientId}). Re-add the app block on the Thank You page after a deploy (CLAUDE.md lesson 2).`);
