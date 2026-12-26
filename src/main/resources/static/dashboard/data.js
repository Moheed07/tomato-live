const shops = [
  ['Pomodoro Pizza', 'pizza'],
  ['Burger District', 'burger'],
  ['Koi Sushi', 'sushi'],
  ['Noodle Bar', 'noodles'],
  ['Roast Coffee', 'coffee'],
  ['Maki House', 'sushi'],
  ['The Cake Room', 'cake'],
  ['Pizza Theory', 'pizza'],
  ['Chocolate Room', 'cake'],
  ['Flip Burgers', 'burger'],
  ['Brew & Co.', 'coffee'],
  ['Wok Republic', 'noodles'],
];
const riders = [
  'Arjun Reddy',
  'Kavya Rao',
  'Imran Khan',
  'Neha Singh',
  'Ravi Kumar',
  'Sana Ali',
  'Rohit Das',
  'Ananya Shah',
  'Kiran Raj',
  'Sara Patel',
  'Vijay Roy',
  'Zoya Mir',
];
const areas = [
  'Banjara Hills',
  'Yousufguda',
  'Himayatnagar',
  'Khairatabad',
  'Jubilee Hills',
  'Secunderabad',
  'Begumpet',
  'Masab Tank',
  'Chikkadpally',
  'Basheerbagh',
  'Ameerpet',
  'Kavadiguda',
];
const destinations = [
  'Begumpet',
  'Ameerpet',
  'Boiguda',
  'Himayatnagar',
  'Jubilee Hills',
  'Rasoolpura',
  'Begumpet',
  'Banjara Hills',
  'Musheerabad',
  'Lakdi-ka-pul',
  'Yousufguda',
  'Secunderabad',
];
const offsets = [635, 47, 285, 104, 205, 599, 86, 310, 306, 4, 450, 252];
const epoch = Date.now();

export function routeInfo(points) {
  const distances = [0];
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i];
    distances.push(distances[i - 1] + Math.hypot(x - points[i - 1][0], y - points[i - 1][1]));
  }
  const length = distances.at(-1);
  function point(t) {
    const target = length * Math.max(0, Math.min(t, 1));
    const i = Math.max(
      1,
      distances.findIndex((d) => d >= target)
    );
    const ratio = (target - distances[i - 1]) / (distances[i] - distances[i - 1] || 1);
    return points[i - 1].map((v, k) => v + (points[i][k] - v) * ratio);
  }
  return { points, length, point };
}

export function simulation(routes, seconds) {
  const orders = [];
  for (const [index, route] of routes.entries()) {
    const travel = Math.max(320, Math.round(route.length / 4.45));
    const period = travel + 240 + (index % 3) * 40;
    const cycle = Math.floor((seconds + offsets[index]) / period);
    for (let n = cycle; n >= cycle - 3; n--) {
      const age = seconds + offsets[index] - n * period;
      const duration = 130 + travel;
      const done = age >= duration;
      const [shop, photo] = shops[index];
      const id = 'TL-' + (4821 - index + n * 12);
      const timeline = [
        ['PLACED', 0],
        ['PAID', 1],
        ['ACCEPTED', 5],
        ['READY', 45],
        ['OFFERED', 46],
        ['ASSIGNED', 75],
        ['PICKED_UP', 130],
        ['DELIVERED', duration],
      ]
        .filter(([, at]) => age >= at)
        .map(([event, at]) => ({ event, recorded_at: epoch + 1000 * (seconds - age + at) }));
      const status = done
        ? 'DELIVERED'
        : age >= 130
          ? 'PICKED_UP'
          : age >= 45
            ? 'READY'
            : age >= 5
              ? 'ACCEPTED'
              : 'PLACED';
      const pos = age < 130 ? route.point(0.09 * (1 - age / 130)) : route.point((age - 130) / travel);
      orders.push({
        id,
        shop,
        photo,
        status,
        timeline,
        route,
        overview: index === 0,
        pickup: areas[index],
        drop: destinations[index],
        rider: age >= 75 ? riders[index] : null,
        online: !done,
        riderId: 'R-' + (314 - index),
        position: done ? null : pos,
        total: 175 + ((index * 65) % 380),
        paid: age >= 1,
        eta: age >= 75 ? Math.max(0, Math.ceil(duration - age)) : null,
        done,
        created: epoch + 1000 * (seconds - age),
        finished: epoch + 1000 * (seconds - age + duration),
      });
    }
  }
  return orders;
}

// Same tile coordinates as the bundled street data, with a 4096-unit extent per tile.
export function project(lat, lng) {
  const north = Math.asinh(Math.tan((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180));
  return [((8192 * (lng + 180)) / 360 - 5879) * 4096, (4096 * (1 - north / Math.PI) - 3692) * 4096];
}

function coordinates(lat, lng) {
  return lat.toFixed(4) + ', ' + lng.toFixed(4);
}

export function liveOrder(row) {
  const pickup = project(row.shop_lat, row.shop_lng);
  const drop = project(row.drop_lat, row.drop_lng);
  const position = row.lat == null ? null : project(row.lat, row.lng);
  const points = position
    ? row.status === 'PICKED_UP'
      ? [pickup, position, drop]
      : [position, pickup, drop]
    : [pickup, drop];
  const done = ['DELIVERED', 'CANCELLED'].includes(row.status);
  return {
    id: row.id,
    shop: 'Restaurant ' + row.restaurant_id.slice(0, 6),
    status: row.status,
    pickup: coordinates(row.shop_lat, row.shop_lng),
    drop: coordinates(row.drop_lat, row.drop_lng),
    route: { points },
    origin: pickup,
    position,
    riderId: row.rider_id,
    rider: row.rider_id ? 'Rider ' + row.rider_id.slice(0, 6) : null,
    online: !!row.online,
    total: row.total,
    paid: row.paid,
    eta: row.eta_seconds,
    created: Date.parse(row.created_at),
    finished: done ? Date.parse(row.updated_at) : null,
    done,
  };
}

export async function readApi(path, token, signal) {
  const response = await fetch(path, {
    headers: { Authorization: 'Bearer ' + token },
    signal,
    cache: 'no-store',
  });
  if (response.status === 401) throw new Error('Token invalid or expired. Connect with a fresh JWT.');
  if (response.status === 403) throw new Error('A customer or admin token is required.');
  if (!response.ok) throw new Error('Could not load dispatch data (HTTP ' + response.status + ').');
  return response.json();
}

export function stateOf(order) {
  if (order.status === 'CANCELLED') return ['Cancelled', 'gray'];
  if (order.done) return ['Delivered', 'green'];
  if (order.rider && !order.online) return ['Offline', 'red'];
  if (order.status === 'PICKED_UP') return ['In transit', 'green'];
  if (order.rider) return ['To pickup', 'blue'];
  if (order.status === 'READY') return ['Finding rider', 'amber'];
  return [order.paid ? 'Preparing' : 'Unpaid', 'amber'];
}
export function duration(eta) {
  if (eta == null) return '—';
  return eta < 60 ? eta + ' sec' : Math.ceil(eta / 60) + ' min';
}
export function numberOf(order) {
  return '#' + order.id.slice(0, 8).toUpperCase();
}
