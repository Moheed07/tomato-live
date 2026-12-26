import { duration, numberOf } from './data.js';

export function cityMap(city, select, icon) {
  const plane = document.querySelector('#plane');
  const pins = document.querySelector('#pins');
  const streets = document.querySelector('#streets');
  const route = document.querySelector('#route');
  const layers = { fleet: true, stops: true, labels: true };
  const markers = new Map();
  const geometry = {};
  let width,
    height,
    scale,
    center,
    active,
    orders = [],
    drag,
    zoom = 1;
  const bounds = [0, 0, 20480, 12288];
  const project = ([x, y]) => [
    (x - center[0]) * scale + width / 2,
    (y - center[1]) * scale + height / 2,
  ];
  const inside = ([x, y]) => x > 0 && y > 0 && x < bounds[2] && y < bounds[3];

  for (const name of ['water', 'green', 'road', 'main', 'avenue', 'highway']) {
    const path = new Path2D();
    for (const points of city[name]) {
      path.moveTo(points[0], points[1]);
      for (let k = 2; k < points.length; k += 2) path.lineTo(points[k], points[k + 1]);
      if (name === 'water' || name === 'green') path.closePath();
    }
    geometry[name] = path;
  }

  function context(canvas) {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    return ctx;
  }

  function drawBase() {
    const ctx = context(streets);
    ctx.fillStyle = '#f1f4f6';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#dfe6ea';
    for (let x = 0; x < width; x += 32) for (let y = 0; y < height; y += 32) ctx.fillRect(x, y, 2, 2);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(scale, scale);
    ctx.translate(-center[0], -center[1]);
    ctx.fillStyle = '#e9e9e4';
    ctx.fillRect(...bounds);
    ctx.fillStyle = '#cce6cb';
    ctx.fill(geometry.green);
    ctx.fillStyle = '#add8f4';
    ctx.fill(geometry.water);
    const weight = Math.min(1.8, Math.max(0.68, Math.sqrt(scale * 10)));
    function stroke(key, size, color) {
      ctx.strokeStyle = color;
      ctx.lineWidth = (size * weight) / scale;
      ctx.stroke(geometry[key]);
    }
    if (scale > 0.045) stroke('road', 1.35, '#fffefa');
    stroke('main', 3.1, '#d9dad7');
    stroke('avenue', 5.4, '#d4d6d3');
    stroke('highway', 6.1, '#d4d6d3');
    stroke('main', 2.25, '#ffffff');
    stroke('avenue', 4.05, '#fff');
    stroke('highway', 4.8, '#fff7dd');
    ctx.restore();
    if (!layers.labels) return;
    const used = [];
    function label(text, coords, water = false, minor = false) {
      const [x, y] = project(coords);
      if (x < 0 || x > width || y < 0 || y > height) return;
      ctx.font = water
        ? 'italic 14px Georgia'
        : minor
          ? '500 10px Inter, sans-serif'
          : '600 11px Inter, sans-serif';
      ctx.textAlign = 'center';
      const half = ctx.measureText(text).width / 2 + 10;
      if (used.some(([a, b, w]) => Math.abs(x - a) < half + w && Math.abs(y - b) < 31)) return;
      ctx.lineWidth = 3;
      ctx.strokeStyle = water ? '#add8f4' : '#ffffffbd';
      ctx.strokeText(text, x, y);
      ctx.fillStyle = water ? '#4289b7' : minor ? '#848b91' : '#68717b';
      ctx.fillText(text, x, y);
      used.push([x, y, half]);
    }
    label('Hussain Sagar', [11470, 4980], true);
    const priority = [
      'Banjara Hills',
      'Jubilee Hills',
      'Somajiguda',
      'Ameerpet',
      'Himayatnagar',
      'Begumpet',
      'Khairatabad',
      'Secunderabad',
      'Masab Tank',
      'Nampally',
      'Musheerabad',
      'Kavadiguda',
      'Balkampet',
      'Yousufguda',
    ];
    for (const name of priority) {
      const point = city.labels.find((p) => p[0] === name);
      if (point) label(name.toUpperCase(), point.slice(1));
    }
    if (scale > 0.08) for (const [name, x, y] of city.labels) label(name, [x, y], false, true);
  }

  function drawRoute() {
    const ctx = context(route);
    if (!active) return;
    const line = new Path2D();
    active.route.points.forEach((point, i) => {
      const [x, y] = project(point);
      if (i === 0) line.moveTo(x, y);
      else line.lineTo(x, y);
    });
    if (!active.timeline) ctx.setLineDash([8, 7]);
    ctx.strokeStyle = '#ffffffec';
    ctx.lineWidth = 8;
    ctx.stroke(line);
    ctx.strokeStyle = '#f3483c';
    ctx.lineWidth = 4.5;
    ctx.stroke(line);
  }

  function drawPins() {
    const current = new Set();
    function pin(key, coords, classes, symbol, label, order, tip = '') {
      current.add(key);
      let el = markers.get(key);
      if (!el) {
        el = document.createElement('button');
        el.addEventListener('click', () => select(el.dataset.id));
        markers.set(key, el);
        pins.append(el);
      }
      el.dataset.id = order.id;
      el.className = 'pin ' + classes;
      el.setAttribute('aria-label', label);
      el.title = label;
      const content = symbol + tip;
      if (el.dataset.content !== content) {
        el.dataset.content = content;
        el.innerHTML = icon(symbol) + (tip ? '<span class="tooltip">' + tip + '</span>' : '');
      }
      const [x, y] = project(coords);
      const stop = classes.includes('stop');
      el.style.transform =
        'translate(' +
        x +
        'px,' +
        y +
        'px) ' +
        (stop ? 'translate(-50%,-86%) rotate(-45deg)' : 'translate(-50%,-50%)');
    }
    if (active && layers.stops) {
      pin(
        'shop',
        active.origin || active.route.points[0],
        'stop shop',
        'utensils',
        'Pickup · ' + active.pickup,
        active
      );
      pin('drop', active.route.points.at(-1), 'stop', 'home', 'Drop-off · ' + active.drop, active);
    }
    const seen = new Set();
    for (const order of [active, ...orders]) {
      if (!order || !order.position || !order.rider || seen.has(order.riderId)) continue;
      const selected = active === order;
      if (!selected && !layers.fleet) continue;
      seen.add(order.riderId);
      const color = selected
        ? 'current red'
        : !order.online
          ? 'gray'
          : order.status === 'PICKED_UP'
            ? 'green'
            : 'blue';
      const eta = order.online ? duration(order.eta) + ' ETA' : 'Offline';
      pin(
        order.riderId,
        order.position,
        color,
        'moped',
        order.rider + ' · ' + numberOf(order),
        order,
        selected ? eta : ''
      );
    }
    for (const [key, el] of markers) {
      if (current.has(key)) continue;
      el.remove();
      markers.delete(key);
    }
  }

  function paint() {
    if (!width || !height) return;
    drawBase();
    drawRoute();
    drawPins();
  }

  function fit() {
    width = plane.clientWidth;
    height = plane.clientHeight;
    if (!width || !height) return;
    zoom = 1;
    const visibleHeight = Math.max(140, height - 170);
    if (!active || (active.overview && width >= 540)) {
      center = [9540, 5180];
      scale = Math.min(width / 7960, visibleHeight / 2850);
    } else {
      const coords = active.origin ? [...active.route.points, active.origin] : active.route.points;
      const x = coords.map((p) => p[0]),
        y = coords.map((p) => p[1]);
      const left = Math.min(...x),
        top = Math.min(...y);
      const w = Math.max(...x) - left,
        h = Math.max(...y) - top;
      scale = Math.min(
        (width - 140) / Math.max(1, w),
        visibleHeight / Math.max(1, h),
        active.timeline?.length ? 0.14 : 0.24
      );
      center = [left + w / 2, top + h / 2 + 18 / scale];
    }
    paint();
  }

  function pan(dx, dy) {
    center[0] -= dx / scale;
    center[1] -= dy / scale;
    paint();
  }
  function resize(factor, px = width / 2, py = height / 2) {
    const old = scale;
    const next = Math.max(0.5, Math.min(8, zoom * factor));
    scale *= next / zoom;
    zoom = next;
    center[0] += (px - width / 2) * (1 / old - 1 / scale);
    center[1] += (py - height / 2) * (1 / old - 1 / scale);
    paint();
  }
  plane.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    plane.setPointerCapture(e.pointerId);
    drag = [e.clientX, e.clientY];
  });
  plane.addEventListener('pointermove', (e) => {
    if (!drag) return;
    pan(e.clientX - drag[0], e.clientY - drag[1]);
    drag = [e.clientX, e.clientY];
  });
  plane.addEventListener('lostpointercapture', () => {
    drag = null;
  });
  plane.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      resize(e.deltaY < 0 ? 1.18 : 1 / 1.18, e.offsetX, e.offsetY);
    },
    { passive: false }
  );
  plane.addEventListener('keydown', (e) => {
    const offsets = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] };
    if (offsets[e.key]) {
      e.preventDefault();
      pan(...offsets[e.key]);
    }
    if (e.key === '+' || e.key === '=') resize(1.4);
    if (e.key === '-') resize(1 / 1.4);
  });
  document.querySelector('#plus').onclick = () => resize(1.4);
  document.querySelector('#minus').onclick = () => resize(1 / 1.4);
  document.querySelector('#fit').onclick = fit;
  const expand = document.querySelector('#expand');
  expand.onclick = () => {
    const wide = document.querySelector('#map').classList.toggle('expanded');
    expand.innerHTML = icon(wide ? 'minimize-2' : 'maximize-2');
    expand.setAttribute('aria-label', wide ? 'Restore map' : 'Expand map');
  };
  document.addEventListener('keydown', (e) => {
    if (
      e.key === 'Escape' &&
      document.querySelector('#map.expanded') &&
      !document.querySelector('dialog[open]')
    )
      expand.click();
  });
  document.querySelectorAll('[data-layer]').forEach(
    (input) =>
      (input.onchange = () => {
        layers[input.dataset.layer] = input.checked;
        paint();
      })
  );
  new ResizeObserver(fit).observe(plane);
  document.fonts.ready.then(() => {
    if (center) paint();
  });
  return {
    update(next, all, reset) {
      const changed = active?.id !== next?.id || !!active?.position !== !!next?.position;
      active = next;
      orders = all;
      if (reset || changed || !center) fit();
      else if (width && height) {
        drawPins();
        if (!active?.timeline) drawRoute();
      }
    },
    inside,
  };
}
