// /px, /ingest, /track against local Postgres.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { handleIngest, handleOffers, handlePx, handleTrack, ICON_URL, publicId } from '../lib/handlers.ts';
import * as h from './helpers.mjs';

const HOST = 'host-h.myshopify.com';
let pool, rpc, H;
before(async () => { ({ pool, rpc } = await h.setupDb('shoperks_offer_test_api')); });
after(async () => { await pool.end(); });
beforeEach(async () => { await h.reset(pool); H = await h.shop(pool, HOST, { categories: ['pets'] }); });

const px = (o) => handlePx(rpc, new URLSearchParams(o));
const blockSeen = async () => (await pool.query('select block_seen_at from t_shop_install where id = $1', [H])).rows[0].block_seen_at;

test('px preview=1 sets block_seen_at only, always 302 to the gift icon', async () => {
  const r = await px({ shop: HOST, preview: '1' });
  assert.deepEqual(r, { status: 302, location: ICON_URL });
  assert.ok(await blockSeen());
  const n = await pool.query('select (select count(*) from t_event_log)::int e, (select count(*) from t_order_ingest_log)::int o');
  assert.deepEqual(n.rows[0], { e: 0, o: 0 });
});

test('px with order "0" or no order is a preview ping', async () => {
  await px({ shop: HOST, order: '0' });
  assert.ok(await blockSeen());
  await pool.query('update t_shop_install set block_seen_at = null');
  await px({ shop: HOST });
  assert.ok(await blockSeen());
  assert.equal((await pool.query('select count(*)::int n from t_event_log')).rows[0].n, 0);
});

test('px real order: ingest without amount, one impression per order with host, block_seen_at set', async () => {
  for (let i = 0; i < 3; i++) assert.equal((await px({ shop: HOST, order: '7325187703064' })).status, 302);
  const pid = publicId('shopify', '7325187703064', HOST);
  const ev = await pool.query(`select host_shop_id from t_event_log where event_type = 'impression' and order_public_id = $1`, [pid]);
  assert.equal(ev.rows.length, 1);
  assert.equal(Number(ev.rows[0].host_shop_id), H);
  const log = await pool.query('select payload from t_order_ingest_log where public_id = $1', [pid]);
  assert.equal(log.rows[0].payload.amount, null);
  assert.ok(await blockSeen());
});

test('px concurrent loads still log one impression', async () => {
  await Promise.all(Array.from({ length: 8 }, () => px({ shop: HOST, order: '555' })));
  assert.equal((await pool.query(`select count(*)::int n from t_event_log where event_type = 'impression'`)).rows[0].n, 1);
});

test('px ignores amount/currency/code params and bad input, never throws', async () => {
  assert.equal((await px({ shop: 'bad domain', order: '1' })).status, 302);
  assert.equal((await px({ shop: HOST, order: 'x;drop' })).status, 302);
  await px({ shop: HOST, order: '42', amount: '999', currency: 'INR', code: 'WELCOME10' });
  const log = await pool.query('select payload from t_order_ingest_log');
  assert.equal(log.rows.length, 1);
  assert.equal(log.rows[0].payload.amount, null);
  assert.equal(log.rows[0].payload.couponCode, null);
});

test('ingest: amount optional; portal ingest after px fills the amount in', async () => {
  await px({ shop: HOST, order: '77' });
  const r = await handleIngest(rpc, { shopDomain: HOST, orderIdentifier: '77', amount: 1250, currency: 'inr' });
  assert.equal(r.status, 201);
  const log = await pool.query('select payload from t_order_ingest_log where public_id = $1', [r.body.pid]);
  assert.equal(Number(log.rows[0].payload.amount), 1250);
  assert.equal(log.rows[0].payload.currency, 'INR');
  // a later call cannot overwrite a known amount
  await handleIngest(rpc, { shopDomain: HOST, orderIdentifier: '77', amount: 1, currency: 'USD' });
  const again = await pool.query('select payload from t_order_ingest_log where public_id = $1', [r.body.pid]);
  assert.equal(Number(again.rows[0].payload.amount), 1250);
  assert.equal((await handleIngest(rpc, { shopDomain: HOST, orderIdentifier: '0' })).status, 400);
  assert.equal((await handleIngest(rpc, { shopDomain: HOST, orderIdentifier: '9', amount: -5 })).status, 400);
});

test('offers requires pid', async () => {
  const r = await handleOffers(rpc, new URLSearchParams({}));
  assert.deepEqual(r, { status: 400, body: { error: 'pid_required' } });
});

test('track stamps host_shop_id from pid and refuses server-side event types', async () => {
  const { body: { pid } } = await handleIngest(rpc, { shopDomain: HOST, orderIdentifier: '88' });
  assert.equal((await handleTrack(rpc, { event: 'portal_view', pid })).status, 201);
  assert.equal((await handleTrack(rpc, { event: 'deal_selected', pid, dealId: 3, brandId: 2, metadata: { a: 1 } })).status, 201);
  assert.equal((await handleTrack(rpc, { event: 'impression', pid })).status, 400);
  assert.equal((await handleTrack(rpc, { event: 'coupon_allocated', pid })).status, 400);
  assert.equal((await handleTrack(rpc, { event: 'nope', pid })).status, 400);
  const ev = await pool.query('select event_type, host_shop_id, metadata from t_event_log order by id');
  assert.deepEqual(ev.rows.map((e) => [e.event_type, Number(e.host_shop_id)]), [['portal_view', H], ['deal_selected', H]]);
  assert.deepEqual(ev.rows[1].metadata, { a: 1 });
});
