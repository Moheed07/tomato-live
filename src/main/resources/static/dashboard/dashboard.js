import { simulation, routeInfo, liveOrder, readApi, stateOf, duration, numberOf } from './data.js';
import { cityMap } from './map.js';

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => document.querySelectorAll(selector);
const icon = (name) => '<svg aria-hidden="true"><use href="icons.svg#' + name + '"></use></svg>';
const clock = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});
const dateTime = (value) => clock.format(new Date(value));
const statusLabel = (order) => {
  const [label, color] = stateOf(order);
  return '<span class="tag ' + color + '">' + label + '</span>';
};
const shortStatus = (order) =>
  order.done
    ? dateTime(order.finished).slice(0, 5)
    : order.eta != null
      ? duration(order.eta)
      : order.rider
        ? 'ETA unavailable'
        : 'Waiting';
const titles = { dispatch: 'Live dispatch', orders: 'Orders', riders: 'Riders' };
const levels = [
  'All statuses',
  'In transit',
  'To pickup',
  'Finding rider',
  'Preparing',
  'Unpaid',
  'Offline',
  'Delivered',
  'Cancelled',
];
const viewButtons = $$('nav button');
const details = $('#details');
const list = $('#list');
const search = $('#search');
const connection = $('#connection');
let view = 'dispatch',
  filter = levels[0],
  selectedId,
  detailId;
let data = [],
  routes = [],
  map,
  token = '',
  scope = '',
  history = [],
  lastSync,
  liveController;
let paused = false,
  speed = 1,
  seconds = 0,
  lastTime = performance.now(),
  lastPaint = -1;
let lastList = '',
  metricTick = -1;
const start = Date.now();

for (const item of $$('[data-icon]')) item.outerHTML = icon(item.dataset.icon);
for (const item of $$('[data-close]')) item.onclick = () => item.closest('dialog').close();
for (const item of $$('[popover]')) {
  item.addEventListener('toggle', () => {
    if (!item.matches(':popover-open')) return;
    const rect = $('[popovertarget="' + item.id + '"]').getBoundingClientRect();
    item.style.top = Math.max(8, Math.min(innerHeight - item.offsetHeight - 8, rect.bottom + 7)) + 'px';
    item.style.left =
      Math.max(8, Math.min(innerWidth - item.offsetWidth - 8, rect.right - item.offsetWidth)) + 'px';
  });
}

function activeOrders() {
  return data.filter((o) => !o.done);
}
function riderList(orders) {
  const unique = new Map();
  for (const order of orders)
    if (order.rider && !unique.has(order.riderId)) unique.set(order.riderId, order);
  return [...unique.values()];
}
function summary(orders, at) {
  const active = orders.filter((o) => o.created <= at && (!o.finished || o.finished > at));
  const riding = active.filter((o) => o.rider && (o.timeline ? at >= o.created + 75000 : o.online));
  const delivered = orders.filter((o) => o.status === 'DELIVERED' && o.finished <= at);
  const times = riding
    .map((o) => (o.timeline ? (o.finished - at) / 1000 : o.eta))
    .filter((v) => v != null);
  const avg = times.length ? Math.ceil(times.reduce((a, b) => a + b, 0) / times.length / 60) : null;
  return [active.length, riderList(riding).length, avg, delivered.length];
}
function chart(values, id) {
  if (values.length < 2) return '';
  const min = Math.min(...values),
    max = Math.max(...values);
  const points = values.map((v, i) => [
    (i * 100) / (values.length - 1),
    max === min ? 20 : 32 - (27 * (v - min)) / (max - min),
  ]);
  let d = 'M0 ' + points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i],
      [lastX, lastY] = points[i - 1],
      mid = (lastX + x) / 2;
    d += ' C' + mid + ' ' + lastY + ' ' + mid + ' ' + y + ' ' + x + ' ' + y;
  }
  return (
    '<svg class="spark" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden="true">' +
    '<defs><linearGradient id="fade' +
    id +
    '" x1="0" y1="0" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".2"/>' +
    '<stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>' +
    '<path stroke="none" fill="url(#fade' +
    id +
    ')" d="' +
    d +
    'L100 40H0Z"/><path d="' +
    d +
    '" stroke-width="2.1"/></svg>'
  );
}
function metrics() {
  const now = token ? lastSync : start + seconds * 1000;
  const stats = summary(data, now);
  if (!token) {
    history = Array.from({ length: 19 }, (_, i) => summary(data, now - (18 - i) * 75000));
  } else if (lastSync !== metricTick) {
    history = [...history.slice(-18), stats];
  }
  metricTick = now;
  const config = [
    ['Active orders', 'package', 'red'],
    ['Riders on duty', 'moped', 'green'],
    ['Avg. ETA', 'clock-3', 'amber'],
    ['Delivered', 'circle-check-big', 'blue'],
  ];
  const html = config
    .map(([name, symbol, color], i) => {
      const value = stats[i] == null ? '—' : stats[i] + (i === 2 ? ' <small>min</small>' : '');
      return (
        '<article class="metric ' +
        color +
        '"><span class="badge">' +
        icon(symbol) +
        '</span><div><h3>' +
        name +
        '</h3><strong>' +
        value +
        '</strong></div>' +
        chart(
          history.map((p) => p[i] ?? 0),
          i
        ) +
        '</article>'
      );
    })
    .join('');
  if ($('#metrics').dataset.content !== html) {
    $('#metrics').dataset.content = html;
    $('#metrics').innerHTML = html;
  }
}
function avatar(o) {
  const initials = o.rider
    ? o.rider
        .split(' ')
        .map((x) => x[0])
        .join('')
        .slice(0, 2)
        .toUpperCase()
    : icon('moped');
  return '<span class="avatar">' + initials + '</span>';
}
function riderBlock(o) {
  return (
    '<div class="rider">' +
    avatar(o) +
    '<div><strong>' +
    (o.rider || 'Awaiting rider') +
    '</strong><small>' +
    numberOf(o) +
    ' · ' +
    (o.done ? stateOf(o)[0] : o.drop) +
    '</small></div></div>'
  );
}
function focusCard(o) {
  const container = $('#focus');
  if (!o) {
    container.replaceChildren();
    delete container.dataset.card;
    return;
  }
  const label = o.done ? 'Total' : 'ETA';
  const amount = o.done ? '₹' + o.total : duration(o.eta);
  const card =
    '<div class="focus-card">' +
    riderBlock(o) +
    '<div class="eta"><small>' +
    label +
    '</small><strong>' +
    amount +
    '</strong></div><button class="details-link" aria-label="View order details"><span>View details</span>' +
    icon('arrow-up-right') +
    '</button></div>';
  if (container.dataset.card !== card) {
    container.dataset.card = card;
    container.innerHTML = card;
  }
}
function row(o, selected) {
  const riderView = view === 'riders';
  const image = riderView
    ? avatar(o)
    : o.photo
      ? '<img alt="" class="photo" src="' + o.photo + '.jpg">'
      : '<span class="store red">' + icon('store') + '</span>';
  const title = riderView ? o.rider : numberOf(o);
  const text = riderView ? numberOf(o) + ' · ' + o.drop : o.shop;
  return (
    '<button data-id="' +
    o.id +
    '" class="row ' +
    (selected ? 'selected' : '') +
    '" aria-pressed="' +
    selected +
    '">' +
    image +
    '<span class="row-data"><span class="order-top"><strong>' +
    title +
    '</strong>' +
    statusLabel(o) +
    '</span>' +
    '<span class="order-sub"><span>' +
    text +
    '</span><span>' +
    shortStatus(o) +
    '</span></span></button>'
  );
}
function render(reset = false) {
  const query = search.value.trim().toLowerCase();
  const source =
    view === 'orders'
      ? [...data].sort((a, b) => b.created - a.created)
      : view === 'riders'
        ? riderList(activeOrders())
        : activeOrders();
  const visible = source.filter(
    (o) =>
      (filter === levels[0] || stateOf(o)[0] === filter) &&
      [o.id, numberOf(o), o.rider, o.shop, o.riderId, o.drop].join(' ').toLowerCase().includes(query)
  );
  const current = visible.find((o) => o.id === selectedId) || visible[0];
  if (current) selectedId = current.id;
  $('#count').textContent = visible.length;
  const rows =
    visible.map((o) => row(o, view === 'dispatch' && o === current)).join('') ||
    '<div class="empty">' +
      (query || filter !== levels[0]
        ? 'No matches. Try another search or status.'
        : 'No ' +
          (view === 'riders' ? 'assigned riders' : view === 'orders' ? 'orders' : 'active orders') +
          ' in this feed.') +
      '</div>';
  if (rows !== lastList) {
    const focus = list.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    list.innerHTML = rows;
    lastList = rows;
    if (focus) list.querySelector('[data-id="' + focus + '"]')?.focus({ preventScroll: true });
  }
  if (view === 'dispatch' && map) {
    map.update(current, visible, reset);
    focusCard(current);
    if (token)
      $('#city').textContent =
        scope +
        ' · ' +
        (current && map.inside(current.route.points[0]) ? 'Hyderabad' : 'Live coordinates');
  }
  if (token ? metricTick !== lastSync : start + seconds * 1000 - metricTick >= 5000) metrics();
}
function select(id) {
  selectedId = id;
  render(true);
  const row = list.querySelector('[data-id="' + id + '"]');
  if (row) {
    const item = row.getBoundingClientRect(),
      panel = list.getBoundingClientRect();
    if (item.top < panel.top || item.bottom > panel.bottom) list.scrollTop += item.top - panel.top - 8;
  }
}
function changeView(key) {
  view = key;
  filter = levels[0];
  search.value = '';
  for (const button of viewButtons) {
    if (button.dataset.view === key) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  $('h1').textContent = titles[key];
  $('.workspace').classList.toggle('table', view !== 'dispatch');
  $('#queueTitle').textContent =
    view === 'dispatch' ? 'Order queue' : view === 'orders' ? 'All orders' : 'Assigned riders';
  $('#filters').classList.remove('active');
  $('#filters').setAttribute('aria-label', view === 'riders' ? 'Filter riders' : 'Filter orders');
  const options =
    view === 'riders'
      ? [levels[0], 'In transit', 'To pickup', 'Offline']
      : view === 'orders'
        ? levels
        : levels.slice(0, -2);
  $('#filterMenu').innerHTML = options.map((v) => '<button>' + v + '</button>').join('');
  list.scrollTop = 0;
  render(true);
}
for (const button of viewButtons) button.onclick = () => changeView(button.dataset.view);
$('#filters').addEventListener('click', () =>
  $$('#filterMenu button').forEach((b) => b.classList.toggle('chosen', b.textContent === filter))
);
$('#filterMenu').onclick = (e) => {
  if (!e.target.matches('button')) return;
  filter = e.target.textContent;
  $('#filters').classList.toggle('active', filter !== levels[0]);
  $('#filterMenu').hidePopover();
  render(true);
};
search.oninput = () => render(true);
list.onclick = (e) => {
  const id = e.target.closest('[data-id]')?.dataset.id;
  if (!id) return;
  if (view === 'dispatch' && id !== selectedId) {
    select(id);
    if (innerWidth <= 760) $('#map').scrollIntoView({ block: 'start', behavior: 'smooth' });
  } else showDetails(id);
};
$('#focus').onclick = (e) => {
  if (e.target.closest('button')) showDetails(selectedId);
};

async function showDetails(id) {
  const order = data.find((o) => o.id === id);
  if (!order) return;
  detailId = id;
  $('#detailBody').innerHTML =
    '<h2>' +
    numberOf(order) +
    '</h2>' +
    statusLabel(order) +
    '<p>' +
    order.shop +
    ' · ₹' +
    order.total +
    ' · ' +
    (order.paid ? 'Paid' : 'Unpaid') +
    '</p>' +
    '<div class="route-point">' +
    icon('store') +
    'Pickup<small>' +
    order.pickup +
    '</small></div>' +
    '<div class="route-point">' +
    icon('home') +
    'Drop-off<small>' +
    order.drop +
    '</small></div>' +
    riderBlock(order) +
    '<h3>Order history · IST</h3><div id="history">Loading…</div>' +
    (token ? '<p class="small">' + order.id + '</p>' : '') +
    (!order.done ? '<button class="primary" id="locate">Show on map ' + icon('map') + '</button>' : '');
  details.showModal();
  if (!order.done)
    $('#locate').onclick = () => {
      details.close();
      changeView('dispatch');
      select(id);
      $('#map').scrollIntoView({ block: 'nearest' });
    };
  try {
    const events =
      order.timeline ||
      (await readApi('/api/orders/' + id + '/history', token, AbortSignal.timeout(10000)));
    if (detailId !== id) return;
    $('#history').innerHTML =
      events
        .map(({ event, recorded_at }) => {
          const name = event[0] + event.slice(1).toLowerCase().replaceAll('_', ' ');
          return (
            '<div class="route-point">' +
            icon('circle-check-big') +
            name +
            '<small>' +
            dateTime(recorded_at) +
            '</small></div>'
          );
        })
        .join('') || 'No events yet.';
  } catch {
    if (id === detailId) $('#history').textContent = 'History unavailable. Reopen to retry.';
  }
}
details.onclose = () => {
  detailId = null;
  $('#detailBody').replaceChildren();
};

function playback() {
  $('#play').innerHTML = icon(paused ? 'play' : 'pause');
  $('#play').setAttribute('aria-label', paused ? 'Resume simulation' : 'Pause simulation');
  $('#play').title = $('#play').getAttribute('aria-label');
  $('#mode').classList.toggle('offline', !token && paused);
}
$('#play').onclick = () => {
  paused = !paused;
  playback();
};
$('#speeds').onclick = (e) => {
  if (!e.target.dataset.speed) return;
  speed = Number(e.target.dataset.speed);
  $('#speed').innerHTML = speed + '× ' + icon('chevron-down');
  $('#speeds').hidePopover();
};
function tick() {
  const now = performance.now();
  if (!token && !paused && !document.hidden) seconds += (Math.min(now - lastTime, 1000) * speed) / 1000;
  lastTime = now;
  $('#clock').textContent = dateTime(token ? Date.now() : start + seconds * 1000) + ' IST';
  if (!token && !paused && !document.hidden && seconds - lastPaint >= 0.45) {
    lastPaint = seconds;
    data = simulation(routes, seconds);
    render();
  }
}

function notice(text) {
  $('.notice').textContent = text;
  $('.notice').hidden = !text;
  $('#mode').classList.toggle('offline', Boolean(text));
}
let timer;
function setMode(key, feed) {
  clearTimeout(timer);
  liveController?.abort();
  liveController = null;
  token = key;
  scope = feed?.scope || '';
  lastSync = Date.now();
  history = [];
  metricTick = -1;
  selectedId = null;
  data = feed ? feed.orders.map(liveOrder) : simulation(routes, seconds);
  $('#playback').hidden = Boolean(key);
  $('#refresh').hidden = !key;
  $('#modeText').textContent = key ? 'Live feed' : 'Simulation';
  $('#city').innerHTML = key ? scope + ' · Live feed' : icon('map-pin') + 'Hyderabad, IN';
  notice('');
  playback();
  connection.close();
  changeView('dispatch');
  if (key) timer = setTimeout(refresh, 5000);
}
async function refresh() {
  if (!token || liveController || document.hidden) return;
  clearTimeout(timer);
  const controller = new AbortController();
  liveController = controller;
  $('#refresh').disabled = true;
  try {
    const feed = await readApi(
      '/api/dashboard',
      token,
      AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
    );
    if (controller.signal.aborted) return;
    data = feed.orders.map(liveOrder);
    lastSync = Date.now();
    notice('');
    render();
  } catch (error) {
    if (controller.signal.aborted) return;
    notice('Updates paused · Last synced ' + dateTime(lastSync) + ' IST. ' + error.message);
  } finally {
    if (liveController === controller) {
      liveController = null;
      timer = setTimeout(refresh, 5000);
    }
    $('#refresh').disabled = false;
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refresh();
});
$('#refresh').onclick = refresh;
$('#mode').onclick = () => {
  $('#authError').textContent = '';
  connection.showModal();
};
$('#useDemo').onclick = () => setMode('');
connection.onclose = () => {
  $('#token').value = '';
  authAttempt?.abort();
};
let authAttempt;
$('#credentials').onsubmit = async (e) => {
  e.preventDefault();
  const key = $('#token')
    .value.trim()
    .replace(/^Bearer\s+/i, '');
  const submit = $('#credentials .primary');
  $('#authError').textContent = '';
  submit.disabled = true;
  const controller = new AbortController();
  authAttempt = controller;
  try {
    const feed = await readApi(
      '/api/dashboard',
      key,
      AbortSignal.any([controller.signal, AbortSignal.timeout(20000)])
    );
    if (!controller.signal.aborted) setMode(key, feed);
  } catch (error) {
    $('#authError').textContent = error.message;
  } finally {
    submit.disabled = false;
    authAttempt = null;
  }
};

try {
  const [city, paths] = await Promise.all(
    ['city.json', 'routes.json'].map((file) => fetch(file).then((r) => r.json()))
  );
  routes = paths.map(routeInfo);
  map = cityMap(city, select, icon);
  setMode('');
  tick();
  setInterval(tick, 250);
} catch (error) {
  notice('Map unavailable. Reload to try again.');
  console.error(error);
}
