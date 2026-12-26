import { createHmac, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export const base = (process.env.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
const secret = process.env.WEBHOOK_SECRET;
if (!secret) throw new Error('Set WEBHOOK_SECRET to sign test payments');

export async function request(path, actor, body, headers = {}, expected = 200) {
  const response = await fetch(base + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...(actor && { Authorization: 'Bearer ' + actor.token }),
      ...(body !== undefined && { 'Content-Type': 'application/json' }),
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(45000)
  }).catch(error => {
    throw new Error(path + ' request failed: ' + error.message);
  });
  const text = await response.text();
  if (![expected].flat().includes(response.status)) {
    throw new Error(path + ' returned HTTP ' + response.status + ' ' + text.slice(0, 250));
  }
  return JSON.parse(text);
}

export function seed(count, near, capacity = 2) {
  return request('/api/eval/actors', null, {
    riders: count, restaurants: 1, customers: 2, near, rider_capacity: capacity
  });
}

export function order(customer, restaurant, key = randomUUID(), total = 175) {
  return request('/api/orders', customer, {
    restaurant_id: restaurant.id, total
  }, { 'Idempotency-Key': key });
}

export function payment(id, event = randomUUID(), expected = 200, age = 0, amount = 175) {
  const t = Math.floor(Date.now() / 1000) - age;
  const body = { id: event, type: 'payment.succeeded', data: { order_id: id, amount } };
  const digest = createHmac('sha256', secret).update(t + '.' + JSON.stringify(body)).digest('hex');
  return request('/api/payments/webhook', null, body, { 'X-Signature': 't=' + t + ',v1=' + digest }, expected);
}

export function status(id, actor, status, expected) {
  return request('/api/orders/' + id + '/status', actor, { status }, {}, expected);
}

export function ping(rider, location) {
  return request('/api/riders/' + rider.id + '/location', rider, location);
}

export async function offers(rider) {
  return (await request('/api/riders/' + rider.id + '/offers', rider)).offers;
}

export function accept(rider, offer, expected) {
  return request('/api/riders/' + rider.id + '/offers/' + offer.offer_id + '/accept', rider, {}, {}, expected);
}

export async function eventually(read, timeout = 12000) {
  const end = Date.now() + timeout;
  do {
    const result = await read();
    if (result) return result;
    await sleep(200);
  } while (Date.now() < end);
  throw new Error('Timed out waiting for dispatch');
}

export async function pool(items, parallelism, run) {
  const queue = items.values();
  await Promise.all(Array.from({ length: parallelism }, async () => {
    for (const item of queue) await run(item);
  }));
}
