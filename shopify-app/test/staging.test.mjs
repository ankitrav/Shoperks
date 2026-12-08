// WP15 (docs/v2/STAGING.md 4): scripts/guard-prod.sh, scripts/build-staging.sh, scripts/staging-fill.sh,
// scripts/confirm-prod.mjs, the npm scripts and both app configs. Local only: every guarded command runs
// with GUARD_DRY_RUN=1 (checked, never executed); no CLI is called.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const ROOT = resolve('..');
const S = (f) => join(ROOT, 'scripts', f);
const PROD_REF = 'uaokecumrzewyrtxzxov';
const PROD_ID = 'f8fafa2631a520fdb037fa9649af2d95';
const DEV_ID = '638b85987e4955599379b57b398ed873';
const STG = 'abcdefghijklmnopqrst';
const tmp = mkdtempSync(join(tmpdir(), 'shoperks-staging-'));
const DEV_TOML = join(ROOT, 'shopify-app/shopify.app.shoperks-dev.toml');
const PROD_TOML = join(ROOT, 'shopify-app/shopify.app.shoperks.toml');
const JSX = join(ROOT, 'shopify-app/extensions/thank-you-perks/src/ThankYou.jsx');

const envFile = (over = {}) => {
  const v = { STAGING_SUPABASE_REF: STG, STAGING_SHOPIFY_API_KEY: DEV_ID, STAGING_PORTAL_ORIGIN: 'https://shoperks-staging.vercel.app',
    STAGING_VERCEL_PROJECT_ID: 'prj_staging123', STAGING_VERCEL_ORG_ID: 'team_x', STAGING_HOST_STORE: 'shoperks-staging.myshopify.com',
    STAGING_ADV_STORE: '', PROD_VERCEL_PROJECT_ID: 'prj_prod999', ...over };
  const p = join(tmp, `env-${Math.random().toString(36).slice(2)}`);
  writeFileSync(p, Object.entries(v).map(([k, x]) => `${k}=${x}`).join('\n') + '\n');
  return p;
};
const ENV = envFile();
const run = (cmd, args, env = {}) => {
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, SHOPERKS_I_MEAN_PROD: '', VERCEL_PROJECT_ID: '',
    VERCEL_ORG_ID: '', SUPABASE_PROJECT_REF: '', SHOPERKS_CONFIRM_PROD: '', ...env } });
  return { code: r.status, out: (r.stdout || '') + (r.stderr || '') };
};
const guard = (args, env = {}) => run(S('guard-prod.sh'), args, { GUARD_DRY_RUN: '1', SHOPERKS_STAGING_ENV: ENV, ...env });

// Filled copies of the two placeholder files (what staging-fill.sh produces).
const filledToml = join(tmp, 'shopify.app.filled.toml');
const filledJsx = join(tmp, 'ThankYou.filled.jsx');
// The committed files may already be filled with the real staging ref (STAGING.md 2: the filled diff is
// committed), so the copies are reset to the placeholder first; the production ref is never touched.
const unfill = (src, dst) => writeFileSync(dst, readFileSync(src, 'utf8')
  .replace(/https:\/\/(?!uaokecumrzewyrtxzxov)[a-z]{20}\.supabase\.co/g, 'https://STAGING_SUPABASE_REF.supabase.co'));
unfill(DEV_TOML, filledToml);
unfill(JSX, filledJsx);
const fill = run(S('staging-fill.sh'), [], { SHOPERKS_STAGING_ENV: ENV, STAGING_TOML: filledToml, STAGING_JSX: filledJsx });

test('guard: any production identifier on the command line is refused', () => {
  for (const bad of [PROD_REF, PROD_ID, 'shoperks-dtpxf0et.myshopify.com', 'SHOPERKS-DTPXF0ET', 'shoperks-website', 'prj_prod999']) {
    const r = guard(['psql', `postgres://x@db.${bad}.supabase.co`]);
    assert.equal(r.code, 1, bad);
    assert.match(r.out, /REFUSED/);
  }
  assert.equal(guard(['echo', 'hello']).code, 0);
});
test('guard: SHOPERKS_I_MEAN_PROD=1 lets a person through', () => {
  const r = guard(['supabase', 'db', 'push', '--project-ref', PROD_REF], { SHOPERKS_I_MEAN_PROD: '1' });
  assert.equal(r.code, 0);
  assert.match(r.out, /checks skipped/);
});
test('guard: production ids in VERCEL_PROJECT_ID or SUPABASE_PROJECT_REF are refused', () => {
  assert.equal(guard(['echo'], { VERCEL_PROJECT_ID: 'prj_prod999' }).code, 1);
  assert.equal(guard(['echo'], { SUPABASE_PROJECT_REF: PROD_REF }).code, 1);
});
test('guard: shopify needs --config and the Shoperks Dev app', () => {
  assert.match(guard(['shopify', 'app', 'deploy']).out, /must name --config/);
  assert.equal(guard(['shopify', 'app', 'deploy']).code, 1);
  const prod = guard(['shopify', 'app', 'deploy', '--config', 'shoperks']);
  assert.equal(prod.code, 1);
  assert.match(prod.out, /production identifier/);
  assert.equal(guard(['npx', 'shopify', 'app', 'info', '--config=shoperks']).code, 1);
  assert.equal(guard(['shopify', 'version']).code, 0);
});
test('guard: placeholders in the committed dev toml or extension block dev/deploy', () => {
  const placeholders = /STAGING_SUPABASE_REF/.test(readFileSync(DEV_TOML, 'utf8'));
  const r = guard(['shopify', 'app', 'deploy', '--config', 'shoperks-dev']);
  if (placeholders) { assert.equal(r.code, 1); assert.match(r.out, /placeholders/); }
  const r2 = guard(['shopify', 'app', 'deploy', '--config', filledToml]);
  if (/STAGING_SUPABASE_REF\.supabase/.test(readFileSync(JSX, 'utf8'))) { assert.equal(r2.code, 1); assert.match(r2.out, /extension staging endpoint/); }
});
test('staging-fill fills both files; guard then allows dev and deploy of the dev app', () => {
  assert.equal(fill.code, 0, fill.out);
  const toml = readFileSync(filledToml, 'utf8');
  const jsx = readFileSync(filledJsx, 'utf8');
  assert.doesNotMatch(toml, /STAGING_SUPABASE_REF|REPLACE_WITH/);
  assert.match(toml, new RegExp(`https://${STG}\\.supabase\\.co/functions/v1/gdpr`));
  assert.match(jsx, new RegExp(`api: "https://${STG}\\.supabase\\.co/functions/v1"`));
  assert.match(jsx, /api: "https:\/\/uaokecumrzewyrtxzxov\.supabase\.co\/functions\/v1"/, 'prod entry untouched');
  const env = { GUARD_EXTENSION_JSX: filledJsx };
  for (const sub of ['dev', 'deploy', 'info']) assert.equal(guard(['shopify', 'app', sub, '--config', filledToml], env).code, 0, sub);
  assert.equal(guard(['shopify', 'app', 'dev', '--config', filledToml, '--store', 'shoperks-staging'], env).code, 0);
  assert.equal(guard(['shopify', 'app', 'dev', '--config', filledToml, '--store', 'someone-else.myshopify.com'], env).code, 1);
  assert.equal(guard(['shopify', 'app', 'deploy', '--config', filledToml, '--client-id', 'a'.repeat(32)], env).code, 1);
  // A different staging ref in .env.staging than in the files: refused.
  assert.equal(guard(['shopify', 'app', 'deploy', '--config', filledToml], { ...env, SHOPERKS_STAGING_ENV: envFile({ STAGING_SUPABASE_REF: 'zyxwvutsrqponmlkjihg' }) }).code, 1);
  // URL auto-update switched on: refused.
  const auto = join(tmp, 'auto.toml');
  writeFileSync(auto, toml.replace('automatically_update_urls_on_dev = false', 'automatically_update_urls_on_dev = true'));
  assert.match(guard(['shopify', 'app', 'dev', '--config', auto], env).out, /automatically_update_urls_on_dev/);
  // Another app's client id: refused.
  const other = join(tmp, 'other.toml');
  writeFileSync(other, toml.replace(DEV_ID, 'b'.repeat(32)));
  assert.match(guard(['shopify', 'app', 'deploy', '--config', other], env).out, /not the Shoperks Dev app/);
});
test('guard: supabase must target the staging project', () => {
  assert.equal(guard(['supabase', 'functions', 'deploy', 'api', '--project-ref', STG]).code, 0);
  assert.equal(guard(['supabase', 'secrets', 'set', 'X=1', `--project-ref=${STG}`]).code, 0);
  assert.equal(guard(['supabase', 'functions', 'deploy', 'api', '--project-ref', PROD_REF]).code, 1);
  assert.match(guard(['supabase', 'functions', 'deploy', '--project-ref', 'zyxwvutsrqponmlkjihg']).out, /not the staging project/);
  assert.equal(guard(['supabase', 'db', 'push', '--db-url', `postgresql://postgres.${STG}:pw@aws-0-ap-south-1.pooler.supabase.com:6543/postgres`]).code, 0);
  assert.equal(guard(['supabase', 'db', 'push', '--db-url', 'postgresql://postgres:pw@db.zyxwvutsrqponmlkjihg.supabase.co:5432/postgres']).code, 1);
  if (!existsSync(join(ROOT, 'supabase/.temp/project-ref'))) {
    assert.match(guard(['supabase', 'db', 'push']).out, /no linked project/);
  }
  assert.equal(guard(['supabase', 'db', 'reset', '--linked']).code, 1);
  for (const local of [['start'], ['status'], ['db', 'reset'], ['functions', 'serve'], ['migration', 'new', 'x'], ['gen', 'types', '--local']]) {
    assert.equal(guard(['supabase', ...local]).code, 0, local.join(' '));
  }
  assert.match(guard(['supabase', 'functions', 'deploy', '--project-ref', STG], { SHOPERKS_STAGING_ENV: envFile({ STAGING_SUPABASE_REF: '' }) }).out, /not set/);
});
test('guard: vercel only with the staging project id, never a folder with production ids', () => {
  const ok = { VERCEL_PROJECT_ID: 'prj_staging123', VERCEL_ORG_ID: 'team_x' };
  assert.match(guard(['vercel', 'deploy', 'dist-staging', '--prod']).out, /VERCEL_PROJECT_ID must be the staging project/);
  assert.equal(guard(['vercel', 'deploy', '--prod'], { ...ok, VERCEL_PROJECT_ID: 'prj_other' }).code, 1);
  assert.equal(guard(['vercel', 'deploy', '--prod'], { ...ok, VERCEL_ORG_ID: '' }).code, 1);
  assert.equal(guard(['vercel', 'deploy', '--prod'], ok).code, 0);
  const r = guard(['vercel', 'deploy', join(ROOT, 'portal-site'), '--prod'], ok);
  assert.equal(r.code, 1);
  assert.match(r.out, /contains a production identifier/);
  assert.equal(guard(['vercel', 'deploy'], { ...ok, SHOPERKS_STAGING_ENV: envFile({ STAGING_VERCEL_PROJECT_ID: 'prj_prod999' }) }).code, 1);
});
test('guard: without .env.staging every shopify, supabase and vercel command is refused', () => {
  const env = { SHOPERKS_STAGING_ENV: join(tmp, 'missing.env'), VERCEL_PROJECT_ID: 'prj_staging123', VERCEL_ORG_ID: 'x' };
  for (const c of [['shopify', 'app', 'info', '--config', 'shoperks-dev'], ['supabase', 'functions', 'deploy', '--project-ref', STG], ['vercel', 'deploy']]) {
    const r = guard(c, env);
    assert.equal(r.code, 1, c.join(' '));
    assert.match(r.out, /no .*missing\.env/);
  }
});

const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
test('build-staging: staging output has zero production refs or client ids, and staging endpoints', () => {
  const out = join(tmp, 'dist-staging');
  const r = run(S('build-staging.sh'), [], { SHOPERKS_STAGING_ENV: ENV, DIST_STAGING: out });
  assert.equal(r.code, 0, r.out);
  const files = walk(out);
  for (const f of files) {
    const text = readFileSync(f, 'latin1');
    assert.ok(!text.includes(PROD_REF), `${f} contains the prod ref`);
    assert.ok(!text.includes(PROD_ID), `${f} contains the prod client id`);
  }
  assert.match(readFileSync(join(out, 'rewards.html'), 'utf8'), new RegExp(`const API = "https://${STG}\\.supabase\\.co/functions/v1/api"`));
  assert.ok(existsSync(join(out, 'rewards-privacy.html')));
  assert.match(readFileSync(join(out, 'app/index.html'), 'utf8'), new RegExp(`<meta name="shopify-api-key" content="${DEV_ID}">`));
  const v = JSON.parse(readFileSync(join(out, 'vercel.json'), 'utf8'));
  assert.equal(v.rewrites.find((x) => x.source === '/api/admin/:path*').destination, `https://${STG}.supabase.co/functions/v1/admin/:path*`);
  assert.ok(v.headers.some((h) => h.headers.some((x) => x.key === 'X-Robots-Tag')));
  // The production files are untouched by a staging build.
  assert.equal(spawnSync('git', ['-C', ROOT, 'diff', '--quiet', '--', 'portal-site'], { encoding: 'utf8' }).status, 0);
});
test('build-staging: refuses without a staging ref or with production values', () => {
  for (const over of [{ STAGING_SUPABASE_REF: '' }, { STAGING_SUPABASE_REF: PROD_REF }, { STAGING_SHOPIFY_API_KEY: PROD_ID }]) {
    const r = run(S('build-staging.sh'), [], { SHOPERKS_STAGING_ENV: envFile(over), DIST_STAGING: join(tmp, 'never') });
    assert.equal(r.code, 1, JSON.stringify(over));
    assert.equal(existsSync(join(tmp, 'never')), false);
  }
  assert.equal(run(S('build-staging.sh'), [], { SHOPERKS_STAGING_ENV: ENV, DIST_STAGING: join(ROOT, 'portal-site') }).code, 1);
});

test('confirm-prod: production deploy needs SHOPERKS_CONFIRM_PROD = the production handle', () => {
  const c = (env) => run('node', [S('confirm-prod.mjs')], env);
  assert.equal(c({}).code, 1);
  assert.match(c({}).out, /REFUSED.*LIVE/s);
  assert.equal(c({ SHOPERKS_CONFIRM_PROD: '1' }).code, 1);
  assert.equal(c({ SHOPERKS_CONFIRM_PROD: 'shoperks-dev' }).code, 1);
  assert.equal(c({ SHOPERKS_CONFIRM_PROD: 'shoperks-rewards' }).code, 0);
  assert.equal(c({ SHOPERKS_CONFIRM_PROD: 'shoperks-dev', CONFIRM_PROD_TOML: DEV_TOML }).code, 1, 'dev config is not the production app');
});

test('npm scripts: every Shopify command names --config; production only behind :prod and confirm-prod', () => {
  const { scripts } = JSON.parse(readFileSync('package.json', 'utf8'));
  const shopifyScripts = Object.entries(scripts).filter(([, s]) => /\bshopify\s/.test(s));
  assert.ok(shopifyScripts.length >= 5);
  for (const [name, s] of shopifyScripts) {
    assert.match(s, /--config (shoperks-dev|shoperks)\b/, `${name} names its config`);
    if (/--config shoperks(?!-)/.test(s)) {
      assert.match(name, /:prod$/, `${name} targets production, so it must be named :prod`);
      if (/\bdeploy\b|\bdev\b|\brelease\b/.test(s)) assert.match(s, /^node \.\.\/scripts\/confirm-prod\.mjs && /, `${name} needs confirm-prod`);
    } else {
      assert.match(s, /^\.\.\/scripts\/guard-prod\.sh shopify /, `${name} runs through guard-prod`);
    }
  }
  assert.match(scripts.dev, /shopify app dev --config shoperks-dev$/);
  assert.match(scripts['deploy:staging'], /shopify app deploy --config shoperks-dev$/);
  assert.match(scripts.deploy, /exit 1$/, 'plain deploy refuses');
  assert.equal(spawnSync('npm', ['run', '--silent', 'deploy'], { encoding: 'utf8' }).status !== 0, true);
});

test('app configs: dev app has no production ids and never updates URLs; production URLs never auto-update', () => {
  const dev = readFileSync(DEV_TOML, 'utf8');
  const prod = readFileSync(PROD_TOML, 'utf8');
  assert.ok(!dev.includes(PROD_REF) && !dev.includes(PROD_ID));
  assert.match(dev, new RegExp(`^client_id = "${DEV_ID}"$`, 'm'));
  assert.match(dev, /^handle = "shoperks-dev"$/m);
  assert.match(dev, /^automatically_update_urls_on_dev = false$/m);
  assert.match(dev, /^dev_store_url = "shoperks-staging\.myshopify\.com"$/m);
  // Profile U1 (scopes "") or U2 (read_orders + optional write_discounts + order webhooks to staging only).
  const u2 = /^scopes = "read_orders"$/m.test(dev);
  if (u2) {
    assert.match(dev, /^optional_scopes = \[ "write_discounts" \]$/m, 'profile U2: write_discounts optional');
    assert.match(dev, /^\s*topics = \[ "orders\/create", "orders\/paid", "orders\/cancelled" \]$/m, 'profile U2: order webhooks');
    assert.match(dev, /^\s*topics = \[ "refunds\/create" \]$/m, 'profile U2: refund webhook');
    for (const uri of dev.match(/^\s*uri = ".*"$/gm)) assert.match(uri, /xkzvpkompvtdgudtxmls\.supabase\.co/, 'webhooks go to staging');
  } else {
    assert.match(dev, /^scopes = ""$/m, 'profile U1 active');
  }
  // U1 + U2 submission (docs/v2/SUBMISSION_PLAN_U1U2.md): production uses profile U2, webhooks to production only.
  assert.match(prod, /^scopes = "read_orders"$/m, 'production app: profile U2');
  assert.match(prod, /^optional_scopes = \[ "write_discounts" \]$/m, 'production app: write_discounts optional');
  for (const uri of prod.match(/^\s*uri = ".*"$/gm)) assert.match(uri, new RegExp(`${PROD_REF}\\.supabase\\.co`), 'production webhooks go to production');
  assert.match(prod, new RegExp(`^client_id = "${PROD_ID}"$`, 'm'));
  assert.match(prod, /^automatically_update_urls_on_dev = false$/m);
  assert.doesNotMatch(prod + dev, /automatically_update_urls_on_dev = true/);
  assert.doesNotMatch(dev + readFileSync(S('guard-prod.sh'), 'utf8') + readFileSync(S('build-staging.sh'), 'utf8'), /—/);
});
