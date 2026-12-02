// WP9 acceptance (SCOPE_U2 3.4): 50 parallel claims across a cohort boundary, with the void step running at the
// same time. No duplicate code, no void code handed out, every code to exactly one claim, each buyer's expiry
// >= claim time + validity_days, and claims on each side of the boundary get their own cohort's codes.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { newPool, q, resetDb } from "../lib/pg.ts";
import { brand, shop, uniqueDeal } from "../lib/wp9_fixtures.ts";

let pool: pg.Pool;
let dealId: number;
let c1: number, c2: number;
const BOUNDARY_MS = 2500;

async function claim(pid: string) {
  const c = await pool.connect();
  try {
    await c.query("set role service_role");
    const r = await c.query("select * from fn_claim_offer_core($1, $2, null, $3, $4, '')", [dealId, pid, pid, `${pid}@ex.com`]);
    return r.rows[0] as { status: string; code: string; valid_till: Date };
  } finally {
    await c.query("reset role");
    c.release();
  }
}

before(async () => {
  await resetDb();
  pool = newPool(80);
  const adv = await shop(pool, "conc-adv.myshopify.com");
  const b = await brand(pool, adv, "Conc", "conc-adv.myshopify.com");
  dealId = await uniqueDeal(pool, b, { validityDays: 21 });
  // Cohort 1 ends BOUNDARY_MS from now; cohort 2 starts exactly then (as fn_cohort_open builds them).
  const r = await q<{ id: number }>(pool, `
    insert into t_discount_cohort (deal_id, cohort_no, serve_from, serve_until, code_expires_at, status, shopify_discount_gid)
    values ($1, 1, now() - interval '6 days', now() + make_interval(secs => $2::float / 1000),
                now() + make_interval(secs => $2::float / 1000) + interval '21 days', 'live', 'gid://shopify/DiscountCodeNode/1'),
           ($1, 2, now() + make_interval(secs => $2::float / 1000), now() + make_interval(secs => $2::float / 1000) + interval '7 days',
                now() + make_interval(secs => $2::float / 1000) + interval '28 days', 'live', 'gid://shopify/DiscountCodeNode/2')
    returning id`, [dealId, BOUNDARY_MS]);
  [c1, c2] = r.map((x) => Number(x.id));
  for (const [cid, tag] of [[c1, "A"], [c2, "B"]] as const) {
    await pool.query(`insert into t_issued_code (deal_id, advertiser_shop_id, code, status, cohort_id)
                      select $1, $2, 'SP' || $4 || lpad(g::text, 7, '0'), 'available', $3 from generate_series(1, 60) g`, [dealId, adv, cid, tag]);
  }
});
after(async () => { await pool?.end(); });

test("50 parallel claims across the boundary with concurrent voiding: exactly-once, no void code, expiry >= now + validity", async () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const t0 = Date.now();
  const claims: Promise<{ status: string; code: string; valid_till: Date }>[] = [];
  const voids: Promise<unknown>[] = [];
  for (let wave = 0; wave < 10; wave++) {
    for (let i = 0; i < 5; i++) claims.push(claim(`pid-x-${wave}-${i}`));
    voids.push(pool.query("select fn_void_stale_codes($1)", [dealId]), pool.query("select * from fn_cohort_tick()"));
    await sleep(Math.max(0, t0 + (wave + 1) * (2 * BOUNDARY_MS) / 10 - Date.now()));
  }
  const res = await Promise.all(claims);
  await Promise.all(voids);

  assert.equal(res.filter((r) => r.status === "ok").length, 50, JSON.stringify(res.filter((r) => r.status !== "ok")));
  assert.equal(new Set(res.map((r) => r.code)).size, 50, "no duplicate codes");

  const rows = await q<Record<string, any>>(pool, `
    select a.order_public_id, a.allocated_at, a.expires_at, a.code, ic.status, ic.cohort_id, ic.allocation_id = a.id linked,
           c.serve_from, c.serve_until, c.code_expires_at
      from t_coupon_allocation a join t_issued_code ic on ic.id = a.issued_code_id join t_discount_cohort c on c.id = ic.cohort_id
     where a.deal_id = $1`, [dealId]);
  assert.equal(rows.length, 50);
  for (const r of rows) {
    assert.equal(r.status, "assigned", `${r.code} is ${r.status}`);
    assert.equal(r.linked, true);
    assert.ok(new Date(r.allocated_at) >= new Date(r.serve_from) && new Date(r.allocated_at) < new Date(r.serve_until),
      "the code came from the cohort whose window contains the claim time");
    assert.equal(new Date(r.expires_at).getTime(), new Date(r.code_expires_at).getTime());
    assert.ok(new Date(r.expires_at).getTime() >= new Date(r.allocated_at).getTime() + 21 * 86_400_000, "expiry >= claim + 21 days");
  }
  const inC1 = rows.filter((r) => Number(r.cohort_id) === c1);
  const inC2 = rows.filter((r) => Number(r.cohort_id) === c2);
  assert.ok(inC1.length > 0 && inC2.length > 0, `claims on both sides (c1=${inC1.length}, c2=${inC2.length})`);
  assert.notEqual(new Date(inC1[0].expires_at).getTime(), new Date(inC2[0].expires_at).getTime(), "different expiries");

  // Once past the boundary every unassigned code of cohort 1 is void and never linked to a claim.
  await pool.query("select * from fn_cohort_tick()");
  const c1left = await q<Record<string, any>>(pool, "select status, allocation_id from t_issued_code where cohort_id = $1 and status <> 'assigned'", [c1]);
  assert.ok(c1left.every((x) => x.status === "void" && x.allocation_id === null));
  const assignedNoAlloc = await q(pool, `select 1 from t_issued_code ic where ic.deal_id = $1 and ic.status = 'assigned'
                                           and not exists (select 1 from t_coupon_allocation a where a.issued_code_id = ic.id)`, [dealId]);
  assert.equal(assignedNoAlloc.length, 0);
  const [d] = await q<{ allocated_count: number }>(pool, "select allocated_count::int from t_partner_deal where id = $1", [dealId]);
  assert.equal(d.allocated_count, 50);
});
