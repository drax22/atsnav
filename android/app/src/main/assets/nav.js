// Waze-style navigation. The road network below is a SAMPLE: the real ATS map is not extracted yet.
// World unit = 10 m. Uses $, A, state, open, cycleMode, clockText from index.html.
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

function reroute() {
  const ahead = route[seg + 1]?.id ?? 4, behind = route[seg]?.id;
  let ids = stop ? path(ahead, stop.at, behind).concat(path(stop.at, dest).slice(1)) : path(ahead, dest, behind);
  const rest = ids.map(id => ({id, p: nodes[id]}));
  route = route.length ? [{id: behind, p: pos}, ...rest] : rest;
  seg = 0; along = 0; draw();
}
function remaining() {
  let d = -along;
  for (let i = seg; i < route.length - 1; i++) d += dist(route[i].p, route[i + 1].p);
  return Math.max(0, d);
}
const bearing = (a, b) => Math.atan2(b[0] - a[0], a[1] - b[1]) * 180 / Math.PI;
function nextTurn() {
  let d = -along;
  for (let i = seg; i < route.length - 2; i++) {
    d += dist(route[i].p, route[i + 1].p);
    const turn = ((bearing(route[i + 1].p, route[i + 2].p) - bearing(route[i].p, route[i + 1].p) + 540) % 360) - 180;
    if (Math.abs(turn) > 40) return {d, right: turn > 0, p: route[i + 1].p, after: bearing(route[i + 1].p, route[i + 2].p)};
  }
  return null;
}

// ---- drawing
const NS = 'http://www.w3.org/2000/svg';
const line = pts => pts.length ? 'M' + pts.map(p => p[0].toFixed(0) + ' ' + p[1].toFixed(0)).join('L') : '';
function buildMap() {
  let roads = '', major = '', blocks = '';
  links.forEach((to, a) => to.filter(b => b > a).forEach(b => {
    const d = line([nodes[a], nodes[b]]);
    if (b === a + 1 ? Math.floor(a / COLS) % 3 === 0 : a % COLS === 4) major += d; else roads += d;
  }));
  nodes.forEach((p, i) => { if (i % 3 === 0) blocks += `<rect class="${i % 9 === 0 ? 'park' : 'block'}" x="${p[0] + 50}" y="${p[1] + 50}" width="${90 + i % 4 * 15}" height="${80 + i % 5 * 12}" rx="14"/>`; });
  $('world').innerHTML = `${blocks}<path class="road" d="${roads}"/><path class="major" d="${major}"/><path class="dash" d="${major}"/>
    <path id="passed"/><path id="casing"/><path id="route"/><g id="pins"></g><g id="turnMark"></g>
    <g id="truck"><circle r="30" class="halo"/><path d="M0 -20L17 16L0 8L-17 16Z" class="arrow"/></g>`;
}
function draw() {
  const ids = route.slice(seg + 1).map(n => n.p);
  $('route').setAttribute('d', sample ? line([pos, ...ids]) : '');
  $('casing').setAttribute('d', $('route').getAttribute('d'));
  $('passed').setAttribute('d', sample ? line([...route.slice(0, seg + 1).map(n => n.p), pos]) : '');
  const shown = places.filter(p => p === stop || p === preview);
  $('pins').innerHTML = places.map(p => `<g transform="translate(${nodes[p.at]}) scale(${1 / cam.z})" class="pin${shown.includes(p) ? ' big' : ''}">
    <circle r="${shown.includes(p) ? 20 : 12}"/><path transform="translate(-9,-9) scale(.75)" d="${KINDS[p.kind][2]}"/></g>`).join('');
}
function camera() {
  const w = innerWidth, h = innerHeight;
  if (follow) { cam.x = pos[0]; cam.y = pos[1]; cam.rot = heading; }
  // the svg is three screens wide and tall so a tilted or rotated view never shows an edge
  $('world').setAttribute('transform', `translate(${w * 1.5} ${h * (follow ? 1.68 : 1.5)}) scale(${cam.z}) rotate(${-cam.rot}) translate(${-cam.x} ${-cam.y})`);
  $('tilt').style.transform = follow ? 'perspective(900px) rotateX(38deg)' : 'none';
  $('truck').setAttribute('transform', `translate(${pos}) rotate(${heading}) scale(${1 / cam.z})`);
  $('compass').firstElementChild.style.transform = `rotate(${-cam.rot}deg)`;
  $('track').classList.toggle('on', follow);
}

// ---- banner, lanes, footer
const miles = u => (u / MI).toFixed(u < MI * 10 ? 1 : 0) + ' mi';
const arrowPath = right => right ? 'M7 21V11a3 3 0 0 1 3-3h8M14 4l4 4-4 4' : 'M17 21V11a3 3 0 0 0-3-3H6M10 4L6 8l4 4';
function hud() {
  const turn = sample ? nextTurn() : null;
  $('turnIcon').innerHTML = turn ? `<path d="${arrowPath(turn.right)}"/>` : '<path d="M12 21V4M7 9l5-5 5 5"/>';
  $('turnDist').textContent = !sample ? 'Sample map' : miles(turn ? turn.d : remaining());
  $('turnName').textContent = !sample ? 'Your ATS map comes next' : turn ? (turn.right ? 'Turn right' : 'Turn left') : 'Destination';
  const lanes = turn && turn.d < MI * .4;
  $('lanes').classList.toggle('on', !!lanes);
  if (lanes) $('lanes').innerHTML = [0, 1, 2, 3].map(i => {
    const on = turn.right ? i >= 2 : i <= 1;
    return `<svg class="${on ? 'go' : ''}" viewBox="0 0 24 24"><path d="${on ? arrowPath(turn.right) : 'M12 21V4M7 9l5-5 5 5'}"/></svg>`;
  }).join('');
  $('turnMark').innerHTML = turn ? `<path transform="translate(${turn.p}) rotate(${turn.after}) scale(${1.7 / cam.z})" d="M0 10V-14M-8 -6L0 -15L8 -6"/>` : '';

  // real miles and arrival time come from the game's own route when there is one
  const real = !live.demo && live.minutes !== undefined;
  const units = real ? live.routeDist / 10 : remaining();
  const mins = real ? live.routeTime / 60 : units / MI / 55 * 60;
  const none = real && !(live.routeDist > 0);
  const eta = live.minutes !== undefined ? clockText(Math.round(live.minutes + mins)) : '--:--';
  $('eta').textContent = none ? '--:--' : eta;
  $('left').textContent = none ? 'No route set in game' : `${mins >= 60 ? Math.floor(mins / 60) + ' h ' : ''}${Math.round(mins % 60)} min · ${miles(units)}`;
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
  const near = places.filter(p => p.kind === kind).map(p => ({p, d: dist(pos, nodes[p.at])}))
    .filter(x => x.d <= 2000).sort((a, b) => a.d - b.d);      // 2000 units = 20 km
  $('results').innerHTML = `<i></i><h2>${KINDS[kind][0]}</h2><small class="muted">Within 20 km · sample places</small>` +
    (near.length ? '' : '<p class="muted">Nothing within 20 km.</p>');
  near.forEach(({p, d}) => {
    const row = document.createElement('button'); row.className = 'place';
    row.innerHTML = `<span><svg viewBox="0 0 24 24"><path d="${KINDS[kind][2]}"/></svg></span><div><b>${p.name}</b><small>${miles(d)} · ${Math.max(1, Math.round(d / MI / 55 * 60))} min</small></div>`;
    row.onclick = () => {
      closeSearch(); preview = p; follow = false; [cam.x, cam.y] = nodes[p.at]; cam.rot = 0; draw();
      card(KINDS[kind][2], `${p.name}, ${miles(d)}`, 'Cancel', 'Add stop', () => { stop = p; reroute(); });
    };
    $('results').append(row);
  });
  $('results').classList.add('on');
});

// ---- alert card, same shape as a Waze road alert
let cardTimer;
function card(icon, text, no, yes, onYes) {
  clearTimeout(cardTimer);
  $('card').innerHTML = `<div><svg viewBox="0 0 24 24"><path d="${icon}"/></svg><b></b></div><div><button>${no}</button><button class="yes">${yes}</button></div>`;
  $('card').querySelector('b').textContent = text;
  const [n, y] = $('card').querySelectorAll('button');
  const done = () => { $('maps').classList.remove('alerting'); preview = null; draw(); };
  n.onclick = done; y.onclick = () => { onYes(); done(); };
  open40 = false; sheet(); $('maps').classList.add('alerting');
}
function offer(kind, title) {
  const near = places.filter(p => p.kind === kind).sort((a, b) => dist(pos, nodes[a.at]) - dist(pos, nodes[b.at]))[0];
  card(KINDS[kind][2], `${title}. ${near.name} is ${miles(dist(pos, nodes[near.at]))} away`, 'Not now', 'Add stop', () => { stop = near; reroute(); });
}
$('street').onclick = () => { stop = null; reroute(); };

// ---- controls and gestures on the map
$('track').onclick = () => { follow = !follow; if (follow) cam.z = 1.3; else cam.rot = 0; closeSearch(); draw(); };
$('compass').onclick = () => { follow = false; cam.rot = 0; };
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
  follow = false;
  const a = cam.rot * Math.PI / 180, dx = (now[0] - old[0]) / cam.z, dy = (now[1] - old[1]) / cam.z;
  cam.x -= dx * Math.cos(a) - dy * Math.sin(a); cam.y -= dx * Math.sin(a) + dy * Math.cos(a);
};

// ---- data from the PC
let fuelLow = false, restLow = false;
window.navUpdate = d => {
  const wasSample = sample;
  live = d.game ? d : {speed: 0, limit: 0, demo: true};
  sample = !d.game || !!d.demo;
  job = d.game ? d.job : null; jobSheet();
  if (wasSample !== sample) draw();
  if (!d.game) return;
  if (d.fuel < .15 && !fuelLow) offer('fuel', 'Fuel low');
  if (d.rest <= 90 && !restLow) offer('sleep', 'Rest needed soon');
  fuelLow = d.fuel < .15 || (fuelLow && d.fuel < .2); restLow = d.rest <= 90;
};

buildMap(); reroute(); jobSheet();
let last = 0, tick = 0;
requestAnimationFrame(function frame(t) {
  requestAnimationFrame(frame);
  const dt = Math.min(.5, (t - last) / 1000);
  if (dt < .033) return;                                       // 30 fps is enough and saves the phone
  last = t;
  // ATS distances are compressed, so the sample truck moves faster than real speed
  along += live.speed * .85 * dt;
  while (seg < route.length - 2 && along >= dist(route[seg].p, route[seg + 1].p)) { along -= dist(route[seg].p, route[seg + 1].p); seg++; }
  const a = route[seg].p, b = (route[seg + 1] || route[seg]).p, f = Math.min(1, along / (dist(a, b) || 1));
  pos = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
  if (a !== b) heading += (((bearing(a, b) - heading + 540) % 360) - 180) * Math.min(1, dt * 6);
  if (stop && (route[seg].id === stop.at)) stop = null;
  if (seg >= route.length - 2 && f >= 1) { dest = dest === 127 ? 12 : 127; reroute(); }
  if (open !== 'maps') return;
  if (live.speed > 0) draw();
  camera(); if (tick++ % 6 === 0) hud();
});
})();
