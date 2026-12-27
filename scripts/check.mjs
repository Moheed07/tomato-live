import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { base, request, seed, order, payment, status, ping, offers, accept, eventually } from './client.mjs';

const home = await fetch(base + '/', { redirect: 'error' });
assert.equal(home.status, 200);
const html = await home.text();
assert.match(html, /src="dashboard\.js"/);
assert.match(html, /href="\/docs"/);
for (const alias of ['/dashboard', '/dashboard/']) {
  assert.equal(await (await fetch(base + alias)).text(), html);
}
const docs = await fetch(base + '/docs');
assert.equal(docs.status, 200);
assert.match(await docs.text(), /Swagger UI/);
console.log('PASS dashboard homepage, aliases and Swagger UI');

const near = { lat: 10 + Math.random() * 15, lng: 76 + Math.random() * 7 };
const { riders: [first, second], restaurants: [shop], customers: [buyer, stranger] } = await seed(2, near, 1);
await ping(first, near);
await ping(second, { ...near, lat: near.lat + 0.01 });
const key = randomUUID();
const copies = await Promise.all(Array.from({ length: 8 }, () => order(buyer, shop, key)));
assert.equal(new Set(copies.map(o => o.id)).size, 1);
const { id } = copies[0];
const path = '/api/orders/' + id;
assert.equal(copies[0].status, 'PLACED');
assert.equal(copies[0].total, 175);
const dashboard = '/api/dashboard';
await request(dashboard, null, undefined, {}, 401);
await request(dashboard, first, undefined, {}, 403);
assert.deepEqual((await request(dashboard, stranger)).orders, []);
assert.deepEqual((await request(dashboard, buyer)).orders.map(o => o.id), [id]);
if (process.env.ADMIN_KEY) {
  const admin = await request('/api/admin/token', null, {}, { 'X-Admin-Key': process.env.ADMIN_KEY });
  const fleet = await request(dashboard, admin);
  assert.equal(fleet.scope, 'Admin');
  assert.ok(fleet.orders.some(o => o.id === id));
}
console.log('PASS dashboard scope and ownership');
await request(path, null, undefined, {}, 401);
await request(path, stranger, undefined, {}, 403);
await request('/api/orders', buyer, { restaurant_id: shop.id, total: 6 }, { 'Idempotency-Key': key }, 409);
await status(id, buyer, 'READY', 403);
await status(id, shop, 'ACCEPTED', 409);
await request('/api/payments/webhook', null, {}, { 'X-Signature': 't=1,v1=x' }, 401);
await payment(id, randomUUID(), 401, 600);
await payment(id, randomUUID(), 400, 0, 1);
const event = randomUUID();
await payment(id, event);
await payment(id, event, 409);
await status(id, shop, 'ACCEPTED');
await status(id, shop, 'READY');
console.log('PASS ownership, idempotency, state transitions, signature, amount and replay checks');

const offer = await eventually(async () => (await offers(first)).find(o => o.order_id === id));
assert.equal((await offers(second)).length, 0);
const attempts = await Promise.all(Array.from({ length: 12 }, () => accept(first, offer, [200, 409])));
assert.equal(attempts.filter(a => a.accepted).length, 1);
assert.equal(attempts.filter(a => a.error?.code === 'CONFLICT').length, 11);
const stream = await fetch(base + path + '/track', {
  headers: { Authorization: 'Bearer ' + buyer.token }, signal: AbortSignal.timeout(20000)
});
assert.equal(stream.status, 200);
const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader();
let pending = '';
async function snapshot(matches) {
  for (;;) {
    while (!pending.includes('\n\n')) {
      const { value, done } = await reader.read();
      assert.ok(!done, 'stream closed early');
      pending += value.replaceAll('\r', '');
    }
    const index = pending.indexOf('\n\n');
    const message = pending.slice(0, index);
    pending = pending.slice(index + 2);
    const data = JSON.parse(message.replace(/^data:\s*/, ''));
    if (matches(data)) return data;
  }
}
const initial = await snapshot(o => o.rider_id === first.id);
await ping(first, { ...near, lat: near.lat + 0.005 });
await snapshot(o => o.eta_seconds > initial.eta_seconds);
await status(id, first, 'PICKED_UP');
await snapshot(o => o.status === 'PICKED_UP');
const tracked = (await request(dashboard, buyer)).orders[0];
assert.equal(tracked.rider_id, first.id);
assert.equal(tracked.status, 'PICKED_UP');
assert.equal(tracked.eta_seconds, (await request(path, buyer)).eta_seconds);
await reader.cancel();
for (const [question, intent] of [['where is my order?', 'tracking'], ['why is it late?', 'delay']]) {
  const answer = await request('/api/support/ask', buyer, { order_id: id, question });
  assert.equal(answer.intent, intent);
  assert.equal(answer.status, 'PICKED_UP');
  assert.ok(answer.answer.includes('PICKED_UP'));
}
await request('/api/support/ask', stranger, { order_id: id, question: 'where is it?' }, {}, 403);
console.log('PASS nearest rider, 12 simultaneous accepts, SSE movement and status, grounded support');

const waiting = await Promise.all([order(buyer, shop), order(buyer, shop)]);
await Promise.all(waiting.map(async item => {
  await payment(item.id);
  await status(item.id, shop, 'ACCEPTED');
  await status(item.id, shop, 'READY');
}));
const reserved = await eventually(async () => (await offers(second))[0]);
await sleep(600);
assert.equal((await offers(second)).length, 1);
assert.equal((await offers(first)).length, 0);
await status(id, first, 'DELIVERED');
const closed = (await request(dashboard, buyer)).orders.find(o => o.id === id);
assert.equal(closed.lat, null);
assert.equal(closed.lng, null);
const next = await eventually(async () => (await offers(first))[0]);
assert.notEqual(next.order_id, reserved.order_id);
for (const item of waiting) await status(item.id, shop, 'CANCELLED');
await accept(second, reserved, 409);
console.log('PASS rider capacity, capacity release, cancellation');

if (process.argv.includes('--timeout')) {
  await ping(first, near);
  await ping(second, { ...near, lat: near.lat + 0.01 });
  const late = await order(buyer, shop);
  await payment(late.id);
  await status(late.id, shop, 'ACCEPTED');
  await status(late.id, shop, 'READY');
  const stale = await eventually(async () => (await offers(first))[0]);
  const replacement = await eventually(async () => (await offers(second))[0], 40000);
  await accept(first, stale, 409);
  await accept(second, replacement);
  assert.equal((await request('/api/orders/' + late.id, buyer)).rider_id, second.id);
  await status(late.id, shop, 'CANCELLED');
  console.log('PASS 30-second timeout, reassignment, late rejection');
}
