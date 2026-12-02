// WP1: fn_claim_offer under concurrency, and its idempotency rules (SCOPE 7.2).
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import pg from "pg";
import { newPool, q, resetDb } from "../lib/pg.ts";

let pool: pg.Pool;
let hostId: number;
let advId: number;
let dealId: number;

async function claim(deal: number, pid: string, hash: string, host = hostId) {
  const c = await pool.connect();
  try {
    await c.query("set role service_role");
    const r = await c.query("select * from fn_claim_offer($1, $2, $3, $4, $5, $6)", [deal, pid, host, hash, `${hash}@ex.com`, "N"]);
    return r.rows[0] as { status: string; code: string | null };
  } finally {
    await c.query("reset role");
    c.release();
  }
}

before(async () => {
  await resetDb();
  pool = newPool(60);
  hostId = Number((await q<{ id: number }>(pool, "select id from t_shop_install where shop_domain = 'host-one.myshopify.com'"))[0].id);
  advId = (await q<{ id: number }>(pool, "insert into t_shop_install (shop_domain) values ('adv.myshopify.com') returning id"))[0].id;
  const brand = (await q<{ id: number }>(pool, `insert into t_partner_brand (store_type, store_identifier, name, shop_id, categories, website)
      values ('shopify', 'adv.myshopify.com', 'Adv', $1, '{pets}', 'https://adv.example') returning id`, [advId]))[0].id;
  dealId = (await q<{ id: number }>(pool, `insert into t_partner_deal (brand_id, code, title, code_mode, max_allocations)
      values ($1, null, 'Unique deal', 'unique', 1000) returning id`, [brand]))[0].id;
  for (let i = 0; i < 10; i++) {
    await pool.query(`insert into t_issued_code (deal_id, advertiser_shop_id, code, status) values ($1, $2, $3, 'available')`,
      [dealId, advId, `SPTEST${String(i).padStart(4, "0")}`]);
  }
});
after(async () => { await pool?.end(); });

test("50 parallel claims on a pool of 10: exactly 10 ok, 40 sold_out, no duplicate codes", async () => {
  // Unique codes need a verified host order (fn_claim_offer, review U2 M1).
  await pool.query(`insert into t_host_order (shop_id, order_id, order_public_id, total_price, currency, order_created_at)
                    select $1, 7000 + i, 'pid-c-' || i, 100, 'INR', now() from generate_series(0, 49) i`, [hostId]);
  const results = await Promise.all(Array.from({ length: 50 }, (_, i) => claim(dealId, `pid-c-${i}`, `hash-c-${i}`)));
  const ok = results.filter((r) => r.status === "ok");
  const sold = results.filter((r) => r.status === "sold_out");
  assert.equal(ok.length, 10);
  assert.equal(sold.length, 40);
  assert.equal(new Set(ok.map((r) => r.code)).size, 10);
  const db = await q<{ assigned: number; allocs: number; count: number }>(pool, `
    select (select count(*)::int from t_issued_code where deal_id = $1 and status = 'assigned') assigned,
           (select count(*)::int from t_coupon_allocation where deal_id = $1) allocs,
           (select allocated_count::int from t_partner_deal where id = $1) count`, [dealId]);
  assert.deepEqual(db[0], { assigned: 10, allocs: 10, count: 10 });
  const linked = await q(pool, `select count(*)::int n from t_coupon_allocation a join t_issued_code c on c.id = a.issued_code_id
                                 where c.allocation_id = a.id and a.code = c.code and a.deal_id = $1`, [dealId]);
  assert.equal((linked[0] as { n: number }).n, 10);
});

test("same order claimed concurrently for two deals: one wins, the other gets already_claimed WITHOUT the code", async () => {
  const shared = (await q<{ id: number }>(pool, `insert into t_partner_deal (brand_id, code, title) values (3, 'TRAILX', 'Shared 2') returning id`))[0].id;
  const [a, b] = await Promise.all([claim(1, "pid-race", "hash-r1"), claim(shared, "pid-race", "hash-r2")]);
  const statuses = [a.status, b.status].sort();
  assert.deepEqual(statuses, ["already_claimed", "ok"]);
  // review M5: the loser is another contact, so it learns the order is taken but not the code
  const loser = a.status === "ok" ? b : a;
  assert.equal(loser.code, null);
  const n = await q(pool, "select count(*)::int n from t_coupon_allocation where order_public_id = 'pid-race'");
  assert.equal((n[0] as { n: number }).n, 1);
});

test("idempotent: same order + same deal returns the same code", async () => {
  const a = await claim(2, "pid-idem", "hash-i");
  const b = await claim(2, "pid-idem", "hash-i");
  assert.equal(a.status, "ok");
  assert.deepEqual(b, a);
  assert.equal(a.code, "GLOW200");
});

test("same contact + deal from another order: already_have with the existing code (no second allocation)", async () => {
  const a = await claim(1, "pid-contact-1", "hash-same");
  const b = await claim(1, "pid-contact-2", "hash-same");
  assert.equal(b.status, "already_have"); // review L4: order 2 is not recorded as claimed
  assert.equal(b.code, a.code);
  const n = await q(pool, "select count(*)::int n from t_coupon_allocation where contact_hash = 'hash-same'");
  assert.equal((n[0] as { n: number }).n, 1);
});

test("same order, same contact, another deal: already_claimed WITH their code", async () => {
  const shared = (await q<{ id: number }>(pool, `insert into t_partner_deal (brand_id, code, title) values (3, 'TRAILY', 'Shared 3') returning id`))[0].id;
  const a = await claim(1, "pid-own", "hash-own");
  const b = await claim(shared, "pid-own", "hash-own");
  assert.equal(b.status, "already_claimed");
  assert.equal(b.code, a.code);
});

test("pid required, unknown deal, ended deal", async () => {
  assert.equal((await claim(1, "", "h-x")).status, "pid_required");
  assert.equal((await claim(999999, "pid-nf", "h-y")).status, "not_found");
  await pool.query("update t_partner_deal set status = 'ended' where id = 3");
  assert.equal((await claim(3, "pid-ended", "h-z")).status, "expired");
});

test("claim stores host attribution and event", async () => {
  const r = await q(pool, `select host_shop_id from t_coupon_allocation where order_public_id = 'pid-idem'`);
  assert.equal(Number((r[0] as { host_shop_id: string }).host_shop_id), hostId);
  const e = await q(pool, `select count(*)::int n from t_event_log where order_public_id = 'pid-idem' and event_type = 'coupon_allocated' and host_shop_id = $1`, [hostId]);
  assert.equal((e[0] as { n: number }).n, 1);
});
