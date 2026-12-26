import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { seed, order, payment, status, ping, offers, accept, pool } from './client.mjs';

const count = Number(process.argv[2] || 200);
assert.ok(Number.isInteger(count) && count > 0 && count <= 300);
const near = { lat: 9 + Math.random() * 18, lng: 73 + Math.random() * 12 };
const { riders, restaurants: [shop], customers } = await seed(100, near);
const pending = new Set();
const assigned = new Map();
const readyAt = new Map();
const latencies = [];
const start = Date.now();
let creating = true;
let pings = 0;
let expired = 0;
let stopped = false;
const tracked = new Set();

async function createOrders() {
  await pool(Array.from({length: count}, (_, i) => i), 16, async i => {
    if (stopped) return;
    const item = await order(customers[i % customers.length], shop);
    tracked.add(item.id);
    await payment(item.id);
    await status(item.id, shop, 'ACCEPTED');
    pending.add(item.id);
    readyAt.set(item.id, Date.now());
    await status(item.id, shop, 'READY');
  });
  creating = false;
}

async function move() {
  while (!stopped && (creating || pending.size)) {
    const tick = Date.now();
    await pool(riders, 12, async rider => {
      const angle = Math.random() * 2 * Math.PI;
      await ping(rider, { lat: near.lat + Math.sin(angle) * 0.005, lng: near.lng + Math.cos(angle) * 0.005 });
      pings++;
    });
    await sleep(Math.max(0, 5000 - (Date.now() - tick)));
  }
}

async function deliver() {
  while (!stopped && (creating || pending.size)) {
    assert.ok(Date.now() - start < 120000, 'Exceeded 120 seconds with ' + pending.size + ' outstanding');
    const tick = Date.now();
    await pool(riders, 20, async rider => {
      if (stopped || !pending.size) return;
      const batch = await offers(rider);
      assert.ok(batch.length <= rider.capacity, 'Over capacity');
      const accepted = [];
      for (const offer of batch) {
        const id = offer.order_id;
        if (!readyAt.has(id)) continue;
        const result = await accept(rider, offer, [200, 409]);
        if (result.error?.code === 'CONFLICT') {
          expired++;
          continue;
        }
        assert.equal(result.accepted, true);
        accepted.push(offer);
        assert.ok(!assigned.has(id), 'Duplicate assignment');
        assigned.set(id, rider.id);
        latencies.push(Date.now() - readyAt.get(id));
      }
      for (const {order_id: id} of accepted) {
        await status(id, rider, 'PICKED_UP');
        await status(id, rider, 'DELIVERED');
        pending.delete(id);
        tracked.delete(id);
      }
    });
    await sleep(Math.max(100, 2000 - (Date.now() - tick)));
  }
}

const tasks = [createOrders(), move(), deliver()];
try {
  await Promise.all(tasks);
  assert.equal(assigned.size, count);
  latencies.sort((a, b) => a - b);
  console.log({ delivered: assigned.size, riders: riders.length, pings, elapsedMs: Date.now() - start,
    p95ReadyToAcceptMs: latencies[Math.ceil(count * 0.95) - 1], expired, duplicateAssignments: 0 });
} catch (error) {
  stopped = true;
  console.error(error.message);
  await Promise.allSettled(tasks);
  await pool([...tracked], 8, async id => {
    await status(id, shop, 'CANCELLED', [200, 409]).catch(e => console.error(e.message));
  });
  process.exit(1);
}
