const canvas = document.querySelector('#city-map');
const ctx = canvas.getContext('2d', { alpha: false });
const W = 44, H = 30, N = W * H, BLOCK = 4, BW = Math.ceil(W / BLOCK), BH = Math.ceil(H / BLOCK);
const ZONE = { none: 0, res: 1, com: 2, ind: 3, park: 4 };
const COLORS = { res: '#4b8399', com: '#aa8751', ind: '#9b654f', park: '#477c60' };
const zones = new Uint8Array(N), roads = new Uint8Array(N), stations = new Uint8Array(N), traffic = new Float32Array(N), jobs = new Float32Array(N), pop = new Float32Array(N), landValue = new Float32Array(N);
const metroEdges = [], history = [], blocks = Array.from({ length: BW * BH }, () => ({ res: 0, jobs: 0, population: 0, capacity: 0, value: 20, traffic: 0, station: false }));
const state = { year: 2000, month: 1, day: 1, speed: 0, paused: true, cash: 220000, net: 0, population: 0, jobs: 0, ridership: 0, share: 0, congestion: 0, happiness: 72, selected: -1, tool: 'select', stationPick: -1, lastSolveMs: 0, solves: 0, dirty: true, trafficDirty: true, dayBank: 0, lastTime: 0, lastPaint: 0, lastUi: 0, pointerDown: false, painted: new Set(), cellSize: 16, mapX: 0, mapY: 0, eco: true, toastTimer: 0, changedSinceRender: true };
const $ = (s) => document.querySelector(s);
const num = (n) => Math.round(n).toLocaleString('en-US');
const money = (n) => '¥ ' + Math.round(n).toLocaleString('en-US');
const cell = (x, y) => y * W + x;
const blockId = (i) => Math.floor(Math.floor(i / W) / BLOCK) * BW + Math.floor((i % W) / BLOCK);
const blockXY = (id) => [id % BW, Math.floor(id / BW)];
const riverRow = (y) => y === 13 || y === 14;
const bridgeX = (x) => x === 7 || x === 21 || x === 35;
const water = (x, y) => riverRow(y) && !bridgeX(x);

function seedCity() {
  // A connected starter street grid, with only three bridges across the river.
  for (let y = 4; y < H - 2; y += 5) for (let x = 2; x < W - 2; x++) if (!water(x, y)) roads[cell(x, y)] = 1;
  for (let x = 7; x < W - 2; x += 7) for (let y = 2; y < H - 2; y++) if (!water(x, y)) roads[cell(x, y)] = 1;
  for (const x of [7, 21, 35]) { roads[cell(x, 13)] = 1; roads[cell(x, 14)] = 1; }
  // Starter neighbourhoods and a small employment centre.
  for (let y = 5; y < 12; y++) for (let x = 3; x < 19; x++) if (!roads[cell(x, y)] && !water(x, y)) zones[cell(x, y)] = (x < 12 ? ZONE.res : ZONE.com);
  for (let y = 17; y < 26; y++) for (let x = 23; x < 40; x++) if (!roads[cell(x, y)] && !water(x, y)) zones[cell(x, y)] = (x > 34 ? ZONE.ind : ZONE.res);
  for (let y = 6; y < 11; y++) for (let x = 22; x < 27; x++) if (!roads[cell(x, y)] && !water(x, y)) zones[cell(x, y)] = ZONE.park;
  for (let i = 0; i < N; i++) {
    if (zones[i] === ZONE.res) pop[i] = 260 + ((i * 17) % 240);
    if (zones[i] === ZONE.com) jobs[i] = 130 + ((i * 13) % 160);
    if (zones[i] === ZONE.ind) jobs[i] = 230 + ((i * 7) % 190);
    landValue[i] = 20;
  }
  recalcBlocks(false);
}

function markTrafficDirty() { state.trafficDirty = true; state.dirty = true; state.changedSinceRender = true; }
function addHistory(a) { history.push(a); if (history.length > 600) history.shift(); }
function applyZone(i, name) {
  if (i < 0 || water(i % W, Math.floor(i / W)) || roads[i] || stations[i]) return notify('这里不能分区：请选陆地街区');
  const next = ZONE[name]; if (zones[i] === next) return;
  addHistory({ type: 'zone', i, old: zones[i], oldPop: pop[i], oldJobs: jobs[i] });
  zones[i] = next; pop[i] = next === ZONE.res ? Math.max(pop[i], 160) : 0; jobs[i] = next === ZONE.com ? Math.max(jobs[i], 60) : next === ZONE.ind ? Math.max(jobs[i], 90) : 0;
  markTrafficDirty(); recalcBlocks(false); notify(name === 'res' ? '住宅分区已调整' : name === 'com' ? '商业分区已调整' : name === 'ind' ? '产业分区已调整' : '公园绿地已规划');
}
function applyRoad(i) {
  if (i < 0 || water(i % W, Math.floor(i / W))) return;
  if (roads[i]) return;
  if (state.cash < 220) return notify('财政不足，无法继续修路');
  addHistory({ type: 'road', i, old: roads[i], oldZone: zones[i] });
  state.cash -= 220; roads[i] = 1; zones[i] = ZONE.none; pop[i] = jobs[i] = 0;
  markTrafficDirty(); recalcBlocks(false);
}
function stationAt(i) { return stations[i] ? i : -1; }
function addStation(i) {
  if (!roads[i]) return notify('地铁站需要建在道路旁的路口上');
  if (!stations[i]) {
    if (state.cash < 12000) return notify('财政不足，无法建设地铁站');
    addHistory({ type: 'station', i, old: 0 }); state.cash -= 12000; stations[i] = 1;
    notify('车站已建成。再点下一站连接线路');
  }
  if (state.stationPick < 0) { state.stationPick = i; state.dirty = true; return; }
  if (state.stationPick === i) { state.stationPick = -1; notify('线路选取结束'); state.dirty = true; return; }
  const a = state.stationPick, b = i;
  if (metroEdges.some(e => (e[0] === a && e[1] === b) || (e[0] === b && e[1] === a))) { state.stationPick = i; notify('这两站已经连通'); return; }
  if (state.cash < 6000) return notify('财政不足，无法铺设地铁轨道');
  addHistory({ type: 'edge', a, b }); state.cash -= 6000; metroEdges.push([a, b]); state.stationPick = i;
  markTrafficDirty(); recalcBlocks(false); notify('地铁区间已接通');
}
function undo() {
  const a = history.pop(); if (!a) return notify('没有可撤销的规划操作');
  if (a.type === 'zone') { zones[a.i] = a.old; pop[a.i] = a.oldPop; jobs[a.i] = a.oldJobs; }
  if (a.type === 'road') { roads[a.i] = a.old; zones[a.i] = a.oldZone; state.cash += 220; }
  if (a.type === 'station') { stations[a.i] = a.old; state.cash += 12000; }
  if (a.type === 'edge') { const k = metroEdges.findIndex(e => e[0] === a.a && e[1] === a.b); if (k >= 0) metroEdges.splice(k, 1); state.cash += 6000; }
  markTrafficDirty(); recalcBlocks(false); notify('已撤销上一项规划'); scheduleLoop();
}

function recalcBlocks(resetTraffic = true) {
  state.population = state.jobs = 0;
  for (let b = 0; b < blocks.length; b++) {
    const d = blocks[b]; d.res = d.jobs = d.capacity = d.value = d.traffic = 0; d.station = false;
    const [bx, by] = blockXY(b);
    for (let y = by * BLOCK; y < Math.min(H, by * BLOCK + BLOCK); y++) for (let x = bx * BLOCK; x < Math.min(W, bx * BLOCK + BLOCK); x++) {
      const i = cell(x, y); d.res += pop[i]; d.jobs += jobs[i];
      if (zones[i] === ZONE.res) d.capacity += roadsAround(i) ? 1200 : 600;
      if (stations[i]) d.station = true;
      d.traffic += traffic[i]; d.value += landValue[i] || 20;
    }
    const cells = Math.min(BLOCK * BLOCK, (W - bx * BLOCK) * (H - by * BLOCK)); d.value = cells ? d.value / cells : 20;
    state.population += d.res; state.jobs += d.jobs;
  }
  if (resetTraffic) traffic.fill(0);
  state.dirty = state.changedSinceRender = true;
}
function roadsAround(i) {
  const x = i % W, y = Math.floor(i / W);
  return (x > 0 && roads[i - 1]) || (x < W - 1 && roads[i + 1]) || (y > 0 && roads[i - W]) || (y < H - 1 && roads[i + W]);
}

// Binary min-heap: one reverse multi-source Dijkstra tree serves every origin district.
function heapPush(heap, item) { let i = heap.length; heap.push(item); while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= item[0]) break; heap[i] = heap[p]; i = p; } heap[i] = item; }
function heapPop(heap) {
  const root = heap[0], end = heap.pop(); if (heap.length) { let i = 0; while (true) { let l = i * 2 + 1, r = l + 1; if (l >= heap.length) break; let c = r < heap.length && heap[r][0] < heap[l][0] ? r : l; if (heap[c][0] >= end[0]) break; heap[i] = heap[c]; i = c; } heap[i] = end; }
  return root;
}
function nearestRoad(b) {
  const [bx, by] = blockXY(b); let best = -1, bd = Infinity;
  for (let y = by * BLOCK; y < Math.min(H, by * BLOCK + BLOCK); y++) for (let x = bx * BLOCK; x < Math.min(W, bx * BLOCK + BLOCK); x++) if (roads[cell(x, y)]) {
    const d = Math.abs(x - (bx * BLOCK + 1.5)) + Math.abs(y - (by * BLOCK + 1.5)); if (d < bd) { bd = d; best = cell(x, y); }
  }
  return best;
}
function solveTraffic() {
  const start = performance.now(), dist = new Float32Array(N), prev = new Int32Array(N), heap = [], previousTraffic = traffic.slice();
  dist.fill(Infinity); prev.fill(-1); traffic.fill(0);
  // One grid BFS gives every cell's walking distance to a station in O(V + E).
  const stationDist = new Int8Array(N), queue = new Int32Array(N); stationDist.fill(127); let qh = 0, qt = 0;
  for (let i = 0; i < N; i++) if (stations[i]) { stationDist[i] = 0; queue[qt++] = i; }
  while (qh < qt) {
    const v = queue[qh++], nd = stationDist[v] + 1; if (nd > 6) continue;
    const x = v % W, y = Math.floor(v / W);
    for (const u of [x > 0 ? v - 1 : -1, x + 1 < W ? v + 1 : -1, y > 0 ? v - W : -1, y + 1 < H ? v + W : -1]) if (u >= 0 && stationDist[u] > nd) { stationDist[u] = nd; queue[qt++] = u; }
  }
  let jobSources = 0, jobServed = false;
  for (let b = 0; b < blocks.length; b++) if (blocks[b].jobs > 0) {
    const r = nearestRoad(b); if (r >= 0 && dist[r] > 0) { dist[r] = 0; heapPush(heap, [0, r]); jobSources++; }
    if (r >= 0 && stationDist[r] <= 5) jobServed = true;
  }
  while (heap.length) {
    const [cost, v] = heapPop(heap); if (cost !== dist[v]) continue;
    const x = v % W, y = Math.floor(v / W);
    for (const u of [x > 0 ? v - 1 : -1, x + 1 < W ? v + 1 : -1, y > 0 ? v - W : -1, y + 1 < H ? v + W : -1]) if (u >= 0 && roads[u]) {
      const edgeCost = 1 + Math.min(3, previousTraffic[u] * 0.012); const next = cost + edgeCost;
      if (next < dist[u]) { dist[u] = next; prev[u] = v; heapPush(heap, [next, u]); }
    }
  }
  let commute = 0, totalFlow = 0;
  for (let b = 0; b < blocks.length; b++) {
    const d = blocks[b]; if (d.res < 1) continue;
    const origin = nearestRoad(b); if (origin < 0 || !Number.isFinite(dist[origin])) continue;
    const trip = d.res * 0.018; commute += trip;
    const transit = metroEdges.length && jobServed && stationDist[origin] <= 5 ? 0.38 : 0;
    state.ridership += trip * transit;
    const carDemand = trip * (1 - transit);
    let node = origin, hops = 0;
    while (prev[node] >= 0 && hops++ < W + H) { traffic[node] += carDemand; totalFlow += carDemand; node = prev[node]; }
  }
  state.share = commute > 0 ? Math.min(0.65, state.ridership / commute) : 0;
  // Each road cell represents a local-street segment with a nominal 1,200 daily trips.
  state.congestion = Math.min(1, totalFlow / Math.max(1, roads.reduce((a, v) => a + v, 0) * 1200));
  state.lastSolveMs = performance.now() - start; state.solves++; state.solverSources = jobSources; state.commute = commute;
  state.trafficDirty = false;
  return state.lastSolveMs;
}

function simulateMonth() {
  state.ridership = 0;
  // Demographic and land value changes happen at monthly boundaries, not per frame.
  for (let i = 0; i < N; i++) {
    const z = zones[i]; if (z === ZONE.res) {
      const cap = roadsAround(i) ? 1200 : 600;
      const growth = Math.max(0, cap - pop[i]) * 0.018;
      pop[i] = Math.min(cap, pop[i] + growth + (jobs[i] ? 2 : 0));
    } else if (z === ZONE.com || z === ZONE.ind) {
      const cap = z === ZONE.com ? 600 : 900;
      const demand = Math.min(1, state.population / Math.max(5000, state.jobs * 3 + 1));
      jobs[i] = Math.min(cap, jobs[i] + Math.max(0.5, cap * 0.016 * demand));
    }
  }
  // Land value responds to transit access and nearby green space at month boundaries.
  const stationField = new Int8Array(N), parkField = new Int8Array(N), queue = new Int32Array(N);
  const fillDistance = (field, sources, maxDist) => {
    field.fill(127); let head = 0, tail = 0;
    for (let i = 0; i < N; i++) if (sources[i]) { field[i] = 0; queue[tail++] = i; }
    while (head < tail) {
      const v = queue[head++], d = field[v] + 1; if (d > maxDist) continue;
      const x = v % W, y = Math.floor(v / W);
      for (const u of [x > 0 ? v - 1 : -1, x + 1 < W ? v + 1 : -1, y > 0 ? v - W : -1, y + 1 < H ? v + W : -1]) if (u >= 0 && field[u] > d) { field[u] = d; queue[tail++] = u; }
    }
  };
  fillDistance(stationField, stations, 5);
  const parkSources = new Uint8Array(N); for (let i = 0; i < N; i++) if (zones[i] === ZONE.park) parkSources[i] = 1;
  fillDistance(parkField, parkSources, 5);
  for (let i = 0; i < N; i++) if (!water(i % W, Math.floor(i / W))) landValue[i] = 20 + (roadsAround(i) ? 7 : 0) + (stationField[i] <= 4 ? 18 : 0) + (parkField[i] <= 4 ? 10 : 0) - Math.min(8, traffic[i] * 0.04);
  recalcBlocks(false);
  // One batched route assignment per simulated month; never once per render frame.
  solveTraffic();
  recalcBlocks(false);
  // Transit shares and street load nudge the next month's street capacity and city mood.
  for (let i = 0; i < N; i++) if (roads[i]) traffic[i] *= 0.985;
  const parks = zones.reduce((n, z) => n + (z === ZONE.park ? 1 : 0), 0);
  state.happiness = Math.max(20, Math.min(98, 60 + Math.min(18, parks * 0.18) + state.share * 14 - state.congestion * 32));
  const fare = state.ridership * 0.55, tax = state.population * 0.16 + state.jobs * 0.08;
  const upkeep = roads.reduce((n, r) => n + r * 8, 0) + stations.reduce((n, s) => n + s * 720, 0) + metroEdges.length * 360;
  state.net = Math.round(fare + tax - upkeep); state.cash += state.net;
  if (state.cash < 0) state.cash = Math.max(state.cash, -250000);
  updateUI(true); state.dirty = state.changedSinceRender = true;
}
function stepDate() {
  state.day++;
  const days = new Date(state.year, state.month, 0).getDate();
  if (state.day > days) {
    state.day = 1; state.month++;
    if (state.month > 12) { state.month = 1; state.year++; }
    simulateMonth();
  }
}
function updateSim(dt) {
  if (state.speed <= 0) return;
  state.dayBank += Math.min(dt, 0.25) * state.speed / 60;
  // The guard only prevents a suspended tab from trying to catch up in one long blocking turn.
  let n = 0; while (state.dayBank >= 1 && n++ < 16) { state.dayBank -= 1; stepDate(); }
  if (n) state.dirty = state.changedSinceRender = true;
}

function resize() {
  const r = canvas.getBoundingClientRect(), dpr = Math.min(1.5, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(r.width * dpr)); canvas.height = Math.max(1, Math.round(r.height * dpr)); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = r.width, h = r.height, padTop = 76, padBottom = 38;
  state.cellSize = Math.max(7, Math.min((w - 40) / W, (h - padTop - padBottom) / H));
  state.mapX = (w - state.cellSize * W) / 2; state.mapY = padTop + (h - padTop - padBottom - state.cellSize * H) / 2;
  state.dirty = state.changedSinceRender = true; scheduleLoop();
}
function draw() {
  const r = canvas.getBoundingClientRect(), cw = r.width, ch = r.height, s = state.cellSize, ox = state.mapX, oy = state.mapY;
  ctx.fillStyle = '#0e1820'; ctx.fillRect(0, 0, cw, ch);
  // Very low-cost subtle cartographic grid.
  ctx.strokeStyle = '#172830'; ctx.lineWidth = 1; ctx.beginPath();
  for (let x = ox; x <= ox + W * s; x += s * 4) { ctx.moveTo(x, oy); ctx.lineTo(x, oy + H * s); }
  for (let y = oy; y <= oy + H * s; y += s * 4) { ctx.moveTo(ox, y); ctx.lineTo(ox + W * s, y); } ctx.stroke();
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = cell(x, y), px = ox + x * s, py = oy + y * s;
    if (water(x, y)) { ctx.fillStyle = '#174052'; ctx.fillRect(px, py, s - 1, s - 1); continue; }
    ctx.fillStyle = '#192a30'; ctx.fillRect(px, py, s - 1, s - 1);
    const z = zones[i];
    if (z) {
      const base = z === 1 ? COLORS.res : z === 2 ? COLORS.com : z === 3 ? COLORS.ind : COLORS.park;
      const density = z === 1 ? Math.min(0.32, pop[i] / 4200) : Math.min(0.3, jobs[i] / 2500);
      ctx.globalAlpha = 0.53 + density; ctx.fillStyle = base; ctx.fillRect(px + 1, py + 1, s - 3, s - 3); ctx.globalAlpha = 1;
      if (s >= 15 && (z === 1 || z === 2 || z === 3)) {
        const height = 2 + Math.min(7, Math.sqrt(z === 1 ? pop[i] : jobs[i]) / 9);
        ctx.fillStyle = z === 1 ? '#b6d7d4' : z === 2 ? '#f0cb89' : '#eaa288';
        ctx.globalAlpha = 0.45; ctx.fillRect(px + s * 0.34, py + s * 0.34, Math.max(2, s * 0.32), height); ctx.globalAlpha = 1;
      }
    }
    if (roads[i]) { ctx.fillStyle = '#9eaca8'; ctx.globalAlpha = 0.68; ctx.fillRect(px + s * 0.38, py + s * 0.38, s * 0.24, s * 0.24); ctx.globalAlpha = 1; }
    if (traffic[i] > 1.1 && s > 10) { ctx.fillStyle = '#e1a15f'; ctx.globalAlpha = Math.min(0.9, traffic[i] * 0.025); ctx.fillRect(px + 1, py + 1, s - 3, s - 3); ctx.globalAlpha = 1; }
    if (state.selected === i) { ctx.strokeStyle = '#a1f0d6'; ctx.lineWidth = 2; ctx.strokeRect(px + 1, py + 1, s - 3, s - 3); }
  }
  // Metro line segments are drawn from the same graph used by the accessibility estimate.
  ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.lineWidth = Math.max(2, s * 0.18); ctx.strokeStyle = '#e77b70'; ctx.beginPath();
  for (const [a, b] of metroEdges) { const ax = a % W, ay = Math.floor(a / W), bx = b % W, by = Math.floor(b / W); ctx.moveTo(ox + (ax + .5) * s, oy + (ay + .5) * s); ctx.lineTo(ox + (bx + .5) * s, oy + (by + .5) * s); } ctx.stroke();
  for (let i = 0; i < N; i++) if (stations[i]) { const x = ox + (i % W + .5) * s, y = oy + (Math.floor(i / W) + .5) * s; ctx.beginPath(); ctx.fillStyle = '#0e1820'; ctx.strokeStyle = '#ffd2b2'; ctx.lineWidth = 2; ctx.arc(x, y, Math.max(3, s * .25), 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
  if (state.stationPick >= 0) { const i = state.stationPick, x = ox + (i % W + .5) * s, y = oy + (Math.floor(i / W) + .5) * s; ctx.beginPath(); ctx.strokeStyle = '#a8f0da'; ctx.setLineDash([3, 3]); ctx.arc(x, y, s * .46, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]); }
  // Employment anchors keep the map readable without rendering per-person agents.
  ctx.fillStyle = '#f1c273'; for (let b = 0; b < blocks.length; b++) if (blocks[b].jobs > 900) { const [bx, by] = blockXY(b); ctx.beginPath(); ctx.arc(ox + (bx * BLOCK + 2) * s, oy + (by * BLOCK + 2) * s, 2.5, 0, Math.PI * 2); ctx.fill(); }
  state.dirty = false; state.changedSinceRender = false; state.lastPaint = performance.now();
}

function posToCell(e) {
  const r = canvas.getBoundingClientRect(), x = Math.floor((e.clientX - r.left - state.mapX) / state.cellSize), y = Math.floor((e.clientY - r.top - state.mapY) / state.cellSize);
  return x >= 0 && x < W && y >= 0 && y < H ? cell(x, y) : -1;
}
function useTool(i) {
  if (i < 0) return;
  if (state.tool === 'road') applyRoad(i);
  else if (state.tool === 'station') addStation(i);
  else if (state.tool in ZONE) applyZone(i, state.tool);
  else { state.selected = i; updateSelected(); state.dirty = state.changedSinceRender = true; }
  scheduleLoop();
}
function onPointerDown(e) {
  const i = posToCell(e); if (i < 0) return;
  canvas.setPointerCapture(e.pointerId); state.pointerDown = true; state.painted.clear(); state.painted.add(i); useTool(i);
}
function onPointerMove(e) {
  if (!state.pointerDown || state.tool !== 'road') return;
  const i = posToCell(e); if (i < 0 || state.painted.has(i)) return;
  state.painted.add(i); useTool(i);
}
function onPointerUp() { state.pointerDown = false; state.painted.clear(); }
function updateSelected() {
  const i = state.selected;
  if (i < 0) { $('#block-id').textContent = '—'; $('#block-title').textContent = '选择一个街区'; $('#block-description').textContent = '地图上的街区会随着道路、分区与地铁接入情况发展。'; $('#block-pop').textContent = $('#block-jobs').textContent = $('#block-value').textContent = $('#block-traffic').textContent = '—'; return; }
  const b = blockId(i), d = blocks[b], z = zones[i], label = ['未分区', '住宅区', '商业区', '产业区', '公园绿地'][z];
  $('#block-id').textContent = '区块 ' + String(b + 1).padStart(2, '0'); $('#block-title').textContent = label;
  $('#block-description').textContent = stations[i] ? '地铁站已接入线网。站点周边可达性会吸引新的居民和就业。' : roads[i] ? '道路已接入街网；相邻分区可获得更高开发容量。' : '街区发展受道路接入、就业可达性与周边绿地影响。';
  $('#block-pop').textContent = num(d.res); $('#block-jobs').textContent = num(d.jobs); $('#block-value').textContent = Math.round(d.value); $('#block-traffic').textContent = Math.round(Math.min(100, d.traffic * 2)) + '%';
}
function updateUI(force = false) {
  const now = performance.now(); if (!force && now - state.lastUi < 250) return; state.lastUi = now;
  $('#date-label').textContent = `${state.year}年 ${state.month}月`;
  $('#top-pop').textContent = num(state.population); $('#top-cash').textContent = money(state.cash); $('#top-share').textContent = Math.round(state.share * 100) + '%';
  $('#happiness').innerHTML = `${Math.round(state.happiness)} <small>/ 100</small>`; $('#happiness-meter').style.width = state.happiness + '%';
  $('#congestion').textContent = Math.round(state.congestion * 100) + '%'; $('#congestion-meter').style.width = Math.round(state.congestion * 100) + '%';
  $('#commute-count').textContent = num(state.commute || 0) + ' 人次'; $('#monthly-net').textContent = money(state.net);
  $('#solver-ms').textContent = state.solves ? state.lastSolveMs.toFixed(2) + ' ms' : '待求解'; $('#solver-count').textContent = state.solves + ' 次';
  $('#footer-status').textContent = `${state.speed || 0}× · ${state.paused ? '已暂停' : '模拟运行'}`;
  $('#pause-button').textContent = state.paused ? '▶' : 'Ⅱ'; $('#pause-button').setAttribute('aria-label', state.paused ? '继续' : '暂停');
  document.querySelectorAll('.speed').forEach(b => b.classList.toggle('active', Number(b.dataset.speed) === state.speed));
  updateSelected();
}
function setTool(tool) {
  state.tool = tool; state.stationPick = -1;
  document.querySelectorAll('.tool').forEach(b => b.classList.toggle('active', b.dataset.tool === tool));
  const hints = { select: '点击街区查看信息', res: '点击陆地街区规划住宅', com: '点击陆地街区规划商业', ind: '点击陆地街区规划产业', park: '点击陆地街区规划公园', road: '按住拖动连续铺设道路', station: '点击路口建站，再点下一站连线' };
  $('#tool-hint').textContent = hints[tool] || '';
  canvas.style.cursor = tool === 'select' ? 'default' : 'crosshair';
}
function notify(text) { const el = $('#toast'); el.textContent = text; el.classList.add('show'); clearTimeout(state.toastTimer); state.toastTimer = setTimeout(() => el.classList.remove('show'), 1800); }
function scheduleLoop() {
  if (state.loopQueued) return; state.loopQueued = true;
  requestAnimationFrame((t) => { state.loopQueued = false; loop(t); });
}
function loop(now) {
  const elapsed = state.lastTime ? Math.min(0.25, (now - state.lastTime) / 1000) : 0; state.lastTime = now;
  updateSim(elapsed); updateUI();
  if (state.dirty) draw();
  if (state.speed > 0) {
    const interval = state.eco ? (state.speed >= 24 ? 125 : state.speed >= 8 ? 70 : state.speed >= 3 ? 45 : 34) : 34;
    setTimeout(scheduleLoop, interval);
  } else if (state.dirty || state.changedSinceRender) setTimeout(scheduleLoop, 250);
}

document.querySelectorAll('.tool').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
document.querySelectorAll('.speed').forEach((b) => b.addEventListener('click', () => {
  state.speed = Number(b.dataset.speed); state.paused = state.speed === 0; state.lastTime = performance.now(); updateUI(true); scheduleLoop();
}));
$('#pause-button').addEventListener('click', () => { state.paused = !state.paused; state.speed = state.paused ? 0 : (state.speed || 1); updateUI(true); scheduleLoop(); });
$('#eco-mode').addEventListener('change', (e) => { state.eco = e.target.checked; notify(state.eco ? '快进节能绘制已开启' : '地图将以标准频率刷新'); });
$('#clear-tool').addEventListener('click', undo);
$('#clear-selection').addEventListener('click', () => { state.selected = -1; updateSelected(); state.dirty = true; scheduleLoop(); });
$('#reset-view').addEventListener('click', () => { resize(); notify('已复位地图视图'); });
$('#legend-button').addEventListener('click', () => $('#legend-card').classList.toggle('open'));
$('#close-legend').addEventListener('click', () => $('#legend-card').classList.remove('open'));
$('#help-button').addEventListener('click', () => $('#help-dialog').showModal());
$('#city-map').addEventListener('pointerdown', onPointerDown); $('#city-map').addEventListener('pointermove', onPointerMove);
$('#city-map').addEventListener('pointerup', onPointerUp); $('#city-map').addEventListener('pointercancel', onPointerUp);
window.addEventListener('resize', resize, { passive: true });
window.addEventListener('keydown', (e) => {
  const map = { v: 'select', '1': 'res', '2': 'com', '3': 'ind', '4': 'park', '5': 'road', '6': 'station' };
  if (map[e.key.toLowerCase()]) { setTool(map[e.key.toLowerCase()]); updateUI(true); }
  if (e.code === 'Space' && !e.repeat) { e.preventDefault(); $('#pause-button').click(); }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); undo(); }
});

seedCity(); solveTraffic(); state.solves = 1; updateUI(true); resize(); setTool('select'); scheduleLoop();
