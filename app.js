{
const AMS = [52.3676, 4.9041];
const BBOX = '4.70,52.25,5.10,52.45';
const GC = {5:'#00693e', 4:'#4caf50', 3:'#a8d672', 2:'#f59e0b', 1:'#dc2626', f:'#2563eb'};
const GN = {5:'Top', 4:'Great', 3:'Good', 2:'Fair', 1:'Poor', f:'Ferry'};
const LEVELS = [5, 4, 3, 2, 1, 'f'];
const SPEEDS = {bike: 15 / 3.6, ebike: 21 / 3.6};   // average city speed in m/s, stops not included
let SPEED = SPEEDS.bike;
const FERRY_WAIT = 300;            // seconds
const LIGHT_WAIT = 20;             // average seconds lost per traffic light
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const store = {get(k){try{return JSON.parse(localStorage.getItem(k))}catch(e){return null}}, set(k,v){try{localStorage.setItem(k,JSON.stringify(v))}catch(e){}}};

/* ---------- small geometry helpers (metres, flat-earth is fine at city scale) ---------- */
const KX = 111320 * Math.cos(AMS[0] * Math.PI / 180), KY = 110540;
const dist = (a, b) => Math.hypot((a[1] - b[1]) * KX, (a[0] - b[0]) * KY);
function segDist(p, a, b){
  const px = (p[1] - a[1]) * KX, py = (p[0] - a[0]) * KY, bx = (b[1] - a[1]) * KX, by = (b[0] - a[0]) * KY;
  const l2 = bx * bx + by * by, t = l2 ? Math.max(0, Math.min(1, (px * bx + py * by) / l2)) : 0;
  return Math.hypot(px - t * bx, py - t * by);
}
const lineLen = pts => { let d = 0; for (let i = 1; i < pts.length; i++) d += dist(pts[i-1], pts[i]); return d; };

/* ---------- path quality grading from OSM tags ---------- */
const SIDES = ['cycleway','cycleway:both','cycleway:right','cycleway:left'];
// ctx carries what the tags alone cannot tell: tram rails in the street, inside a park, on a signed bike route, next to a main road
function grade(t, ctx = {}){
  const hw = t.highway || '', notes = [];
  if (t.route === 'ferry') return {g:'f', notes, what:'Ferry'};
  if (hw === 'steps') return {g:1, notes:['steps'], what:'Stairs'};
  const cy = SIDES.map(k => t[k]).filter(Boolean).join(' ');
  const surf = t.surface || '', smooth = t.smoothness || '';
  const speed = parseInt(t.maxspeed) || 0;
  const cls = k => parseInt(t['estimated_' + k + '_class']) || 0;   // BRouter's estimates of green, water and traffic noise around a way
  const tram = ctx.tram || /tram|yes/.test(t.embedded_rails || '') || t.railway === 'tram';
  const green = ctx.green || cls('forest') >= 2, water = cls('river') >= 3;
  const signed = ctx.route || ['icn','ncn','rcn','lcn'].some(n => t['route_bicycle_' + n] === 'yes' || t[n] === 'yes');
  const noisy = ctx.mainNear || cls('noise') >= 2;
  const bikeOk = /yes|designated|permissive/.test(t.bicycle || '');
  const paved = /^(asphalt|concrete|paved|paving_stones)/.test(surf) || /^(excellent|good)$/.test(smooth);
  const carfree = hw === 'cycleway' || (/^(pedestrian|path|footway|track|bridleway)$/.test(hw) && bikeOk);
  const street = t.cyclestreet === 'yes' || t.bicycle_road === 'yes';
  const track = /(^|\s)(opposite_)?track/.test(cy);
  const lane = /(^|\s)(opposite_)?lane/.test(cy);
  const busy = /^(primary|secondary|trunk)/.test(hw), mid = /^tertiary/.test(hw);
  let g, what;
  if (t.bicycle === 'dismount' || (t.bicycle === 'no' && hw !== 'cycleway')) { g = 1; what = 'No cycling here, you have to walk your bike'; notes.push('dismount'); }
  else if (hw === 'cycleway') {
    // tiles (paving stones) ride rougher than asphalt, which the city prefers for its main bike network
    const tiles = /^paving_stones/.test(surf) && !/^(excellent|good)$/.test(smooth);
    g = tiles && !green ? 3 : 4; what = tiles ? 'Separate bike path, paved with tiles' : 'Separate bike path';
  }
  else if (carfree) { g = paved || green ? 4 : 3; what = 'Car-free path, shared with pedestrians'; }
  else if (/^(path|track|bridleway)$/.test(hw) && t.bicycle !== 'no') { g = green ? 4 : 2; what = green ? 'Park path' : 'Path that is not a marked bike path'; }
  else if (street) { g = 4; what = 'Fietsstraat, cars are guests'; }
  else if (track) { g = 3; what = 'Bike track beside the road'; }
  else if (hw === 'living_street') { g = 3; what = 'Woonerf with walking-pace traffic'; }
  else if (lane) { g = !busy && !mid && speed <= 30 ? 3 : 2; what = 'Painted bike lane on the road'; notes.push('lane'); }
  else if (/^(residential|unclassified)$/.test(hw)) { g = speed > 30 ? 2 : 3; what = g === 3 ? 'Quiet street, 30 km/h' : 'Street shared with cars at ' + speed + ' km/h'; } // nearly every Amsterdam street is 30 km/h since December 2023
  else if (busy) { g = 1; what = 'Main road without a bike lane'; notes.push('busy'); }
  else if (mid) { g = speed > 30 ? 1 : 2; what = 'Through street without a bike lane'; if (g === 1) notes.push('busy'); }
  else if (hw === 'pedestrian' || hw === 'footway') { g = 2; what = 'Pedestrian area'; notes.push('walkers'); }
  else if (hw === 'service') { g = 2; what = 'Service road'; }
  else { g = 2; what = 'Street'; }
  if (/sett|cobblestone/.test(surf)) { g--; notes.push('cobbles'); }
  else if (/gravel|dirt|ground|grass|sand|unpaved|compacted|earth|mud/.test(surf)) { g--; notes.push('unpaved'); }
  else if (/^(bad|very_bad|horrible|very_horrible|impassable)$/.test(smooth)) { g--; notes.push('bumpy'); }
  if (tram && !carfree && !track) { g = lane ? Math.min(g, 2) : 1; notes.push('tram'); }
  // top routes: car-free and comfortable, away from traffic, and somewhere you would choose to ride
  // width, where the map has it: one-way paths from 2.5 m and two-way paths from 3.5 m are roomy, under 1.7 m and 2.4 m is tight
  const width = parseFloat(t.width || t['cycleway:width'] || '') || 0, oneway = t.oneway === 'yes';
  const pathLike = hw === 'cycleway' || carfree;
  const wide = pathLike && width >= (oneway ? 2.5 : 3.5), narrow = pathLike && width > 0 && width < (oneway ? 1.7 : 2.4);
  if (narrow && g >= 3) { g--; notes.push('narrow'); }
  // top routes: car-free and comfortable, and somewhere you would choose to ride. Parks and bike highways count along their whole length
  if (g === 4) {
    const why = green ? 'through a park' : ctx.highway ? 'on a bike highway' : noisy ? '' : water ? 'along the water' : signed ? 'on a signed bike route' : wide ? 'extra wide' : '';
    if (why) { g = 5; what += ', ' + why; }
  }
  return {g: Math.max(1, g), notes, what, speed, width, surf: surf.replace(/_/g, ' ')};
}
const parseTags = s => Object.fromEntries(String(s).split(/\s+/).filter(x => x.includes('=')).map(x => { const i = x.indexOf('='); return [x.slice(0,i), x.slice(i+1)]; }));
const WARN = {tram:'on streets with tram tracks', cobbles:'on cobblestones', unpaved:'unpaved', bumpy:'on a bumpy surface', busy:'on busy roads without a bike lane', walkers:'shared with pedestrians', lane:'on painted bike lanes', narrow:'on narrow bike paths', dismount:'where you have to walk', steps:'of stairs'};
const NOTE = {tram:'tram tracks in the street', cobbles:'cobblestones', unpaved:'unpaved', bumpy:'bumpy surface', busy:'busy traffic', walkers:'pedestrians', narrow:'narrow path', dismount:'walk your bike', steps:'stairs'};

/* ---------- Overpass (OpenStreetMap data) with a second server as backup ---------- */
const OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter'];
async function overpass(query, signal){
  let last;
  for (const url of OVERPASS) {
    try {
      const r = await fetch(url, {method:'POST', body:'data=' + encodeURIComponent(query), headers:{'Content-Type':'application/x-www-form-urlencoded'}, signal});
      if (!r.ok) throw new Error('busy');
      return await r.json();
    } catch(e) { if (e.name === 'AbortError') throw e; last = e; }
  }
  throw last;
}

/* ---------- "is this point near one of these lines?" on a grid, used for tram rails and main roads ---------- */
const CELL = 0.0005;
function makeGrid(){
  const cells = new Map();
  return {
    add(a, b){
      const s = [a, b];
      const y0 = Math.floor(Math.min(a[0], b[0]) / CELL) - 1, y1 = Math.floor(Math.max(a[0], b[0]) / CELL) + 1;
      const x0 = Math.floor(Math.min(a[1], b[1]) / CELL) - 1, x1 = Math.floor(Math.max(a[1], b[1]) / CELL) + 1;
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { const k = y + ':' + x; (cells.get(k) || cells.set(k, []).get(k)).push(s); }
    },
    near(p, max){ return (cells.get(Math.floor(p[0] / CELL) + ':' + Math.floor(p[1] / CELL)) || []).some(s => segDist(p, s[0], s[1]) < max); },
    // share of the line that runs within max metres of the grid's lines
    share(pts, max){
      let n = 0, hit = 0;
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i-1], b = pts[i], steps = Math.max(1, Math.round(dist(a, b) / 12));
        for (let k = 0; k < steps; k++) { const f = (k + .5) / steps; n++; if (this.near([a[0] + (b[0]-a[0]) * f, a[1] + (b[1]-a[1]) * f], max)) hit++; }
      }
      return n ? hit / n : 0;
    }
  };
}

/* ---------- tram tracks: loaded once, used to flag streets where you ride between the rails ---------- */
const tram = {ready:false, wait:null, grid:makeGrid()};
function loadTram(){
  if (tram.wait) return tram.wait;
  tram.wait = overpass('[out:json][timeout:40];way["railway"="tram"](52.27,4.72,52.44,5.05);out geom;').then(j => {
    for (const w of j.elements || []) {
      const g = w.geometry || []; if ((w.tags || {}).service === 'yard') continue;
      for (let i = 1; i < g.length; i++) tram.grid.add([g[i-1].lat, g[i-1].lon], [g[i].lat, g[i].lon]);
    }
    tram.ready = true;
  }).catch(() => { tram.wait = null; });
  return tram.wait;
}
// true when most of the line runs along the rails (crossing a tram line does not count)
const alongTram = pts => tram.ready && pts.length > 1 && lineLen(pts) >= 30 && tram.grid.share(pts, 4) >= 0.6;

/* ---------- city context, loaded once: park outlines, main roads and bike highways. BRouter's route data lacks these ---------- */
const CITY_BB = '52.27,4.72,52.44,5.05';
const city = {ready:false, wait:null, parks:[], main:makeGrid(), chw:makeGrid()};
function loadCity(){
  if (city.wait) return city.wait;
  city.wait = overpass(`[out:json][timeout:60];way["highway"~"^(primary|secondary|trunk)(_link)?$"](${CITY_BB});out tags geom;(way["leisure"~"^(park|nature_reserve)$"](${CITY_BB});relation["leisure"~"^(park|nature_reserve)$"](${CITY_BB});way["landuse"~"^(forest|recreation_ground|village_green)$"](${CITY_BB});relation["landuse"~"^(forest|recreation_ground)$"](${CITY_BB}););out geom;relation["route"="bicycle"]["cycle_highway"="yes"](${CITY_BB});way(r)(${CITY_BB});out ids geom;`).then(j => {
    for (const e of j.elements || []) {
      const t = e.tags;
      if (t && !t.highway) { city.parks.push(...ringsOf(e)); continue; }
      const g = e.geometry || [], grid = t ? city.main : city.chw;   // rows without tags are the bike highways
      for (let i = 1; i < g.length; i++) grid.add([g[i-1].lat, g[i-1].lon], [g[i].lat, g[i].lon]);
    }
    city.ready = true;
  }).catch(() => { setTimeout(() => { city.wait = null; }, 60000); });
  return city.wait;
}
// what the city context says about a stretch of route
const cityCtx = pts => !city.ready || pts.length < 2 ? {} : {green: inPark(pts, city.parks), mainNear: city.main.share(pts, 18) >= 0.5, highway: city.chw.share(pts, 6) >= 0.6};

/* ---------- parks: outlines from OpenStreetMap, to know which paths run through green ---------- */
function ringsOf(e){
  const rings = [], open = [];
  const lines = e.type === 'way' ? [e.geometry || []] : (e.members || []).filter(m => m.type === 'way' && m.role !== 'inner' && m.geometry).map(m => m.geometry);
  for (const g of lines) { const pts = g.map(p => [p.lat, p.lon]); if (pts.length < 2) continue; const a = pts[0], b = pts[pts.length-1]; (a[0] === b[0] && a[1] === b[1] ? rings : open).push(pts); }
  // stitch the open pieces of a multipolygon into closed rings
  while (open.length) {
    let cur = open.pop(), grew = true;
    while (grew) {
      grew = false;
      for (let i = 0; i < open.length; i++) {
        const o = open[i], end = cur[cur.length-1], same = (p, q) => p[0] === q[0] && p[1] === q[1];
        if (same(end, o[0])) cur = cur.concat(o.slice(1)); else if (same(end, o[o.length-1])) cur = cur.concat(o.slice(0, -1).reverse()); else continue;
        open.splice(i, 1); grew = true; break;
      }
    }
    if (cur.length > 3) rings.push(cur);
  }
  return rings.map(pts => { let s = 90, n = -90, w = 180, x = -180; for (const p of pts) { s = Math.min(s, p[0]); n = Math.max(n, p[0]); w = Math.min(w, p[1]); x = Math.max(x, p[1]); } return {pts, s, n, w, x}; });
}
function inRing(p, r){
  if (p[0] < r.s || p[0] > r.n || p[1] < r.w || p[1] > r.x) return false;
  let inside = false;
  for (let i = 0, j = r.pts.length - 1; i < r.pts.length; j = i++) { const a = r.pts[i], b = r.pts[j]; if ((a[0] > p[0]) !== (b[0] > p[0]) && p[1] < (b[1] - a[1]) * (p[0] - a[0]) / (b[0] - a[0]) + a[1]) inside = !inside; }
  return inside;
}
// most of the way lies inside a park
function inPark(pts, parks){
  if (!parks.length) return false;
  const probe = [pts[0], pts[Math.floor(pts.length / 2)], pts[pts.length - 1]];
  if (pts.length === 2) probe[1] = [(pts[0][0] + pts[1][0]) / 2, (pts[0][1] + pts[1][1]) / 2];
  return probe.filter(p => parks.some(r => inRing(p, r))).length >= 2;
}

/* ---------- map ---------- */
const map = L.map('map', {zoomControl:false, preferCanvas:true}).setView(AMS, 13);
L.control.zoom({position:'bottomright'}).addTo(map);
const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom:19, attribution:'&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'});
let base = osm;
const setBase = l => { map.removeLayer(base); base = l; base.addTo(map); base.bringToBack(); };
// if a map background fails to load, fall back to the next provider
const chain = [osm];
chain.forEach(l => { l._bad = 0; l._ok = 0; l.on('tileload', () => l._ok++); l.on('tileerror', () => { if (l !== base || l._ok || ++l._bad < 4) return; const next = chain.find(x => x !== l && !x._bad); if (next) setBase(next); }); });
base.addTo(map);

/* ---------- pixel art landmarks ---------- */
// Famous buildings drawn as pixel art, standing on their spot. They sit under the route and the street colours,
// never catch a tap, and fade back while a route is shown. They shrink as you zoom out, and where two would
// overlap only the better known one (earlier in the list) is shown.
const LANDMARKS = [
  // [file, name, lat, lng, width, height]   most famous first
  ['centraal', 'Centraal Station', 52.3791, 4.9003, 62, 52],
  ['rijksmuseum', 'Rijksmuseum', 52.36, 4.8852, 62, 47],
  ['paleis', 'Royal Palace', 52.3731, 4.8912, 62, 56],
  ['westerkerk', 'Westerkerk', 52.3746, 4.8838, 18, 56],
  ['de-gooyer', 'De Gooyer windmill', 52.3668, 4.9265, 38, 57],
  ['magere-brug', 'Magere Brug', 52.3634, 4.9023, 62, 38],
  ['munttoren', 'Munttoren', 52.3672, 4.8934, 14, 52],
  ['adam-toren', "A'DAM Toren", 52.3841, 4.9022, 32, 57],
  ['anne-frank', 'Anne Frank House', 52.3752, 4.884, 25, 54],
  ['van-gogh', 'Van Gogh Museum', 52.3584, 4.8811, 59, 34],
  ['concertgebouw', 'Concertgebouw', 52.3563, 4.8791, 87, 52],
  ['grachtenpanden', 'Canal houses', 52.3665, 4.8838, 62, 48],
  ['waag', 'De Waag', 52.3727, 4.9003, 63, 72],
  ['scheepvaartmuseum', 'Scheepvaartmuseum', 52.3717, 4.915, 65, 46],
  ['stedelijk', 'Stedelijk Museum', 52.358, 4.8798, 63, 46],
  ['eye', 'EYE Film Museum', 52.3846, 4.9006, 62, 23],
  ['oude-kerk', 'Oude Kerk', 52.3742, 4.898, 59, 98],
  ['zuiderkerk', 'Zuiderkerk', 52.3709, 4.9015, 35, 87],
  ['montelbaanstoren', 'Montelbaanstoren', 52.3713, 4.9061, 33, 80],
  ['schreierstoren', 'Schreierstoren', 52.3764, 4.901, 30, 56],
  ['olympisch-stadion', 'Olympic Stadium', 52.3434, 4.8545, 62, 43],
  ['artis', 'Artis zoo', 52.366, 4.9166, 69, 31],
  ['vondelpark', 'Vondelpark', 52.3585, 4.869, 61, 41],
  ['heineken', 'Heineken Experience', 52.3578, 4.8918, 59, 39],
  ['beurs', 'Beurs van Berlage', 52.3753, 4.8961, 69, 59],
  ['tuschinski', 'Tuschinski', 52.3664, 4.8946, 47, 61],
  ['ndsm', 'NDSM wharf', 52.4012, 4.892, 60, 61],
];
map.createPane('pix').style.zIndex = 390;   // below the route and street colours (400)
const pixLayer = L.layerGroup().addTo(map);
const pix = {on: store.get('pixon') !== false, marks: []};
for (const [f, name, lat, lng, w, h] of LANDMARKS) {
  const m = L.marker([lat, lng], {pane:'pix', interactive:false, keyboard:false,
    icon: L.divIcon({className:'lm', html:`<img src="pix/${f}.png" width="${w}" height="${h}" alt="${name}" title="${name}">`, iconSize:[0,0], iconAnchor:[0,0]})});
  m._w = w; m._h = h; pix.marks.push(m);
}
// size of one art pixel on screen: under half at city level, full size at street level, double when zoomed right in
const PIX_SCALE = {13: 0.4, 14: 0.5, 15: 0.75, 16: 1};
function drawPix(){
  const z = Math.round(map.getZoom()), sc = z >= 17 ? 2 : PIX_SCALE[z] || 0;
  document.documentElement.style.setProperty('--pxs', sc);
  document.documentElement.classList.toggle('pixsoft', sc * devicePixelRatio < 1);
  const placed = [], gap = 3;
  for (const m of pix.marks) {
    let show = pix.on && sc > 0;
    if (show) {
      const p = map.project(m.getLatLng(), z), w = m._w * sc / 2 + gap, h = m._h * sc + gap;
      const box = [p.x - w, p.y - h, p.x + w, p.y + gap];
      show = !placed.some(o => box[0] < o[2] && box[2] > o[0] && box[1] < o[3] && box[3] > o[1]);
      if (show) placed.push(box);
    }
    if (show) pixLayer.addLayer(m); else pixLayer.removeLayer(m);
  }
}
map.on('zoomend', drawPix); drawPix();
$('lyP').setAttribute('aria-pressed', pix.on);
$('lyP').onclick = () => { pix.on = !pix.on; store.set('pixon', pix.on); $('lyP').setAttribute('aria-pressed', pix.on); drawPix(); };

/* ---------- route colour ---------- */
function setRC(c){
  if (c) store.set('rc', c);
  const cur = store.get('rc') || 'q';
  document.querySelectorAll('#rc button').forEach(b => b.setAttribute('aria-pressed', b.dataset.c === cur));
  if (c) draw();
}
document.querySelectorAll('#rc button').forEach(b => b.onclick = () => setRC(b.dataset.c));

/* ---------- quality overlay ---------- */
const qLayer = L.layerGroup().addTo(map);
const q = {on: store.get('qon') !== false, loaded:null, level:0, ctrl:null, ways:null};
const MINZ = 14, FULLZ = 15;
function qMsg(t){ $('qmsg').textContent = t; }
function drawQuality(){
  if (!q.ways) return;
  qLayer.clearLayers();
  const byG = {1:[], 2:[], 3:[], 4:[], 5:[], f:[]};
  for (const w of q.ways) byG[grade(w.t, {tram: w.road && alongTram(w.pts), green: w.green, route: w.route, highway: w.highway || (city.ready && city.chw.share(w.pts, 6) >= 0.6), mainNear: w.mainNear}).g].push(w.pts);
  const thin = q.level < 2, dim = q.dim;
  // with a route on the map the street colours step back: thin and faint, so the route stands out
  // draw worst first so the best paths sit on top where they meet
  for (const g of [1, 2, 3, 4, 5, 'f']) if (byG[g].length) L.polyline(byG[g], {color:GC[g], weight: dim ? (g === 5 ? 3 : 2) : g === 5 ? (thin ? 4.5 : 6) : thin ? 2.5 : (g === 4 || g === 'f' ? 4 : 3.5), opacity: dim ? .35 : g === 5 ? 1 : .85, dashArray: g === 'f' ? '2 7' : null, interactive:false}).addTo(qLayer);
  // traffic lights as small dark dots
  if (!dim) for (const p of q.lights || []) L.circleMarker(p, {radius:3, color:'#fff', weight:1, fillColor:'#111', fillOpacity:1, interactive:false}).addTo(qLayer);
  if (dim) qMsg('Street colours are faded while a route is shown.');
  if (state.routes.length) draw();   // keep the route on top of the street colours
}
async function loadQuality(){
  if (!q.on) return;
  const z = map.getZoom();
  if (z < MINZ) { qMsg('Zoom in to see path quality.'); return; }
  const level = z >= FULLZ ? 2 : 1, v = map.getBounds();
  const done = () => qMsg(level === 2 || q.level === 2 ? 'Thick dark green lines are the top routes. Black dots are traffic lights.' : 'Bike paths and main roads. Zoom in for every street.');
  if (q.loaded && q.loaded.contains(v) && q.level >= level) return done();
  const b = v.pad(level === 2 ? 0.4 : 0.15);
  if (q.ctrl) q.ctrl.abort();
  const ctrl = q.ctrl = new AbortController();
  qMsg('Loading path quality…');
  const bb = `${b.getSouth().toFixed(5)},${b.getWest().toFixed(5)},${b.getNorth().toFixed(5)},${b.getEast().toFixed(5)}`;
  const kinds = level === 2 ? 'cycleway|path|track|living_street|residential|unclassified|tertiary|tertiary_link|secondary|secondary_link|primary|primary_link|pedestrian|service' : 'cycleway|pedestrian|tertiary|secondary|primary';
  const query = `[out:json][timeout:30];(way["highway"~"^(${kinds})$"](${bb});${level === 2 ? `way["highway"="footway"]["bicycle"~"yes|designated"](${bb});` : ''}way["route"="ferry"](${bb}););out tags geom;(way["leisure"~"^(park|nature_reserve)$"](${bb});relation["leisure"~"^(park|nature_reserve)$"](${bb});way["landuse"~"^(forest|recreation_ground|village_green)$"](${bb});relation["landuse"~"^(forest|recreation_ground)$"](${bb}););out geom;relation["route"="bicycle"](${bb});way(r)(${bb});out ids;relation["route"="bicycle"]["cycle_highway"="yes"](${bb});way(r)(${bb});out ids bb;${level === 2 ? `node["highway"="traffic_signals"](${bb});out;` : ''}`;
  try {
    const j = await overpass(query, ctrl.signal);
    if (ctrl !== q.ctrl) return;
    q.ways = [];
    const parks = [], onRoute = new Set(), onHighway = new Set(), main = makeGrid();
    q.lights = [];
    for (const w of j.elements || []) {
      const t = w.tags;
      if (w.type === 'node') { if (t && t.highway === 'traffic_signals') q.lights.push([w.lat, w.lon]); continue; }
      if (!t) { if (w.type === 'way') (w.bounds ? onHighway : onRoute).add(w.id); continue; } // id-only rows: ways on a signed bike route, with bounds: on a bike highway
      if (!t.highway && t.route !== 'ferry') { parks.push(...ringsOf(w)); continue; } // park outlines
      if (w.type !== 'way' || !w.geometry) continue;
      const pts = w.geometry.map(p => [p.lat, p.lon]);
      if (/^(primary|secondary|trunk)/.test(t.highway || '')) for (let i = 1; i < pts.length; i++) main.add(pts[i-1], pts[i]);
      if (t.bicycle === 'no' || t.bicycle === 'use_sidepath' || t.access === 'private') continue;
      if (SIDES.some(k => t[k] === 'separate')) continue;
      if (t.highway === 'service' && (/parking_aisle|driveway|drive-through/.test(t.service || '') || (!t.name && !t.bicycle))) continue;
      q.ways.push({id: w.id, t, pts, road: !/^(cycleway|path|track|footway|pedestrian)$/.test(t.highway || '')});
    }
    for (const w of q.ways) { w.route = onRoute.has(w.id); w.highway = onHighway.has(w.id); if (!w.road) { w.green = inPark(w.pts, parks); w.mainNear = main.share(w.pts, 18) >= 0.5; } }
    q.loaded = b; q.level = level;
    drawQuality(); done();
    if (!tram.ready) loadTram().then(() => { if (tram.ready) drawQuality(); }).then(loadCity).then(() => { if (city.ready) drawQuality(); });
  } catch(e) {
    if (e.name === 'AbortError') return;
    qMsg('Path quality could not load, the data server is busy. Move the map to try again.');
  }
}
let qTimer;
map.on('moveend', () => { clearTimeout(qTimer); qTimer = setTimeout(loadQuality, 400); });
function setQ(on){ q.on = on; store.set('qon', on); $('lyQ').setAttribute('aria-pressed', on); $('qstat').style.display = on ? '' : 'none'; if (on) loadQuality(); else { qLayer.clearLayers(); q.loaded = null; q.ways = null; q.level = 0; } }
$('lyQ').onclick = () => setQ(!q.on);

/* ---------- points ---------- */
const state = {from:null, to:null, w: store.get('w') ?? 2, pick:null, routes:[], req:0};
const pins = {};
const icon = cls => L.divIcon({className:'', html:`<div class="pin ${cls}"></div>`, iconSize:[22,22], iconAnchor:[11,11]});
const routeLayer = L.layerGroup().addTo(map);
const savePts = () => store.set('pts', {from: state.from, to: state.to});

function setPoint(which, lat, lng, label){
  state[which] = {lat, lng, label: label || `${lat.toFixed(5)}, ${lng.toFixed(5)}`};
  $(which).value = state[which].label;
  if (pins[which]) pins[which].setLatLng([lat, lng]);
  else {
    pins[which] = L.marker([lat, lng], {icon: icon(which === 'to' ? 'b' : ''), draggable:true, keyboard:false, zIndexOffset:1000}).addTo(map);
    pins[which].on('dragend', e => { const p = e.target.getLatLng(); setPoint(which, p.lat, p.lng); reverse(which, p); route(); });
  }
  savePts(); setHash();
}
// A tap on the map only asks what you want, so you can look around freely without starting a route.
const tapPop = L.popup({closeButton:false, className:'tap', offset:[0,-4], autoPan:false});
let tapWasOpen = false;
map.on('preclick', () => { tapWasOpen = !!(map._popup && map.hasLayer(map._popup)); });   // Leaflet closes an open popup before 'click' fires
map.on('click', e => {
  if (ride.on) return;
  if (tapWasOpen) return;   // a tap while a question or popup was open just closes it
  const both = [['from', 'Start here'], ['to', 'Go here']];
  if (state.from && !state.to) both.reverse();         // with a start set, "Go here" is the likely one
  const el = document.createElement('div');
  el.className = 'tapbtns';
  both.forEach(([which, label], i) => {
    const b = document.createElement('button'); b.textContent = label; b.className = i ? '' : 'main';
    b.onclick = ev => { ev.stopPropagation(); map.closePopup(tapPop); setPoint(which, e.latlng.lat, e.latlng.lng); reverse(which, e.latlng); route(); };
    el.appendChild(b);
  });
  tapPop.setLatLng(e.latlng).setContent(el).openOn(map);
});

async function reverse(which, ll){
  try {
    const r = await fetch(`https://photon.komoot.io/reverse?lat=${ll.lat}&lon=${ll.lng}&limit=1`);
    const f = ((await r.json()).features || [])[0];
    if (f && state[which] && state[which].lat === ll.lat) { state[which].label = placeName(f.properties); $(which).value = state[which].label; savePts(); }
  } catch(e) {}
}
const hn = p => p.street ? `${p.street}${p.housenumber ? ' ' + p.housenumber : ''}` : '';
const placeName = p => p.name || hn(p) || p.city || 'Dropped pin';
const placeSub = p => [p.name ? hn(p) : '', p.district || p.locality, p.city].filter((v,i,a) => v && a.indexOf(v) === i).join(', ');

/* ---------- search, with recent places when the field is empty ---------- */
let recents = store.get('recents') || [];
function remember(it){
  recents = [it, ...recents.filter(r => r.name !== it.name)].slice(0, 6);
  store.set('recents', recents);
}
function hookSearch(which){
  const inp = $(which), ul = $(which + 'S');
  let timer, items = [], sel = -1, ctrl;
  const close = () => { ul.style.display = 'none'; sel = -1; };
  const show = (list, empty) => {
    items = list;
    ul.innerHTML = list.length ? list.map((f,i) => `<li data-i="${i}">${esc(f.name)}<small>${esc(f.sub)}</small></li>`).join('') : (empty ? `<li>${esc(empty)}</li>` : '');
    ul.style.display = list.length || empty ? 'block' : 'none';
  };
  const pick = i => { const f = items[i]; if (!f) return; setPoint(which, f.lat, f.lng, f.name); remember(f); close(); inp.blur(); if (!state.from || !state.to) map.setView([f.lat, f.lng], 15); route(); };
  inp.addEventListener('input', () => {
    clearTimeout(timer);
    const qs = inp.value.trim();
    if (!qs) return show(recents);
    if (qs.length < 3) return close();
    timer = setTimeout(async () => {
      try {
        if (ctrl) ctrl.abort(); ctrl = new AbortController();
        const r = await fetch(`https://photon.komoot.io/api/?q=${encodeURIComponent(qs)}&lat=${AMS[0]}&lon=${AMS[1]}&bbox=${BBOX}&limit=6`, {signal: ctrl.signal});
        const fs = (await r.json()).features || [];
        show(fs.map(f => ({lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0], name: placeName(f.properties), sub: placeSub(f.properties)})), 'No places found in Amsterdam');
      } catch(e) { if (e.name !== 'AbortError') show([], 'Search is not reachable right now'); }
    }, 300);
  });
  ul.addEventListener('mousedown', e => { const li = e.target.closest('li[data-i]'); if (li) { e.preventDefault(); pick(+li.dataset.i); } });
  inp.addEventListener('keydown', e => {
    const lis = ul.querySelectorAll('li[data-i]');
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && lis.length) { e.preventDefault(); sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + lis.length) % lis.length; lis.forEach((l,i) => l.classList.toggle('on', i === sel)); }
    else if (e.key === 'Enter') { e.preventDefault(); pick(sel < 0 ? 0 : sel); }
    else if (e.key === 'Escape') close();
  });
  inp.addEventListener('focus', () => { inp.select(); show(recents); });
  inp.addEventListener('blur', () => setTimeout(close, 150));
}
hookSearch('from'); hookSearch('to');

/* ---------- saved places ---------- */
let places = store.get('places') || {};
function renderChips(){
  $('chips').innerHTML = ['Home','Work'].map(n => { const p = places[n]; return `<span class="chip ${p ? '' : 'unset'}"><button data-n="${n}" title="${p ? 'Go to ' + esc(p.label) : 'Save your destination as ' + n}">${p ? n : 'Set ' + n.toLowerCase()}</button>${p ? `<button class="x" data-x="${n}" aria-label="Forget ${n}">×</button>` : ''}</span>`; }).join('');
}
$('chips').onclick = e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.x) { delete places[b.dataset.x]; store.set('places', places); return renderChips(); }
  const n = b.dataset.n, p = places[n];
  if (p) { setPoint('to', p.lat, p.lng, n); return route(); }
  const cur = state.to || state.from;
  if (!cur) return showMsg(`Search for your ${n.toLowerCase()} address first, then tap "Set ${n.toLowerCase()}" to save it.`);
  places[n] = {lat: cur.lat, lng: cur.lng, label: cur.label}; store.set('places', places); renderChips();
};
renderChips();

$('swap').onclick = () => {
  const f = state.from, t = state.to;
  for (const w of ['from','to']) { if (pins[w]) { map.removeLayer(pins[w]); delete pins[w]; } state[w] = null; $(w).value = ''; }
  if (t) setPoint('from', t.lat, t.lng, t.label);
  if (f) setPoint('to', f.lat, f.lng, f.label);
  setHash(); route();
};

/* ---------- my location ---------- */
const me = {pin:null, pos:null, acc:0, watch:null};
function onPos(p, fake){
  if (sim.on && !fake) return;   // a test ride ignores the real position
  me.pos = [p.coords.latitude, p.coords.longitude]; me.acc = p.coords.accuracy || 0;
  me.speed = p.coords.speed || 0; me.heading = typeof p.coords.heading === 'number' && !isNaN(p.coords.heading) ? p.coords.heading : null;
  if (me.pin) me.pin.setLatLng(me.pos); else me.pin = L.marker(me.pos, {icon: L.divIcon({className:'', html:'<div class="me"><i></i><img class="bk" src="pix/bike.png" alt=""><img class="rd" src="pix/rider.png" alt=""></div>', iconSize:[30,30], iconAnchor:[15,15]}), interactive:false, zIndexOffset:2000}).addTo(map);
  if (ride.on) rideTick();
}
function watchMe(){
  if (me.watch !== null || !navigator.geolocation) return;
  me.watch = navigator.geolocation.watchPosition(onPos, () => {}, {enableHighAccuracy:true, maximumAge:2000});
}
function locate(then){
  if (!navigator.geolocation) return showMsg('Your browser does not share location here.');
  $('locate').textContent = '…';
  navigator.geolocation.getCurrentPosition(p => { $('locate').textContent = '◎'; onPos(p); watchMe(); then(); },
    () => { $('locate').textContent = '◎'; showMsg('Could not get your location. Allow location access, or type a start.'); }, {enableHighAccuracy:true, timeout:10000});
}
$('locate').onclick = () => locate(() => { setPoint('from', me.pos[0], me.pos[1], 'My location'); if (!state.to) map.setView(me.pos, 15); route(); });

const setBike = kind => {
  SPEED = SPEEDS[kind] || SPEEDS.bike; store.set('bike', kind);
  document.querySelectorAll('#bike button').forEach(b => b.setAttribute('aria-pressed', b.dataset.k === kind));
  if (state.routes.length) { state.routes.forEach(summarize); state.routes.sort((x,y) => x.time - y.time); draw(); render(); if (ride.on) rideTick(); }
};
document.querySelectorAll('#bike button').forEach(b => b.onclick = () => setBike(b.dataset.k));
$('w').value = state.w;
$('w').oninput = () => { state.w = +$('w').value; store.set('w', state.w); state.pick = null; draw(); render(); };
const showMsg = (t, err) => { $('out').innerHTML = `<p class="${err ? 'err' : 'hint'}">${esc(t)}</p>`; };

/* ---------- routing: several BRouter profiles, graded part by part ---------- */
// Our own routing profile (fiets.brf) is uploaded to BRouter once per visit: it values park paths, water, quiet and signed
// bike routes, and avoids tram rails, cobbles and main roads without a bike track. Two strengths: comfort and scenic.
const BRF_V = 3;
const custom = {ids:null, wait:null};
function loadProfiles(){
  if (custom.wait) return custom.wait;
  const c = store.get('brf');
  if (c && c.v === BRF_V && Date.now() - c.at < 2 * 3600e3) { custom.ids = c.ids; return custom.wait = Promise.resolve(); }
  custom.wait = fetch('fiets.brf').then(r => { if (!r.ok) throw new Error('brf'); return r.text(); })
    .then(txt => Promise.all([0.3, 1].map(p => fetch('https://brouter.de/brouter/profile', {method:'POST', body: txt.replace('assign pleasant = 1.0', 'assign pleasant = ' + p.toFixed(1))})
      .then(r => r.json()).then(j => { if (!j.profileid || j.error) throw new Error(j.error || 'upload'); return j.profileid; }))))
    .then(ids => { custom.ids = ids; store.set('brf', {v:BRF_V, at:Date.now(), ids}); })
    .catch(() => { custom.ids = null; setTimeout(() => { custom.wait = null; }, 60000); });
  return custom.wait;
}
function dropProfiles(){ custom.ids = null; custom.wait = null; store.set('brf', null); }
const KIND = {fastbike:'Fastest', trekking:'Balanced', safety:'Quiet streets', comfort:'Comfort', scenic:'Scenic'};
async function fetchRoute(profile, alt, kind = profile){
  const ll = `${state.from.lng.toFixed(6)},${state.from.lat.toFixed(6)}|${state.to.lng.toFixed(6)},${state.to.lat.toFixed(6)}`;
  const r = await fetch(`https://brouter.de/brouter?lonlats=${ll}&profile=${profile}&alternativeidx=${alt}&format=geojson`);
  if (!r.ok) throw new Error((await r.text()).slice(0, 140) || `HTTP ${r.status}`);
  const f = (await r.json()).features[0], p = f.properties;
  const msgs = p.messages || [], head = msgs[0] || [];
  const iD = head.indexOf('Distance'), iT = head.indexOf('WayTags'), iN = head.indexOf('NodeTags'), iLo = head.indexOf('Longitude'), iLa = head.indexOf('Latitude');
  const coords = f.geometry.coordinates.map(c => [c[1], c[0]]);
  const parts = [], lights = [];
  let ci = 0;
  for (const m of msgs.slice(1)) {
    // each message row ends at its point: find it on the line, searching forward
    const lat = +m[iLa] / 1e6, lng = +m[iLo] / 1e6;
    let best = ci, bd = Infinity;
    for (let i = ci; i < coords.length; i++) { const dd = (coords[i][0]-lat)**2 + (coords[i][1]-lng)**2; if (dd < bd) { bd = dd; best = i; } if (dd < 1e-12) break; }
    parts.push({t: parseTags(m[iT] || ''), d: +m[iD] || 0, pts: coords.slice(ci, best + 1), i0: ci, i1: best});
    // traffic lights sit on the node that ends a row; lights within 40 m of each other are one junction
    if (iN >= 0 && /traffic_signals/.test(m[iN] || '') && !lights.some(l => dist(l, coords[best]) < 40)) lights.push(coords[best]);
    ci = best;
  }
  if (ci < coords.length - 1) { const pts = coords.slice(ci); parts.push({t:{}, d: lineLen(pts), pts, i0: ci, i1: coords.length - 1}); }
  const cum = [0]; for (let i = 1; i < coords.length; i++) cum.push(cum[i-1] + dist(coords[i-1], coords[i]));
  return summarize({id:`${kind}${alt}`, kind, lights, dist: +p['track-length'] || cum[cum.length-1], coords, cum, parts});
}
// (re)grade a route from its parts; called again once the tram tracks are known
function summarize(r){
  const share = {1:0, 2:0, 3:0, 4:0, 5:0, f:0}, warn = {}, segs = [];
  for (const pt of r.parts) {
    const cx = cityCtx(pt.pts);
    const gr = pt.gr = grade(pt.osm ? {...pt.t, ...pt.osm} : pt.t, {...cx, tram: alongTram(pt.pts), highway: pt.chw || cx.highway});
    share[gr.g] += pt.d;
    for (const n of gr.notes) warn[n] = (warn[n] || 0) + pt.d;
    const last = segs[segs.length - 1];
    if (last && last.g === gr.g) last.pts.push(...pt.pts.slice(1)); else segs.push({g: gr.g, pts: pt.pts.slice()});
  }
  const ferries = segs.filter(s => s.g === 'f').length;
  const graded = share[1] + share[2] + share[3] + share[4] + share[5];
  r.time = (r.dist - share.f) / SPEED + share.f / 3 + ferries * FERRY_WAIT + r.lights.length * LIGHT_WAIT;
  r.good = graded > 0 ? (share[5] + share[4] + share[3]) / graded : 0;
  r.top = graded > 0 ? share[5] / graded : 0;
  r.score = graded > 0 ? (share[5]*5 + share[4]*4 + share[3]*3 + share[2]*2 + share[1]) / graded : 0; // 1..5
  return Object.assign(r, {share, warn, segs, ferries});
}

function choose(){
  const R = state.routes; if (!R.length) return null;
  if (state.pick && R.some(r => r.id === state.pick)) return R.find(r => r.id === state.pick);
  const w = state.w / 4, tMin = Math.min(...R.map(r => r.time));
  // cost: extra time vs. path badness; w=0 → shortest, w=1 → best paths
  const cost = r => (1 - w) * (r.time / tMin) + w * (5.2 - r.score) * 1.2;
  return R.reduce((a, b) => cost(b) < cost(a) ? b : a);
}

async function route(opt = {}){
  state.pick = null;
  if (!state.from || !state.to) { state.routes = []; routeLayer.clearLayers(); parkLayer.clearLayers(); if (q.dim) { q.dim = false; drawQuality(); } renderWx(); return; }
  const id = ++state.req;
  if (!opt.quiet) { state.routes = []; showMsg('Finding bike routes…'); }
  const found = [];
  let fitted = !!opt.quiet; const errs = [];
  const regrade = () => { if (id === state.req && state.routes.length) { state.routes.forEach(summarize); state.routes.sort((x,y) => x.time - y.time); draw(); render(); } };
  loadTram().then(regrade).then(loadCity).then(regrade);
  const add = (p, a, kind) => fetchRoute(p, a, kind).then(r => {
    if (id !== state.req) return;
    if (found.some(x => Math.abs(x.dist - r.dist) < Math.max(25, r.dist * 0.01) && Math.abs(x.score - r.score) < 0.05)) return;
    found.push(r); found.sort((x,y) => x.time - y.time);
    state.routes = found;
    draw(); render();
    if (!fitted) { fitted = true; fit(r); }
  }).catch(e => { errs.push(e); if (/^custom_/.test(p)) { dropProfiles(); if (!a) return add('safety', 0); } });
  // the standard routes start right away; ours follow as soon as the profile is uploaded (or the old quiet profile if that fails)
  const generic = [add('fastbike', 0), add('trekking', 0)];
  await Promise.race([loadProfiles(), new Promise(res => setTimeout(res, 6000))]);
  const own = custom.ids ? [add(custom.ids[0], 0, 'comfort'), add(custom.ids[1], 0, 'scenic'), add(custom.ids[1], 1, 'scenic')] : [add('safety', 0), add('trekking', 1), add('safety', 1)];
  await Promise.all([...generic, ...own]);
  if (id === state.req && !found.length && !opt.quiet) {
    routeLayer.clearLayers();
    const e = errs[0] || new Error('');
    showMsg(/fetch|network|load/i.test(e.message) ? 'The route service is not reachable right now. Check your connection and try again.' : `No bike route found. ${e.message}`, true);
  }
}
function fit(r){
  const wide = innerWidth > 700;
  map.fitBounds(L.latLngBounds(r.coords), {paddingTopLeft: wide ? [430, 40] : [30, 70], paddingBottomRight: wide ? [40, 40] : [30, Math.min($('panel').offsetHeight, innerHeight * .62) + 20]});
}

function draw(){
  const sel = choose();
  document.body.classList.toggle('hasroute', !!sel);
  if (!!sel !== !!q.dim) { q.dim = !!sel; if (q.ways) return drawQuality(); }   // drawQuality calls back into draw
  routeLayer.clearLayers();
  if (!ride.on) state.routes.forEach(r => {
    if (r === sel) return;
    L.polyline(r.coords, {color:'#fff', weight:8, opacity:.9, interactive:false}).addTo(routeLayer);
    L.polyline(r.coords, {color:'#6b7280', weight:5, opacity:.9, dashArray:'1 9'}).on('click', e => { L.DomEvent.stop(e); state.pick = r.id; draw(); render(); }).addTo(routeLayer);
  });
  if (!sel) return;
  L.polyline(sel.coords, {color:'#111', weight:16, opacity:1, interactive:false}).addTo(routeLayer);
  L.polyline(sel.coords, {color:'#fff', weight:12, opacity:1, interactive:false}).addTo(routeLayer);
  const rc = store.get('rc') || 'q';
  sel.segs.forEach(s => { if (s.pts.length > 1) L.polyline(s.pts, {color: rc === 'q' ? GC[s.g] : rc, weight:8, opacity:1, dashArray: s.g === 'f' ? '2 9' : null, interactive:false}).addTo(routeLayer); });
  for (const p of sel.lights) L.circleMarker(p, {radius:4, color:'#fff', weight:1.5, fillColor:'#111', fillOpacity:1, interactive:false}).addTo(routeLayer);
  // invisible wide line on top: tap the route to see why a part got its grade
  L.polyline(sel.coords, {color:'#000', weight:24, opacity:0.01}).on('click', e => { L.DomEvent.stop(e); explain(sel, e.latlng); }).addTo(routeLayer);
}
function explain(r, ll){
  const p = [ll.lat, ll.lng];
  let best = null, bd = Infinity;
  for (const pt of r.parts) for (let i = 1; i < pt.pts.length; i++) { const d = segDist(p, pt.pts[i-1], pt.pts[i]); if (d < bd) { bd = d; best = pt; } }
  if (!best) return;
  const gr = best.gr, notes = gr.notes.map(n => NOTE[n]).filter(Boolean);
  const facts = [gr.surf, gr.width ? gr.width + ' m wide' : '', gr.speed ? gr.speed + ' km/h' : '', fmtD(best.d)].filter(Boolean).join(' · ');
  L.popup({maxWidth:240}).setLatLng(ll).setContent(`<b class="g" style="background:${GC[gr.g]}">${GN[gr.g]}</b>${esc(gr.what)}<br>${notes.length ? '<b>Watch out:</b> ' + esc(notes.join(', ')) + '<br>' : ''}<span style="color:#666">${esc(facts)}</span><br><small style="color:#999">Map data: ${esc(Object.entries({...best.t, ...(best.osm || {})}).filter(([k]) => k !== 'reversedirection').map(([k, v]) => k + '=' + v).join(', ') || 'none')}</small>`).openOn(map);
}

const fmtT = s => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? `${m}<span>min</span>` : `${Math.floor(m/60)}<span>h</span> ${m%60}<span>min</span>`; };
const fmtD = m => m < 1000 ? `${Math.round(m/10)*10} m` : `${(m/1000).toFixed(1)} km`;
const qbar = r => { const tot = Object.values(r.share).reduce((a,b) => a+b, 0) || 1; return `<div class="bar">${LEVELS.map(g => `<i style="width:${r.share[g]/tot*100}%;background:${GC[g]}"></i>`).join('')}</div>`; };

function render(){
  const r = choose(); if (!r) return;
  const R = state.routes;
  const shortest = R[0], best = R.reduce((a,b) => b.score > a.score ? b : a);
  const warns = Object.entries(r.warn).filter(([k,d]) => d >= 50 && k !== 'lane').sort((a,b) => b[1]-a[1]);
  const label = x => [x === shortest ? '<span class="badge">Shortest</span>' : '', x === best && R.length > 1 ? '<span class="badge q">Best paths</span>' : ''].join('');
  $('out').innerHTML = `<div class="res">
    <div class="big hide-ride">${fmtT(r.time)}<em>${fmtD(r.dist)} · ${Math.round(r.good*100)}% good paths</em></div>
    <p class="lights hide-ride">${r.lights.length ? `${r.lights.length} traffic light${r.lights.length > 1 ? 's' : ''} on the way, about ${Math.max(1, Math.round(r.lights.length * LIGHT_WAIT / 60))} min of waiting included` : 'No traffic lights on the way'}</p>
    ${qbar(r)}
    <div class="legend">${LEVELS.filter(g => r.share[g] > 0).map(g => `<span style="--c:${GC[g]}">${GN[g]} ${fmtD(r.share[g])}</span>`).join('')}</div>
    <ul class="warn hide-ride">${warns.length ? warns.map(([k,d]) => `<li>${fmtD(d)} ${WARN[k]}</li>`).join('') : `<li class="ok">No ${tram.ready ? 'tram tracks, ' : ''}cobbles or busy roads found on this route</li>`}${r.ferries ? `<li class="ok">Takes ${r.ferries > 1 ? r.ferries + ' ferries' : 'the ferry'} (free, about 5 min wait included)</li>` : ''}${parksHtml(r)}</ul>
    <div class="acts hide-ride"><button class="go" id="go">Start ride</button><button id="share">Share</button></div>
    <button class="sim hide-ride" id="sim">Test ride: simulate riding this route</button>
    ${stepsHtml(r)}
    ${R.length > 1 ? `<div class="opts hide-min hide-ride"><h2>Routes</h2>${R.map(x => `<button class="opt" data-id="${x.id}" aria-pressed="${x === r}"><span class="t"><span>${esc(KIND[x.kind] || 'Route')} · ${fmtD(x.dist)}${label(x)}</span><b>${Math.round(x.time/60)} min</b></span>${qbar(x)}<small>${Math.round(x.good*100)}% good or better${x.top >= 0.05 ? ` · ${Math.round(x.top*100)}% top routes` : ''}${x.share[1] > 50 ? ` · ${fmtD(x.share[1])} poor` : ''} · ${x.lights.length} light${x.lights.length === 1 ? '' : 's'}</small></button>`).join('')}</div>` : ''}
  </div>`;
  $('out').querySelectorAll('.opt').forEach(b => b.onclick = () => { state.pick = b.dataset.id; draw(); render(); });
  $('go').onclick = () => startRide();
  $('sim').onclick = () => startRide(true);
  $('share').onclick = e => share(e.currentTarget);
  const open = store.get('dirs'); const dd = $('out').querySelector('.dirs'); if (dd) { dd.open = !!open; dd.ontoggle = () => store.set('dirs', dd.open); }
  drawParks(r); clearTimeout(render.t); render.t = setTimeout(() => { const c = choose(); if (c) loadExtras(c); }, 900);
  renderWx();
}

/* ---------- directions: street names from OpenStreetMap matched to the route, plus bike parking at the destination ---------- */
const bearing = (a, b) => (Math.atan2((b[1] - a[1]) * KX, (b[0] - a[0]) * KY) * 180 / Math.PI + 360) % 360;
const angDiff = (a, b) => ((b - a + 540) % 360) - 180; // + = right
const parkLayer = L.layerGroup().addTo(map);
async function loadExtras(r){
  if (r.extras) return; r.extras = 'loading';
  const step = Math.max(1, Math.ceil(r.coords.length / 120));
  const line = r.coords.filter((c, i) => i % step === 0 || i === r.coords.length - 1).map(c => c[0].toFixed(5) + ',' + c[1].toFixed(5)).join(',');
  const end = r.coords[r.coords.length - 1];
  try {
    const j = await overpass(`[out:json][timeout:25];(way(around:25,${line})["highway"];nwr(around:300,${end[0].toFixed(5)},${end[1].toFixed(5)})["amenity"="bicycle_parking"];);out tags center geom;relation["route"="bicycle"]["cycle_highway"="yes"](around:25,${line});way(r)(around:25,${line});out ids;`);
    const segs = [], parks = [], chw = new Set();
    for (const e of j.elements || []) {
      if (!e.tags) { chw.add(e.id); continue; }
      const t = e.tags;
      if (t.amenity === 'bicycle_parking') { const c = e.type === 'node' ? [e.lat, e.lon] : e.center ? [e.center.lat, e.center.lon] : null; if (c) parks.push({c, t, cap: parseInt(t.capacity) || 0, d: dist(c, end)}); continue; }
      const g = e.geometry || [];
      for (let i = 1; i < g.length; i++) segs.push({a:[g[i-1].lat, g[i-1].lon], b:[g[i].lat, g[i].lon], name: t.name, id: e.id, t});
    }
    r.steps = buildSteps(r, segs.filter(x => x.name));
    matchWays(r, segs, chw); summarize(r);
    r.parks = parks.filter(p => p.t.access !== 'private' && (p.cap >= 20 || p.t.name || /building|shed/.test(p.t.bicycle_parking || ''))).sort((a, b) => b.cap - a.cap).slice(0, 8);
    r.extras = 'done';
  } catch(e) { console.warn('extras', e); r.extras = null; return; }
  if (state.routes.includes(r)) { draw(); render(); if (ride.on) rideTick(); }
}
// find the map's own way under each part of the route, to learn its width and whether it is a bike highway
function matchWays(r, segs, chw){
  const C = r.coords, hit = [];
  for (let i = 1; i < C.length; i++) {
    const mid = [(C[i-1][0] + C[i][0]) / 2, (C[i-1][1] + C[i][1]) / 2], br = bearing(C[i-1], C[i]);
    let best = null, bd = 6;
    for (const s of segs) { const d = segDist(mid, s.a, s.b); if (d < bd) { const a = Math.abs(angDiff(br, bearing(s.a, s.b))); if (a < 35 || a > 145) { bd = d; best = s; } } }
    hit.push(best);
  }
  for (const pt of r.parts) {
    const count = new Map();
    for (let i = pt.i0; i < pt.i1; i++) { const m = hit[i]; if (m) { const c = count.get(m.id) || {n:0, m}; c.n++; count.set(m.id, c); } }
    let best = null;
    for (const c of count.values()) if (!best || c.n > best.n) best = c;
    if (!best || best.n * 2 < pt.i1 - pt.i0) continue;
    const top = best.m;
    pt.chw = chw.has(top.id);
    pt.osm = {};
    for (const k of ['width', 'cycleway:width', 'oneway']) if (top.t[k]) pt.osm[k] = top.t[k];
  }
}
function buildSteps(r, segs){
  const C = r.coords, names = [];
  for (let i = 1; i < C.length; i++) {
    const mid = [(C[i-1][0] + C[i][0]) / 2, (C[i-1][1] + C[i][1]) / 2], br = bearing(C[i-1], C[i]);
    let best = '', bd = 12;
    for (const s of segs) { const d = segDist(mid, s.a, s.b); if (d < bd) { const a = Math.abs(angDiff(br, bearing(s.a, s.b))); if (a < 35 || a > 145) { bd = d; best = s.name; } } }
    names.push(best);
  }
  // fill short unnamed gaps (crossings, small links) with the street before
  for (let i = 1, gap = 0; i < names.length; i++) { if (names[i]) { gap = 0; continue; } gap += dist(C[i], C[i+1]); if (gap < 40 && names[i-1]) names[i] = names[i-1]; }
  const dirAt = (i, sign) => { let k = i, d = 0; while (k + sign >= 0 && k + sign < C.length && d < 25) { d += dist(C[k], C[k + sign]); k += sign; } return sign > 0 ? bearing(C[i], C[k]) : bearing(C[k], C[i]); };
  const steps = [{i:0, name: names[0], turn:'start'}];
  for (let i = 1; i < names.length; i++) {
    const a = angDiff(dirAt(i, -1), dirAt(i, 1)), abs = Math.abs(a);
    if (names[i] === names[i-1] && abs < 60) continue;
    const turn = abs < 25 ? 'straight' : (abs < 55 ? 'slight ' : abs > 150 ? 'sharp ' : '') + (a > 0 ? 'right' : 'left');
    if (names[i] === names[i-1] && r.cum[i] - r.cum[steps[steps.length-1].i] < 30) continue;
    if (turn === 'straight' && !names[i]) continue;
    steps.push({i, name: names[i], turn});
  }
  // drop steps that last only a few metres, then measure each one
  const keep = steps.filter((s, k) => k === 0 || k === steps.length - 1 || r.cum[steps[k+1].i] - r.cum[s.i] >= 20 || s.turn !== 'straight');
  keep.forEach((s, k) => { s.d = (k + 1 < keep.length ? r.cum[keep[k+1].i] : r.cum[C.length - 1]) - r.cum[s.i]; });
  return keep;
}
const ARROW = {start:'●', straight:'↑', left:'←', right:'→', 'slight left':'↖', 'slight right':'↗', 'sharp left':'↙', 'sharp right':'↘'};
const turnWord = t => /^(left|right)$/.test(t) ? 'Turn ' + t : t[0].toUpperCase() + t.slice(1);
const stepText = s => s.turn === 'start' ? `Start on ${s.name || 'the path'}` : s.turn === 'straight' ? `Continue onto ${s.name}` : `${turnWord(s.turn)}${s.name ? ' onto ' + s.name : ''}`;
// turn arrows for the navigation banner, drawn as lines so they stay sharp at any size
const ARROW_SVG = (() => {
  const wrap = (d, flip) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"${flip ? ' style="transform:scaleX(-1)"' : ''}>${d}</svg>`;
  const up = '<path d="M12 21V4M6 10l6-6 6 6"/>', turn = '<path d="M17 21v-8a4 4 0 0 0-4-4H5M10 4L5 9l5 5"/>', slight = '<path d="M15 21v-6L6 6M6 13V6h7"/>', sharp = '<path d="M17 21V9a4 4 0 0 0-7-2.600L6 11M6 5v6h6" transform="rotate(0)"/>';
  return {straight:wrap(up), left:wrap(turn), right:wrap(turn, 1), 'slight left':wrap(slight), 'slight right':wrap(slight, 1), 'sharp left':wrap('<path d="M17 21V8a3 3 0 0 0-5.500-1.700L6 15M6 9v6h6"/>'), 'sharp right':wrap('<path d="M17 21V8a3 3 0 0 0-5.500-1.700L6 15M6 9v6h6"/>', 1), arrive:wrap('<path d="M12 21s-6-5.300-6-10a6 6 0 0 1 12 0c0 4.700-6 10-6 10z"/><circle cx="12" cy="11" r="2"/>')};
})();
function stepsHtml(r){
  if (!r.steps || r.steps.length < 2) return '';
  return `<details class="dirs hide-min hide-ride"><summary>Directions, ${r.steps.length} steps</summary><ol>${r.steps.map(s => `<li><i>${ARROW[s.turn]}</i><span>${esc(stepText(s))}</span><b>${fmtD(s.d)}</b></li>`).join('')}<li><i>◆</i><span>Arrive at ${esc(state.to.label)}</span><b></b></li></ol></details>`;
}
const parkName = p => p.t.name || (/building|shed/.test(p.t.bicycle_parking || '') ? 'Indoor bike parking' : 'Bike racks');
const parkFacts = p => [p.cap ? p.cap + ' places' : '', p.t.covered === 'yes' ? 'covered' : '', p.t.fee === 'yes' ? 'paid' : p.t.fee === 'no' ? 'free' : '', p.t.supervised === 'yes' ? 'guarded' : '', Math.round(p.d / 10) * 10 + ' m from destination'].filter(Boolean).join(' · ');
function drawParks(r){
  parkLayer.clearLayers();
  for (const p of (r && r.parks) || []) L.marker(p.c, {icon: L.divIcon({className:'', html:'<div class="park">P</div>', iconSize:[22,22], iconAnchor:[11,11]})}).bindPopup(`<b>${esc(parkName(p))}</b><br>${esc(parkFacts(p))}`).addTo(parkLayer);
}
function parksHtml(r){
  if (!r.parks || !r.parks.length) return '';
  const p = r.parks.slice().sort((a, b) => (b.t.name ? 1 : 0) - (a.t.name ? 1 : 0) || a.d - b.d)[0];
  return `<li class="ok">Bike parking near the destination: ${esc(parkName(p))}${p.cap ? ', ' + p.cap + ' places' : ''}${r.parks.length > 1 ? `, and ${r.parks.length - 1} more on the map` : ''}</li>`;
}

/* ---------- share: the route lives in the link ---------- */
const fromHash = () => { const m = /^#(-?[\d.]+),(-?[\d.]+);(-?[\d.]+),(-?[\d.]+)$/.exec(location.hash); return m ? m.slice(1).map(Number) : null; };
function setHash(){ try { history.replaceState(null, '', state.from && state.to ? `#${state.from.lat.toFixed(5)},${state.from.lng.toFixed(5)};${state.to.lat.toFixed(5)},${state.to.lng.toFixed(5)}` : location.pathname); } catch(e) {} }
async function share(btn){
  const url = location.href;
  try { if (navigator.share) return await navigator.share({title:'Fiets Amsterdam route', url}); await navigator.clipboard.writeText(url); btn.textContent = 'Link copied'; }
  catch(e) { if (e.name !== 'AbortError') btn.textContent = 'Copy the link from the address bar'; }
}

/* ---------- ride mode: follow your position, show what is left, reroute when you leave the route ---------- */
const ride = {on:false, follow:true, off:0, last:0, lock:null, rot:0};
const GESTURES = ['dragging', 'touchZoom', 'doubleClickZoom', 'scrollWheelZoom', 'boxZoom', 'keyboard'];
// Navigation view: the map is drawn on a larger square that turns around your position, so the way ahead always points up.
// You sit below the middle of the free part of the screen, which leaves more room for what is coming.
function navView(on){
  const el = $('map'), st = el.style;
  document.body.classList.toggle('nav', on);
  if (on) {
    const w = innerWidth, h = innerHeight, wide = w > 700;
    const cx = w / 2, cy = h * (wide ? 0.62 : 0.58);
    const rad = Math.ceil(Math.hypot(Math.max(cx, w - cx), Math.max(cy, h - cy))) + 20;
    st.inset = 'auto'; st.left = (cx - rad) + 'px'; st.top = (cy - rad) + 'px'; st.width = st.height = rad * 2 + 'px';
    st.transform = `rotate(${ride.rot}deg)`;
  } else { st.inset = st.left = st.top = st.width = st.height = st.transform = ''; ride.rot = 0; }
  // while riding only the route is shown, without the path quality lines
  if (on) map.removeLayer(qLayer); else qLayer.addTo(map);
  GESTURES.forEach(g => map[g] && map[g][on ? 'disable' : 'enable']());
  map.closePopup();
  map.invalidateSize({animate:false});
}
// turn the map so that this compass bearing points up, taking the short way round
function turnMap(deg){
  ride.rot += ((-deg - ride.rot + 540) % 360) - 180;
  $('map').style.transform = `rotate(${ride.rot}deg)`;
  $('map').style.setProperty('--unrot', `${-ride.rot}deg`);   // landmarks stay upright while the map turns
  const arrow = me.pin && me.pin.getElement() && me.pin.getElement().querySelector('.me');
  if (arrow) arrow.style.transform = `rotate(${deg}deg)`;
}
async function keepAwake(){ try { if (ride.on && !ride.lock) { ride.lock = await navigator.wakeLock.request('screen'); ride.lock.addEventListener('release', () => { ride.lock = null; }); } } catch(e) {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') keepAwake(); });
// Test ride: moves a pretend position along the chosen route, so navigation can be tried at a desk
const sim = {on:false, timer:null, d:0, x:5};
function simStep(){
  const r = choose(); if (!r || !ride.on) return;
  sim.d = Math.min(r.dist, sim.d + SPEED * sim.x * 0.25);
  let i = 1; while (i < r.cum.length - 1 && r.cum[i] < sim.d) i++;
  const a = r.coords[i-1], b = r.coords[i], f = (sim.d - r.cum[i-1]) / Math.max(1e-6, r.cum[i] - r.cum[i-1]);
  onPos({coords:{latitude: a[0] + (b[0]-a[0]) * f, longitude: a[1] + (b[1]-a[1]) * f, accuracy:5, speed:SPEED, heading: bearing(a, b)}}, true);
}
function simStop(){ clearInterval(sim.timer); sim.on = false; sim.timer = null; $('panel').classList.remove('simming'); }
document.querySelectorAll('.simbar button').forEach(b => b.onclick = () => { sim.x = +b.dataset.x; document.querySelectorAll('.simbar button').forEach(x => x.setAttribute('aria-pressed', x === b)); });
function startRide(test){
  const begin = then => { if (!test) return locate(then); const r = choose(); if (!r) return; sim.on = true; sim.d = 0; $('panel').classList.add('simming'); onPos({coords:{latitude:r.coords[0][0], longitude:r.coords[0][1], accuracy:5, speed:0, heading:null}}, true); then(); sim.timer = setInterval(simStep, 250); };
  begin(() => {
    ride.on = true; ride.follow = true; ride.off = 0; ride.last = Date.now(); ride.zoom = 18;
    const sel = choose(); if (sel) state.pick = sel.id;
    $('panel').classList.add('riding'); $('panel').classList.remove('min'); $('recenter').textContent = 'Overview';
    if (sel && !sel.steps) sel.steps = buildSteps(sel, []);   // no street names yet: turns from the shape of the route
    draw(); navView(true);
    map.setView(me.pos, ride.zoom, {animate:false});
    rideTick(); keepAwake();
  });
}
function stopRide(msg){
  simStop();
  ride.on = false; ride.done = null; $('panel').classList.remove('riding'); $('next').hidden = true;
  navView(false);
  try { if (ride.lock) ride.lock.release(); } catch(e) {} ride.lock = null;
  draw(); render();
  const r = choose(); if (r) fit(r);
  if (msg) showMsg(msg);
}
function rideTick(){
  const r = choose(); if (!r || !me.pos) return;
  let bi = 1, bd = Infinity;
  for (let i = 1; i < r.coords.length; i++) { const d = segDist(me.pos, r.coords[i-1], r.coords[i]); if (d < bd) { bd = d; bi = i; } }
  const toNode = dist(me.pos, r.coords[bi]), left = Math.max(0, r.dist - r.cum[bi] + toNode);
  const at = new Date(Date.now() + left / SPEED * 1000);
  $('left').innerHTML = fmtT(left / SPEED);
  $('left2').textContent = `${fmtD(left)} · arrive ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
  const steps = r.steps || [], ni = steps.findIndex(s => s.i >= bi && s.turn !== 'start'), nx = steps[ni], n2 = nx && steps[ni + 1];
  const dn = nx ? Math.max(0, r.cum[nx.i] - r.cum[bi] + toNode) : left;
  const then = n2 && n2.turn !== 'straight' && r.cum[n2.i] - r.cum[nx.i] < 200 ? `<em>Then ${ARROW_SVG[n2.turn]}</em>` : '';
  $('next').hidden = false;
  $('next').innerHTML = nx
    ? `${ARROW_SVG[nx.turn]}<div><b>${dn < 20 ? 'Now' : fmtD(dn)}</b><span>${esc(nx.turn === 'straight' ? stepText(nx) : nx.name ? 'onto ' + nx.name : turnWord(nx.turn))}</span></div>${then}`
    : `${ARROW_SVG.arrive}<div><b>${fmtD(left)}</b><span>${esc(/^[-\d., ]*$/.test(state.to.label || '') ? 'to your destination' : state.to.label)}</span></div>`;
  let cur = null; for (const s of steps) if (s.i < bi || s.turn === 'start') cur = s;
  $('street').textContent = cur && cur.name || '';
  // the part behind you turns grey
  if (!ride.done || !routeLayer.hasLayer(ride.done)) ride.done = L.polyline([], {color:'#aab0b8', weight:8, opacity:1, interactive:false}).addTo(routeLayer);
  ride.done.setLatLngs(r.coords.slice(0, bi).concat([me.pos]));
  if (ride.follow) {
    // which way is "ahead": the phone's own heading when you are moving, otherwise the direction of the route about 30 m on
    let k = bi; while (k < r.coords.length - 1 && toNode + r.cum[k] - r.cum[bi] < 30) k++;
    const ahead = dist(me.pos, r.coords[k]) > 5 ? bearing(me.pos, r.coords[k]) : bearing(r.coords[bi - 1], r.coords[bi]);
    turnMap(!sim.on && me.heading !== null && me.speed > 2 && bd < 40 ? me.heading : ahead);
    map.setView(me.pos, ride.zoom, {animate:true, duration:0.8});
  }
  if (dist(me.pos, r.coords[r.coords.length - 1]) < 30) return stopRide('You have arrived.');
  // off the route for a few fixes in a row: plan again from where you are
  ride.off = bd > 60 && me.acc < 40 ? ride.off + 1 : 0;
  if (!sim.on && ride.off >= 3 && Date.now() - ride.last > 30000) {
    ride.off = 0; ride.last = Date.now();
    setPoint('from', me.pos[0], me.pos[1], 'My location');
    route({quiet:true});
  }
}
// Overview shows the whole route, north up, and lets you move the map; Recenter goes back to following you
$('recenter').onclick = () => {
  ride.follow = !ride.follow; $('recenter').textContent = ride.follow ? 'Overview' : 'Recenter';
  navView(ride.follow);
  const r = choose();
  if (ride.follow) { if (me.pos) map.setView(me.pos, ride.zoom, {animate:false}); rideTick(); } else if (r) fit(r);
};
$('zin').onclick = () => { ride.zoom = Math.min(19, ride.zoom + 1); if (ride.follow) map.setZoom(ride.zoom); else map.zoomIn(); };
$('zout').onclick = () => { ride.zoom = Math.max(14, ride.zoom - 1); if (ride.follow) map.setZoom(ride.zoom); else map.zoomOut(); };
$('stop').onclick = () => stopRide();
addEventListener('resize', () => { if (ride.on && ride.follow) navView(true); });

/* ---------- weather: rain per 15 minutes and wind, from Open-Meteo ---------- */
const wx = {key:'', at:0, data:null, wait:null};
function loadWx(lat, lng){
  const key = lat.toFixed(2) + ',' + lng.toFixed(2);
  if (wx.key === key && Date.now() - wx.at < 600000) return wx.wait;
  wx.key = key; wx.at = Date.now();
  wx.wait = fetch(`https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(2)}&longitude=${lng.toFixed(2)}&minutely_15=precipitation&current=temperature_2m,wind_speed_10m,wind_direction_10m&forecast_minutely_15=12&timeformat=unixtime&wind_speed_unit=kmh`)
    .then(r => r.json()).then(j => {
      const now = Date.now() / 1000, t = j.minutely_15.time, p = j.minutely_15.precipitation;
      let i0 = t.findIndex(x => x + 900 > now); if (i0 < 0) i0 = 0;
      wx.data = {t: t.slice(i0, i0 + 8), p: p.slice(i0, i0 + 8).map(x => x || 0), temp: j.current.temperature_2m, wind: j.current.wind_speed_10m, dir: j.current.wind_direction_10m};
    }).catch(() => { wx.data = null; wx.at = 0; });
  return wx.wait;
}
const clock = s => new Date(s * 1000).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit', hourCycle:'h23'});
const rainWord = mm => mm < 0.5 ? 'light rain' : mm < 1.5 ? 'rain' : 'heavy rain';
function wxHtml(r){
  const d = wx.data; if (!d || !d.p.length) return '';
  const n = Math.min(d.p.length, Math.max(1, Math.ceil((r ? r.time : 1800) / 900)));
  const win = i => d.p.slice(i, i + n).reduce((a, b) => a + b, 0);
  const now = win(0), peak = Math.max(...d.p.slice(0, n));
  let text;
  if (now < 0.1) {
    const i = d.p.findIndex((x, k) => k >= n && x >= 0.1);
    text = `<b>Dry ${r ? 'for your ride' : 'for now'}.</b>` + (i > 0 ? ` Rain from about ${clock(d.t[i])}.` : ' No rain expected in the next 2 hours.');
  } else {
    text = `<b>Expect ${rainWord(peak)} ${r ? 'on your ride' : 'in the next half hour'}.</b>`;
    let bi = 0, bv = now;
    for (let i = 1; i + n <= d.p.length; i++) if (win(i) < bv - 0.05) { bv = win(i); bi = i; }
    if (bi && bv < 0.1) text += ` Leave at ${clock(d.t[bi])} to stay dry.`;
    else if (bi && bv < now * 0.5) text += ` It gets lighter if you leave at ${clock(d.t[bi])}.`;
    else text += ' It does not clear up in the next 2 hours.';
  }
  let wind = '';
  if (d.wind >= 12 && r) {
    const a = r.coords[0], b = r.coords[r.coords.length - 1];
    const bearing = (Math.atan2((b[1] - a[1]) * KX, (b[0] - a[0]) * KY) * 180 / Math.PI + 360) % 360;
    const diff = Math.abs(((d.dir - bearing + 540) % 360) - 180); // 0 = wind from straight ahead
    wind = ` ${diff < 50 ? 'Headwind' : diff > 130 ? 'Tailwind' : 'Crosswind'} of ${Math.round(d.wind)} km/h.`;
  } else if (d.wind >= 12) wind = ` Wind ${Math.round(d.wind)} km/h.`;
  const bars = d.p.map((x, i) => `<i class="${x < 0.05 ? 'dry' : ''} ${r && i < n ? 'ride' : ''}" style="height:${x < 0.05 ? 8 : Math.min(100, 25 + x / 2 * 75)}%" title="${clock(d.t[i])}: ${x.toFixed(1)} mm"></i>`).join('');
  return `${text}${wind} ${Math.round(d.temp)}°C.<div class="rain" aria-hidden="true">${bars}</div><div class="rainx"><span>${clock(d.t[0])}</span><span>Rain per 15 min${r ? ', your ride outlined' : ''}</span><span>${clock(d.t[d.t.length - 1] + 900)}</span></div>`;
}
function renderWx(){
  const r = choose();
  const c = r ? r.coords[Math.floor(r.coords.length / 2)] : AMS;
  const w = loadWx(c[0], c[1]);
  const put = () => { const h = wxHtml(choose()); $('wx').hidden = !h; $('wx').innerHTML = h; };
  put(); if (w) w.then(put);
}

$('grip').onclick = () => $('panel').classList.toggle('min');

const hp = fromHash();
const saved = hp ? {from:{lat:hp[0], lng:hp[1]}, to:{lat:hp[2], lng:hp[3]}} : store.get('pts');
if (saved && saved.from) setPoint('from', saved.from.lat, saved.from.lng, saved.from.label);
if (saved && saved.to) setPoint('to', saved.to.lat, saved.to.lng, saved.to.label);
window.fiets = {map};
setBike(store.get('bike') === 'ebike' ? 'ebike' : 'bike');
setRC();
setQ(q.on);
renderWx();
if (hp) { reverse('from', L.latLng(hp[0], hp[1])); reverse('to', L.latLng(hp[2], hp[3])); }
route();
}
