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
let live = {speed: 0, limit: 0, demo: true}, sample = true, job = null;
let real = false, world = null, way = null, pins = [], panned = false, target = null, askedAt = 0, offering = null;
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
  let k = 0, best = Infinity;
  for (let i = 0; i < way.length - 1; i++) {
    const [a, b] = [way[i], way[i + 1]], dx = b[0] - a[0], dy = b[1] - a[1], len = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((pos[0] - a[0]) * dx + (pos[1] - a[1]) * dy) / len));
    const d = Math.hypot(pos[0] - a[0] - t * dx, pos[1] - a[1] - t * dy);
    if (d < best) { best = d; k = i; }
  }
  ahead = [pos, ...way.slice(k + 1)]; behind = [...way.slice(0, k + 1), pos];
}
const remaining = () => ahead.reduce((sum, p, i) => i ? sum + dist(ahead[i - 1], p) : 0, 0);
function pointAt(s) {
  for (let i = 1; i < ahead.length; i++) {
    const len = dist(ahead[i - 1], ahead[i]);
    if (s <= len && len) return [ahead[i - 1][0] + (ahead[i][0] - ahead[i - 1][0]) * s / len, ahead[i - 1][1] + (ahead[i][1] - ahead[i - 1][1]) * s / len];
    s -= len;
  }
  return ahead[ahead.length - 1];
}
// a turn is where the road's direction changes sharply over a short stretch (curves are spread out, so they don't count)
function nextTurn() {
  const total = Math.min(remaining(), 8000);
  for (let s = 15; s < total - 10; s += 10) {
    const p = pointAt(s), before = bearing(pointAt(Math.max(0, s - 30)), p), after = bearing(p, pointAt(s + 30));
    const turn = ((after - before + 540) % 360) - 180;
    if (Math.abs(turn) > 48) return {d: s, right: turn > 0, p, after: bearing(p, pointAt(s + 45))};
  }
  return null;
}

// ---- drawing
const COMPANY = ['Companies', 'Company', 'M4 21V7l8-4 8 4v14M9 21v-6h6v6'];
const LAYERS = `<path id="passed"/><path id="casing"/><path id="route"/><g id="pins"></g><g id="turnMark"></g>
    <g id="truck"><circle r="30" class="halo"/><path d="M0 -20L17 16L0 8L-17 16Z" class="arrow"/></g>`;
const line = pts => pts.length ? 'M' + pts.map(p => p[0].toFixed(0) + ' ' + p[1].toFixed(0)).join('L') : '';
function buildMap() {
  let roads = '', major = '', blocks = '';
  links.forEach((to, a) => to.filter(b => b > a).forEach(b => {
    const d = line([nodes[a], nodes[b]]);
    if (b === a + 1 ? Math.floor(a / COLS) % 3 === 0 : a % COLS === 4) major += d; else roads += d;
  }));
  nodes.forEach((p, i) => { if (i % 3 === 0) blocks += `<rect class="${i % 9 === 0 ? 'park' : 'block'}" x="${p[0] + 50}" y="${p[1] + 50}" width="${90 + i % 4 * 15}" height="${80 + i % 5 * 12}" rx="14"/>`; });
  $('world').innerHTML = `${blocks}<path class="road" d="${roads}"/><path class="major" d="${major}"/><path class="dash" d="${major}"/>
    ${LAYERS}`;
}
function buildReal() {
  const d = ['', '', '', ''];
  world.shapes.forEach(s => {
    let path = 'M' + s.p[0] + ' ' + s.p[1];
    for (let i = 2; i < s.p.length; i += 2) path += 'L' + s.p[i] + ' ' + s.p[i + 1];
    d[s.k] += s.k === 3 ? path + 'Z' : path;
  });
  $('world').innerHTML = `<path class="yard" d="${d[3]}"/><path class="local" d="${d[2]}"/><path class="divided" d="${d[1]}"/>
    <path class="freeway" d="${d[0]}"/><path class="dash" d="${d[0]}"/>${LAYERS}`;
  draw();
}
function draw() {
  split();
  // while following, only the nearby part of a long route is drawn, to keep the phone smooth
  let shownAhead = ahead, shownBehind = behind;
  if (real && follow) {
    const end = ahead.findIndex(p => dist(pos, p) > 6000);
    if (end >= 0) shownAhead = ahead.slice(0, end + 1);
    shownBehind = behind.slice(-200);
  }
  $('route').setAttribute('d', line(shownAhead));
  $('casing').setAttribute('d', line(shownAhead));
  $('passed').setAttribute('d', line(shownBehind));
  const chosen = [stop, preview].filter(Boolean);
  let all;
  if (real) {
    all = (world?.pois || []).filter(p => KINDS[p.kind] || p.kind === 'company').map(p => ({kind: p.kind, xy: [p.x, p.y], big: false}))
      .concat(chosen.map(p => ({kind: p.kind, xy: [p.x, p.y], big: true})));
  } else all = places.map(p => ({kind: p.kind, xy: nodes[p.at], big: chosen.includes(p)}));
  $('pins').innerHTML = all.map(p => `<g transform="translate(${p.xy}) scale(${1 / cam.z})" class="pin${p.big ? ' big' : ''}">
    <circle r="${p.big ? 20 : 12}"/><path transform="translate(-9,-9) scale(.75)" d="${(KINDS[p.kind] || COMPANY)[2]}"/></g>`).join('');
}
function camera() {
  const w = innerWidth, h = innerHeight;
  if (follow) { cam.x = pos[0]; cam.y = pos[1]; cam.rot = heading; }
  else if (!panned) { cam.x = pos[0]; cam.y = pos[1]; cam.rot = 0; }
  // the svg is three screens wide and tall so a tilted or rotated view never shows an edge
  $('world').setAttribute('transform', `translate(${w * 1.5} ${h * (follow ? 1.68 : 1.5)}) scale(${cam.z}) rotate(${-cam.rot}) translate(${-cam.x} ${-cam.y})`);
  $('tilt').style.transform = follow ? 'perspective(900px) rotateX(38deg)' : 'none';
  $('truck').setAttribute('transform', `translate(${pos}) rotate(${heading}) scale(${1 / cam.z})`);
  $('compass').firstElementChild.style.transform = `rotate(${-cam.rot}deg)`;
  $('track').classList.toggle('on', follow);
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
  $('turnMark').innerHTML = turn ? `<path transform="translate(${turn.p}) rotate(${turn.after}) scale(${1.7 / cam.z})" d="M0 10V-14M-8 -6L0 -15L8 -6"/>` : '';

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
      closeSearch(); preview = x.place; follow = false; panned = true; [cam.x, cam.y] = x.xy; cam.rot = 0; draw();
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
$('track').onclick = () => { follow = !follow; panned = false; if (follow) cam.z = 1.3; else cam.rot = 0; closeSearch(); draw(); };
$('compass').onclick = () => { follow = false; panned = false; };
$('sound').onclick = () => cycleMode();
const fingers = new Map();
const map = $('view');
map.onpointerdown = e => { closeSearch(); fingers.set(e.pointerId, [e.clientX, e.clientY]); map.setPointerCapture(e.pointerId); };
map.onpointerup = map.onpointercancel = e => fingers.delete(e.pointerId);
map.onpointermove = e => {
  const old = fingers.get(e.pointerId); if (!old) return;
  const now = [e.clientX, e.clientY], other = [...fingers].find(f => f[0] !== e.pointerId)?.[1];
  fingers.set(e.pointerId, now);
  if (other) { cam.z = Math.min(3, Math.max(.25, cam.z * dist(now, other) / (dist(old, other) || 1))); draw(); return; }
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
    stop = preview = null; panned = follow = false; cam.z = 1;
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
  if (live.speed > 0) draw(); else split();
  camera(); if (tick++ % 6 === 0) hud();
});
})();
