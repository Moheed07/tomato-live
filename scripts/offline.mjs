import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { seed, order, payment, status, ping, offers, eventually } from './client.mjs';

const near = { lat: -12 - Math.random() * 5, lng: 112 + Math.random() * 5 };
const { riders: [silent, active], restaurants: [shop], customers: [buyer] } = await seed(2, near);
await ping(silent, near);
await sleep(61000);
await ping(active, { ...near, lat: near.lat + 0.01 });
const { id } = await order(buyer, shop);
await payment(id);
await status(id, shop, 'ACCEPTED');
await status(id, shop, 'READY');
await eventually(async () => (await offers(active)).find(o => o.order_id === id));
assert.deepEqual(await offers(silent), []);
await status(id, shop, 'CANCELLED');
console.log('PASS rider silent for 61 seconds excluded in favor of a farther online rider');
