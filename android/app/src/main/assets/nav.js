// Waze-style navigation. With a map built on the PC the roads are the player's own ATS map (unit = 1 game metre);
// until then a SAMPLE network is shown (unit = 10 m). Uses $, A, state, open, cycleMode, clockText from index.html.
(() => {
const COLS = 10, ROWS = 14, GAP = 220, MI = 160.934;          // world units per mile
const node = i => { const c = i % COLS, r = Math.floor(i / COLS);
  return [c * GAP + 45 * Math.sin(r * 2.1 + c * 1.3), r * GAP + 45 * Math.cos(c * 1.7 + r)]; };
const nodes = Array.from({length: COLS * ROWS}, (_, i) => node(i));
const links = nodes.map(() => []);
const join = (a, b) => { links[a].push(b); links[b].push(a); };
nodes.forEach((_, i) => {
  const c = i % COLS, r = Math.floor(i / COLS);
  if (c < COLS - 1 && (r % 3 === 0 || (i * 7) % 5)) join(i, i + 1);
  if (r < ROWS - 1) join(i, i + COLS);
});
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function path(from, to, avoid) {                              // Dijkstra
  const best = {[from]: 0}, prev = {}, todo = new Set([from]);
  while (todo.size) {
    let u = null; for (const k of todo) if (u === null || best[k] < best[u]) u = k;
    todo.delete(u); if (u === to) break;
    for (const v of links[u]) {
      if (u === from && v === avoid) continue;                // no immediate U-turn
      const d = best[u] + dist(nodes[u], nodes[v]);
      if (best[v] === undefined || d < best[v]) { best[v] = d; prev[v] = u; todo.add(v); }
    }
  }
  if (best[to] === undefined) return avoid === undefined ? [from] : path(from, to);
  const out = [to]; while (out[0] !== from) out.unshift(prev[out[0]]);
  return out;
}

const KINDS = {
  sleep: ['Rest areas', 'Sleep', 'M3 7v12M3 15h18v4M21 15v-2a3 3 0 0 0-3-3h-7v5M7 12.5a1.8 1.8 0 1 0 0-.1'],
  service: ['Service shops', 'Service', 'M14.5 6a4 4 0 0 0 5 5L11 19.5a2.1 2.1 0 0 1-3-3L16.500 8M14.5 6l3-2 3 3-2 3'],
  garage: ['Garages', 'Garage', 'M3 21V9l9-5 9 5v12M7 21v-8h10v8M7 17h10'],
  fuel: ['Gas stations', 'Gas', 'M6 8h12v13H6zM8 8V4h6l4 4M9 12l6 5M15 12l-6 5']
};
const places = [];
Object.keys(KINDS).forEach((kind, k) => [0, 1, 2, 3, 4].forEach(n => {
  const at = (17 + k * 31 + n * 29) % nodes.length;
  places.push({kind, at, name: `${KINDS[kind][1]} ${['Junction', 'Valley', 'Ridge', 'Crossing', 'Flats'][n]}`});
}));

let route = [], seg = 0, along = 0, dest = 127, stop = null, preview = null;
let pos = nodes[4], heading = 180, cam = {x: pos[0], y: pos[1], z: .75, rot: 0}, follow = false;
let turned = false, twist = 0;          // the map was rotated by hand
let live = {speed: 0, limit: 0, demo: true}, sample = true, job = null;
let real = false, world = null, way = null, pins = [], panned = false, target = null, askedAt = 0, offering = null;
let last0 = 0;                                                // route segment the truck was last on
let ahead = [], behind = [];                                  // the route in front of and behind the truck
const perMile = () => real ? 82.1 : MI;                       // world units in one mile as the game shows it
const ask = m => window.linkSend && window.linkSend(m);

function reroute() {
  const ahead = route[seg + 1]?.id ?? 4, behind = route[seg]?.id;
  let ids = stop ? path(ahead, stop.at, behind).concat(path(stop.at, dest).slice(1)) : path(ahead, dest, behind);
  const rest = ids.map(id => ({id, p: nodes[id]}));
  route = route.length ? [{id: behind, p: pos}, ...rest] : rest;
  seg = 0; along = 0; draw();
}
const bearing = (a, b) => Math.atan2(b[0] - a[0], a[1] - b[1]) * 180 / Math.PI;
function split() {
  if (!real) {
    const on = sample && route.length;
    ahead = on ? [pos, ...route.slice(seg + 1).map(n => n.p)] : [];
    behind = on ? [...route.slice(0, seg + 1).map(n => n.p), pos] : [];
    return;
  }
  if (!way || !way.length) { ahead = []; behind = []; return; }
  const nearest = (from, to) => {
    let k = 0, best = Infinity;
    for (let i = from; i < to; i++) {
      const [a, b] = [way[i], way[i + 1]], dx = b[0] - a[0], dy = b[1] - a[1], len = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((pos[0] - a[0]) * dx + (pos[1] - a[1]) * dy) / len));
      const x = pos[0] - a[0] - t * dx, y = pos[1] - a[1] - t * dy, d = x * x + y * y;
      if (d < best) { best = d; k = i; }
    }
    return [k, best];
  };
  let [k, best] = nearest(Math.max(0, last0 - 20), Math.min(way.length - 1, last0 + 200));
  if (best > 10000) [k] = nearest(0, way.length - 1);
  last0 = k;
  ahead = [pos, ...way.slice(k + 1)]; behind = [...way.slice(0, k + 1), pos];
}
const remaining = () => ahead.reduce((sum, p, i) => i ? sum + dist(ahead[i - 1], p) : 0, 0);
// a turn is where the road's direction changes sharply over a short stretch (curves are spread out, so they don't count)
function nextTurn() {
  const along = [0];
  for (let i = 1; i < ahead.length && along[i - 1] < 8100; i++) along.push(along[i - 1] + dist(ahead[i - 1], ahead[i]));
  const at = s => {
    let lo = 1, hi = along.length - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (along[m] < s) lo = m + 1; else hi = m; }
    const a = ahead[lo - 1], b = ahead[lo], f = Math.max(0, Math.min(1, (s - along[lo - 1]) / (along[lo] - along[lo - 1] || 1)));
    return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  };
  const total = Math.min(along[along.length - 1], 8000);
  for (let s = 15; s < total - 10; s += 10) {
    const p = at(s), before = bearing(at(Math.max(0, s - 30)), p), after = bearing(p, at(s + 30));
    const turn = ((after - before + 540) % 360) - 180;
    if (Math.abs(turn) > 48) return {d: s, right: turn > 0, p, after: bearing(p, at(s + 45))};
  }
  return null;
}

// ---- drawing
const COMPANY = ['Companies', 'Company', 'M4 21V7l8-4 8 4v14M9 21v-6h6v6'];
const canvas = $('canvas'), ctx = canvas.getContext('2d');
const ARROW = new Path2D('M0 -20L17 16L0 8L-17 16Z'), TURN = new Path2D('M0 10V-14M-8 -6L0 -15L8 -6');
const icons = {};
let layers = [], mark = null, dirty = true, drawn = '', ink = {};
function inks() {
  const css = getComputedStyle($('maps')), next = {};
  ['land', 'road', 'major', 'park', 'block'].forEach(n => next[n] = css.getPropertyValue('--' + n).trim());
  if (next.land !== ink.land) { ink = next; dirty = true; }
}
const trace = (path, pts) => pts.forEach((p, i) => i ? path.lineTo(p[0], p[1]) : path.moveTo(p[0], p[1]));
function buildMap() {
  const roads = new Path2D(), major = new Path2D(), blocks = new Path2D(), parks = new Path2D();
  links.forEach((to, a) => to.filter(b => b > a).forEach(b =>
    trace((b === a + 1 ? Math.floor(a / COLS) % 3 === 0 : a % COLS === 4) ? major : roads, [nodes[a], nodes[b]])));
  nodes.forEach((p, i) => { if (i % 3 === 0) (i % 9 === 0 ? parks : blocks).roundRect(p[0] + 50, p[1] + 50, 90 + i % 4 * 15, 80 + i % 5 * 12, 14); });
  layers = [{path: blocks, fill: 'block'}, {path: parks, fill: 'park'}, {path: roads, ink: 'road', width: 14}, {path: major, ink: 'major', width: 30}];
  dirty = true;
}
function buildReal() {
  const d = [0, 1, 2, 3].map(() => new Path2D());
  world.shapes.forEach(s => {
    const path = d[s.k];
    path.moveTo(s.p[0], s.p[1]);
    for (let i = 2; i < s.p.length; i += 2) path.lineTo(s.p[i], s.p[i + 1]);
    if (s.k === 3) path.closePath();
  });
  layers = [{path: d[3], fill: 'block'}, {path: d[2], ink: 'road', width: 12}, {path: d[1], ink: 'major', width: 18}, {path: d[0], ink: 'major', width: 24}];
  draw();
}
// something on the map changed: work the route out again and repaint on the next frame
function draw() { split(); dirty = true; }
function stroke(path, color, width) { ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke(path); }
function disc(r, fill) { ctx.beginPath(); ctx.arc(0, 0, r, 0, 2 * Math.PI); ctx.fillStyle = fill; ctx.fill(); }
function at(p, angle, scale, paint) {
  ctx.save(); ctx.translate(p[0], p[1]); ctx.rotate(angle * Math.PI / 180); ctx.scale(scale, scale); paint(); ctx.restore();
}
function paint() {
  const w = innerWidth, h = innerHeight, q = Math.min(devicePixelRatio || 1, 1.25);
  const wide = Math.round(w * 2 * q), tall = Math.round(h * 2.05 * q);
  if (canvas.width !== wide || canvas.height !== tall) { canvas.width = wide; canvas.height = tall; }
  ctx.setTransform(q, 0, 0, q, 0, 0); ctx.clearRect(0, 0, w * 2, h * 2.05);
  ctx.translate(w, h * (follow ? 1.68 : 1.5)); ctx.scale(cam.z, cam.z); ctx.rotate(-cam.rot * Math.PI / 180); ctx.translate(-cam.x, -cam.y);
  ctx.lineJoin = ctx.lineCap = 'round';
  layers.forEach(l => { if (l.fill) { ctx.fillStyle = ink[l.fill]; ctx.fill(l.path); } else stroke(l.path, ink[l.ink], l.width); });

  // while following, only the nearby part of a long route is drawn
  let front = ahead, back = behind;
  if (real && follow) {
    const end = ahead.findIndex(p => dist(pos, p) > 6000);
    if (end >= 0) front = ahead.slice(0, end + 1);
    back = behind.slice(-200);
  }
  const route2d = new Path2D(), passed = new Path2D();
  trace(route2d, front); trace(passed, back);
  stroke(passed, '#cfaaf7', 18); stroke(route2d, '#4a1191', 24); stroke(route2d, '#7a22e0', 18);

  const chosen = [stop, preview].filter(Boolean);
  const all = real
    ? (world?.pois || []).filter(p => KINDS[p.kind] || p.kind === 'company').map(p => ({kind: p.kind, xy: [p.x, p.y]}))
      .concat(chosen.map(p => ({kind: p.kind, xy: [p.x, p.y], big: true})))
    : places.map(p => ({kind: p.kind, xy: nodes[p.at], big: chosen.includes(p)}));
  all.forEach(p => at(p.xy, 0, 1 / cam.z, () => {
    disc(p.big ? 20 : 12, p.big ? '#ffcc33' : '#fff'); ctx.strokeStyle = p.big ? '#fff' : '#2f7cf6'; ctx.lineWidth = p.big ? 4 : 2; ctx.stroke();
    ctx.translate(-9, -9); ctx.scale(.75, .75);
    const d = KINDS[p.kind] ? KINDS[p.kind][2] : 'M4 21V7l8-4 8 4v14M9 21v-6h6v6';
    stroke(icons[d] ||= new Path2D(d), '#1d212b', 2);
  }));
  if (mark) at(mark.p, mark.after, 1.7 / cam.z, () => stroke(TURN, '#fff', 5));
  at(pos, heading, 1 / cam.z, () => { disc(30, 'rgba(90,100,120,.28)'); ctx.fillStyle = '#35c4f5'; ctx.fill(ARROW); stroke(ARROW, '#fff', 4); });
}
function camera() {
  if (follow) { cam.x = pos[0]; cam.y = pos[1]; cam.rot = heading; }
  else if (!panned) { cam.x = pos[0]; cam.y = pos[1]; if (!turned) cam.rot = 0; }
  $('tilt').style.transform = follow ? 'perspective(900px) rotateX(38deg)' : 'none';
  $('compass').firstElementChild.style.transform = `rotate(${-cam.rot}deg)`;
  $('track').classList.toggle('on', follow);
  // repaint only when the view actually moved: a parked truck costs the phone nothing
  const view = [pos[0], pos[1], heading, cam.x, cam.y, cam.z, cam.rot].map(v => v.toFixed(1)).join() + follow + innerWidth + innerHeight;
  if (dirty || view !== drawn) { drawn = view; dirty = false; paint(); }
}

// ---- banner, lanes, footer
const miles = u => (u / perMile()).toFixed(u < perMile() * 10 ? 1 : 0) + ' mi';
const arrowPath = right => right ? 'M7 21V11a3 3 0 0 1 3-3h8M14 4l4 4-4 4' : 'M17 21V11a3 3 0 0 0-3-3H6M10 4L6 8l4 4';
function hud() {
  const shown = ahead.length > 1;
  const turn = shown ? nextTurn() : null;
  $('turnIcon').innerHTML = turn ? `<path d="${arrowPath(turn.right)}"/>` : '<path d="M12 21V4M7 9l5-5 5 5"/>';
  $('turnDist').textContent = shown ? miles(turn ? turn.d : remaining()) : real ? 'No route' : 'Sample map';
  $('turnName').textContent = !shown ? (real ? 'Take a job or add a stop' : 'Build your map on the PC') : turn ? (turn.right ? 'Turn right' : 'Turn left') : 'Destination';
  const lanes = turn && turn.d < perMile() * .4;
  $('lanes').classList.toggle('on', !!lanes);
  if (lanes) $('lanes').innerHTML = [0, 1, 2, 3].map(i => {
    const on = turn.right ? i >= 2 : i <= 1;
    return `<svg class="${on ? 'go' : ''}" viewBox="0 0 24 24"><path d="${on ? arrowPath(turn.right) : 'M12 21V4M7 9l5-5 5 5'}"/></svg>`;
  }).join('');
  if (String(turn?.p) !== String(mark?.p)) { mark = turn; dirty = true; }

  // the game's own miles and time are used while we are not detouring to a stop
  const game = !live.demo && live.routeDist > 0 && !(real && stop);
  const units = game ? live.routeDist / (real ? 19.6 : 10) : remaining();
  const mi = game ? live.routeDist / 1609.34 : units / perMile();
  const mins = game ? live.routeTime / 60 : mi / 55 * 60;
  const none = !game && ahead.length < 2;
  const eta = live.minutes !== undefined ? clockText(Math.round(live.minutes + mins)) : '--:--';
  $('eta').textContent = none ? '--:--' : eta;
  $('left').textContent = none ? 'No route' : `${mins >= 60 ? Math.floor(mins / 60) + ' h ' : ''}${Math.round(mins % 60)} min · ${mi.toFixed(mi < 10 ? 1 : 0)} mi`;
  $('street').textContent = stop ? `Stop: ${stop.name}  ✕` : '';
}

// ---- job details sheet
function jobSheet() {
  const j = job;
  $('job').innerHTML = !j ? '<p class="muted">No job right now.</p>' : '';
  if (!j) return;
  const rows = [['Cargo', `${j.cargo} · ${Math.round(j.weight * 2.20462).toLocaleString('en-US')} lb`],
    ['From', `${j.srcCompany}, ${j.srcCity}`], ['To', `${j.dstCompany}, ${j.dstCity}`],
    ['Pay', '$' + j.income.toLocaleString('en-US')], ['Distance', `${Math.round(j.plannedKm * .621371)} mi`],
    ['Deliver by', j.deadline ? `Day ${Math.floor(j.deadline / 1440) + 1}, ${clockText(j.deadline)}` : '-']];
  rows.forEach(([k, v]) => { const r = document.createElement('div'); const b = document.createElement('b'); b.textContent = v; r.append(k, b); $('job').append(r); });
}
let open40 = false, grab = null;
const sheet = () => { $('foot').style.height = ''; $('foot').classList.toggle('up', open40); };
$('foot').addEventListener('pointerdown', e => { if (e.target.closest('button')) return; grab = e.clientY; $('foot').setPointerCapture(e.pointerId); });
$('foot').addEventListener('pointerup', e => {
  if (grab === null) return;
  const dy = e.clientY - grab; grab = null;
  if (Math.abs(dy) < 8 && e.clientY < $('foot').getBoundingClientRect().top + 30) open40 = !open40;
  else if (dy < -30) open40 = true; else if (dy > 30) open40 = false;
  sheet();
});

// ---- search: nearest places within 20 km
function closeSearch() { $('kinds').classList.remove('on'); $('results').classList.remove('on'); }
$('search').onclick = () => { $('results').classList.remove('on'); $('kinds').classList.toggle('on'); };
$('kinds').innerHTML = Object.entries(KINDS).map(([k, v]) => `<button data-kind="${k}" aria-label="${v[1]}"><svg viewBox="0 0 24 24"><path d="${v[2]}"/></svg></button>`).join('');
$('kinds').querySelectorAll('button').forEach(b => b.onclick = () => {
  const kind = b.dataset.kind; $('kinds').classList.remove('on');
  if (real) return ask({want: 'places', kind});
  const near = places.filter(p => p.kind === kind).map(p => ({place: p, name: p.name, xy: nodes[p.at], u: dist(pos, nodes[p.at])}))
    .filter(x => x.u <= 2000).sort((a, b) => a.u - b.u);      // 2000 units = 20 km
  listPlaces(kind, near, 'Within 20 km · sample places');
});
function choose(x) {
  stop = x.place;
  if (real) ask({want: 'stop', id: stop.id}); else reroute();
}
function showCard(kind, x, text, no) { card(KINDS[kind][2], text, no, 'Add stop', () => choose(x)); }
function listPlaces(kind, list, note) {
  $('results').innerHTML = `<i></i><h2>${KINDS[kind][0]}</h2><small class="muted">${note}</small>` + (list.length ? '' : '<p class="muted">None found.</p>');
  list.forEach(x => {
    const row = document.createElement('button'); row.className = 'place';
    row.innerHTML = `<span><svg viewBox="0 0 24 24"><path d="${KINDS[kind][2]}"/></svg></span><div><b></b><small>${miles(x.u)} · ${Math.max(1, Math.round(x.u / perMile() / 55 * 60))} min</small></div>`;
    row.querySelector('b').textContent = x.name;
    row.onclick = () => {
      closeSearch(); preview = x.place; follow = turned = false; panned = true; [cam.x, cam.y] = x.xy; cam.rot = 0; draw();
      showCard(kind, x, `${x.name}, ${miles(x.u)}`, 'Cancel');
    };
    $('results').append(row);
  });
  $('results').classList.add('on');
}

// ---- alert card, same shape as a Waze road alert
let cardTimer;
function card(icon, text, no, yes, onYes) {
  clearTimeout(cardTimer);
  $('card').innerHTML = `<div><svg viewBox="0 0 24 24"><path d="${icon}"/></svg><b></b></div><div><button>${no}</button><button class="yes">${yes}</button></div>`;
  $('card').querySelector('b').textContent = text;
  const [n, y] = $('card').querySelectorAll('button');
  const done = () => { $('maps').classList.remove('alerting'); preview = null; panned = false; draw(); };
  n.onclick = done; y.onclick = () => { onYes(); done(); };
  open40 = false; sheet(); $('maps').classList.add('alerting');
}
function offer(kind, title) {
  if (real) { offering = {kind, title}; return ask({want: 'places', kind}); }
  const p = places.filter(p => p.kind === kind).sort((a, b) => dist(pos, nodes[a.at]) - dist(pos, nodes[b.at]))[0];
  showCard(kind, {place: p}, `${title}. ${p.name} is ${miles(dist(pos, nodes[p.at]))} away`, 'Not now');
}
$('street').onclick = () => { stop = null; if (real) ask({want: 'stop', id: -1}); else reroute(); };

// ---- controls and gestures on the map
$('track').onclick = () => { follow = !follow; panned = turned = false; if (follow) cam.z = 1.3; else cam.rot = 0; closeSearch(); draw(); };
$('compass').onclick = () => { follow = panned = turned = false; draw(); };
$('sound').onclick = () => cycleMode();
const fingers = new Map();
const map = $('view');
map.onpointerdown = e => { closeSearch(); twist = 0; fingers.set(e.pointerId, [e.clientX, e.clientY]); map.setPointerCapture(e.pointerId); };
map.onpointerup = map.onpointercancel = e => fingers.delete(e.pointerId);
map.onpointermove = e => {
  const old = fingers.get(e.pointerId); if (!old) return;
  const now = [e.clientX, e.clientY], other = [...fingers].find(f => f[0] !== e.pointerId)?.[1];
  fingers.set(e.pointerId, now);
  if (other) {
    cam.z = Math.min(3, Math.max(.25, cam.z * dist(now, other) / (dist(old, other) || 1)));
    // twisting two fingers rotates the map; a small dead zone keeps a plain pinch from turning it
    const angle = p => Math.atan2(p[1] - other[1], p[0] - other[0]);
    const turn = Math.atan2(Math.sin(angle(now) - angle(old)), Math.cos(angle(now) - angle(old)));
    twist += turn;
    if (Math.abs(twist) > .18) { follow = false; turned = true; cam.rot += turn * -180 / Math.PI; }
    draw(); return;
  }
  follow = false; panned = true;
  const a = cam.rot * Math.PI / 180, dx = (now[0] - old[0]) / cam.z, dy = (now[1] - old[1]) / cam.z;
  cam.x -= dx * Math.cos(a) - dy * Math.sin(a); cam.y -= dx * Math.sin(a) + dy * Math.cos(a);
};

// ---- data from the PC
let fuelLow = false, restLow = false;
window.navUpdate = d => {
  const wasSample = sample, wasReal = real;
  live = d.game ? d : {speed: 0, limit: 0, demo: true};
  sample = !d.game || !!d.demo;
  job = d.game ? d.job : null; jobSheet();
  real = !!(d.game && d.realMap && world);
  if (real) target = [d.x, d.z];
  if (real !== wasReal) {
    stop = preview = null; panned = follow = turned = false; cam.z = 1; last0 = 0;
    if (real) { pos = target; buildReal(); } else { buildMap(); route = []; pos = nodes[4]; reroute(); }
  } else if (!real && wasSample !== sample) draw();
  if (!d.game) return;
  if (d.fuel < .15 && !fuelLow) offer('fuel', 'Fuel low');
  if (d.rest <= 90 && !restLow) offer('sleep', 'Rest needed soon');
  fuelLow = d.fuel < .15 || (fuelLow && d.fuel < .2); restLow = d.rest <= 90;
};
window.navMessage = m => {
  if (m.type === 'map') { world = m; if (real) buildReal(); }
  if (m.type === 'route') {
    way = []; for (let i = 0; i < m.pts.length; i += 2) way.push([m.pts[i], m.pts[i + 1]]);
    if (real) { if (!m.stop) stop = null; draw(); }
  }
  if (m.type === 'places') {
    const list = m.list.map(p => ({place: {...p, kind: m.kind}, name: p.name, xy: [p.x, p.y], u: p.metres / 19.6}));
    if (offering && offering.kind === m.kind) {
      const {title} = offering; offering = null;
      if (list.length) showCard(m.kind, list[0], `${title}. ${list[0].name} is ${miles(list[0].u)} away`, 'Not now');
    } else listPlaces(m.kind, list, m.within ? 'Within 20 km' : 'None within 20 km · closest ones');
  }
};

buildMap(); reroute(); jobSheet();
let last = 0, tick = 0;
requestAnimationFrame(function frame(t) {
  requestAnimationFrame(frame);
  const dt = Math.min(.5, (t - last) / 1000);
  if (dt < .033) return;                                       // 30 fps is enough and saves the phone
  last = t;
  if (real) {
    // glide towards the position from the PC instead of jumping ten times a second
    const k = dist(pos, target) > 200 ? 1 : Math.min(1, dt * 8);
    pos = [pos[0] + (target[0] - pos[0]) * k, pos[1] + (target[1] - pos[1]) * k];
    heading += (((live.heading - heading + 540) % 360) - 180) * Math.min(1, dt * 6);
    const centre = panned ? [cam.x, cam.y] : pos;
    if (world && dist(centre, world.c) > 900 && t - askedAt > 1500) { askedAt = t; ask({want: 'map', x: centre[0], y: centre[1]}); }
  } else {
    // ATS distances are compressed, so the sample truck moves faster than real speed
    along += live.speed * .85 * dt;
    while (seg < route.length - 2 && along >= dist(route[seg].p, route[seg + 1].p)) { along -= dist(route[seg].p, route[seg + 1].p); seg++; }
    const a = route[seg].p, b = (route[seg + 1] || route[seg]).p, f = Math.min(1, along / (dist(a, b) || 1));
    pos = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
    if (a !== b) heading += (((bearing(a, b) - heading + 540) % 360) - 180) * Math.min(1, dt * 6);
    if (stop && (route[seg].id === stop.at)) stop = null;
    if (seg >= route.length - 2 && f >= 1) { dest = dest === 127 ? 12 : 127; reroute(); }
  }
  if (open !== 'maps') return;
  split();
  if (tick % 6 === 0) { inks(); hud(); }
  tick++; camera();
});
})();
