// scripts/prod-release.sh with a fake Supabase CLI and curl: right target on every call, nothing without the word
// PROD, no secret value printed, migrations staged with the three July versions, checks that stop the release.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRIPT = join(ROOT, 'scripts/prod-release.sh');
const REF = 'uaokecumrzewyrtxzxov';
const STG = 'xkzvpkompvtdgudtxmls';
const CS = 'shpss_' + 'a'.repeat(32);

function run(step, input, { set = '', codes = {}, health = '{"ok":true,"v":7}' } = {}) {
  const d = mkdtempSync(join(tmpdir(), 'prodrel-'));
  writeFileSync(join(d, 'names'), set);
  const sb = join(d, 'supabase');
  writeFileSync(sb, `#!/usr/bin/env bash
echo "$*" >> "${d}/calls"
while [ $# -gt 0 ]; do case "$1" in
  --env-file) cp "$2" "${d}/env"; cut -d= -f1 "$2" >> "${d}/names"; cat "$2"; shift;;
  -f) cp "$2" "${d}/sql"; shift;;
  --workdir) ls "$2/supabase/migrations" > "${d}/migs" 2>/dev/null; shift;;
  list) cat "${d}/names";;
esac; shift; done
exit 0
`);
  const curl = join(d, 'curl');
  writeFileSync(curl, `#!/usr/bin/env bash
u="\${@: -1}"
case "$u" in
  */api/health) printf '%s' '${health}';;
  */gdpr|*/webhooks|*/api/admin/bootstrap) printf '${codes.fn ?? 401}';;
  *) printf '${codes.site ?? 200}';;
esac
`);
  chmodSync(sb, 0o755); chmodSync(curl, 0o755);
  const r = spawnSync('bash', [SCRIPT, step], { input, encoding: 'utf8', env: { ...process.env, SUPABASE_BIN: sb, CURL_BIN: curl, HOME: d } });
  const f = (n) => (existsSync(join(d, n)) ? readFileSync(join(d, n), 'utf8') : '');
  return { code: r.status, out: r.stdout + r.stderr, calls: f('calls'), env: f('env'), sql: f('sql'), migs: f('migs') };
}
const changes = (c) => c.split('\n').filter((l) => l && !/secrets list|--dry-run/.test(l));

test('nothing changes without the word PROD', () => {
  for (const step of ['secrets', 'db', 'legal', 'functions', 'scopes']) {
    const r = run(step, 'yes\n');
    assert.notEqual(r.code, 0, step);
    assert.deepEqual(changes(r.calls), [], step);
  }
});

test('secrets: production target, matching Vault pair, values never printed', () => {
  const r = run('secrets', `PROD\n${CS}\n`);
  assert.equal(r.code, 0, r.out);
  const env = Object.fromEntries(r.env.trim().split('\n').map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  assert.equal(env.SHOPIFY_API_SECRET, CS);
  assert.equal(env.SHOPIFY_API_KEY, 'f8fafa2631a520fdb037fa9649af2d95');
  assert.equal(Buffer.from(env.TOKEN_ENC_KEY, 'base64').length, 32);
  assert.ok(r.sql.includes(`create_secret('${env.JOBS_SECRET}', 'jobs_secret')`));
  assert.ok(r.sql.includes(`create_secret('https://${REF}.supabase.co/functions/v1/', 'functions_base')`));
  assert.ok(!('SHOPERKS_ENV' in env));
  for (const v of [CS, env.TOKEN_ENC_KEY, env.JOBS_SECRET, env.IP_HASH_SALT, env.UNSUB_SECRET]) assert.ok(!r.out.includes(v));
});

test('secrets: a rerun keeps what is set, never rotates the token key', () => {
  const r = run('secrets', 'PROD\n\n', { set: 'SHOPIFY_API_SECRET\nTOKEN_ENC_KEY\nJOBS_SECRET\nIP_HASH_SALT\nUNSUB_SECRET\n' });
  assert.equal(r.code, 0, r.out);
  assert.ok(!/TOKEN_ENC_KEY|JOBS_SECRET|SHOPIFY_API_SECRET/.test(r.env));
  assert.ok(!r.sql.includes('jobs_secret'));
});

test('secrets: no client secret anywhere, or the client id pasted, stops before any change', () => {
  for (const v of ['', 'f8fafa2631a520fdb037fa9649af2d95']) {
    const r = run('secrets', `PROD\n${v}\n`);
    assert.notEqual(r.code, 0);
    assert.deepEqual(changes(r.calls), []);
  }
});

test('db: dry run first, every repo migration plus the three July versions, production ref', () => {
  const r = run('db', 'PROD\n');
  assert.equal(r.code, 0, r.out);
  const pushes = r.calls.split('\n').filter((l) => l.includes('db push'));
  assert.equal(pushes.length, 2);
  assert.match(pushes[0], /--dry-run/);
  const repo = readdirSync(join(ROOT, 'supabase/migrations')).filter((f) => f.endsWith('.sql'));
  const staged = r.migs.trim().split('\n');
  assert.equal(staged.length, repo.length + 3);
  for (const v of ['20260709112203', '20260709112250', '20260709115642']) assert.ok(staged.some((f) => f.startsWith(v)));
});

test('legal: refuses while a page is not published', () => {
  const r = run('legal', 'PROD\n', { codes: { site: 404 } });
  assert.notEqual(r.code, 0);
  assert.deepEqual(changes(r.calls), []);
  assert.equal(run('legal', 'PROD\n').code, 0);
});

test('functions: all five deployed, health and 401 checks decide', () => {
  const r = run('functions', 'PROD\n');
  assert.equal(r.code, 0, r.out);
  assert.match(r.calls, new RegExp(`functions deploy gdpr webhooks jobs admin api --project-ref ${REF}`));
  assert.notEqual(run('functions', 'PROD\n', { health: '{"v":5}' }).code, 0);
  assert.notEqual(run('functions', 'PROD\n', { codes: { fn: 200 } }).code, 0);
});

test('every CLI call names production and never staging', () => {
  for (const [step, input] of [['secrets', `PROD\n${CS}\n`], ['db', 'PROD\n'], ['legal', 'PROD\n'], ['functions', 'PROD\n'], ['scopes', 'PROD\n']]) {
    const lines = run(step, input).calls.trim().split('\n');
    for (const l of lines) { assert.ok(l.includes(REF), l); assert.ok(!l.includes(STG), l); }
  }
});
