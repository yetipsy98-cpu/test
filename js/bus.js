'use strict';
(function (CM) {
  const Bus = {};
  CM.Bus = Bus;

  function nearestNode(city, x, y) {
    const road = city.car, pts = city.vx;
    let best = -1, bd = 2.25;
    for (let n = 0; n < road.nodeVert.length; n++) {
      const v = road.nodeVert[n], d = Math.hypot(city.vx[v] - x, city.vy[v] - y);
      if (d < bd) { bd = d; best = n; }
    }
    return best;
  }
  function pathBetween(city, start, goal) {
    const G = city.car, N = G.nN;
    if (!G || start < 0 || goal < 0) return null;
    const dist = new Float64Array(N); dist.fill(Infinity); dist[start] = 0;
    const prevNode = new Int32Array(N).fill(-1), prevArc = new Int32Array(N).fill(-1), seen = new Uint8Array(N);
    // Simple binary heap keeps route planning proportional to the road graph, not map area.
    const heap = [];
    function push(d, n) { let i = heap.length; heap.push([d, n]); while (i) { const p = (i - 1) >> 1; if (heap[p][0] <= d) break; heap[i] = heap[p]; i = p; } heap[i] = [d, n]; }
    function pop() { const out = heap[0], last = heap.pop(); if (heap.length) { let i = 0; while (true) { let c = i * 2 + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1][0] < heap[c][0]) c++; if (heap[c][0] >= last[0]) break; heap[i] = heap[c]; i = c; } heap[i] = last; } return out; }
    push(0, start);
    while (heap.length) {
      const cur = pop(), d = cur[0], n = cur[1];
      if (seen[n] || d !== dist[n]) continue;
      if (n === goal) break;
      seen[n] = 1;
      for (let k = G.outStart[n]; k < G.outStart[n + 1]; k++) {
        const a = G.outArc[k], to = G.arcTo[a], nd = d + G.arcLen[a];
        if (nd < dist[to]) { dist[to] = nd; prevNode[to] = n; prevArc[to] = a; push(nd, to); }
      }
    }
    if (!Number.isFinite(dist[goal])) return null;
    const arcs = []; for (let n = goal; n !== start; n = prevNode[n]) { if (prevArc[n] < 0) return null; arcs.push(prevArc[n]); }
    arcs.reverse();
    const points = [];
    for (const a of arcs) {
      const L = G.links[a >> 1], forward = (a & 1) === 0, p = L.pts;
      if (forward) for (let k = 0; k < p.length; k++) { const q = p[k]; if (!points.length || Math.hypot(q[0] - points[points.length - 1][0], q[1] - points[points.length - 1][1]) > 0.002) points.push(q.slice()); }
      else for (let k = p.length - 1; k >= 0; k--) { const q = p[k]; if (!points.length || Math.hypot(q[0] - points[points.length - 1][0], q[1] - points[points.length - 1][1]) > 0.002) points.push(q.slice()); }
    }
    return points;
  }
  Bus.make = function (g, stops, buses, interval, fare, stageOnly) {
    const city = g.city;
    if (!g.econ.isFree()) return { error: '公交自由建造目前只在沙盒模式开放' };
    if (stops.length < 2) return { error: '至少需要两个站点，并确保站点接入道路' };
    city.updateStreets(); city.buildGraphs();
    if (!city.car) return { error: '城市道路图尚未准备好' };
    const nodes = stops.map(p => nearestNode(city, p[0], p[1]));
    if (nodes.some(n => n < 0)) return { error: '有站点没有接入道路，请把站点放在道路附近' };
    let pts = [];
    for (let k = 0; k < nodes.length; k++) {
      const part = pathBetween(city, nodes[k], nodes[(k + 1) % nodes.length]);
      if (!part) return { error: '站点之间没有连通道路，请先把道路接起来' };
      for (const p of part) if (!pts.length || Math.hypot(p[0] - pts[pts.length - 1][0], p[1] - pts[pts.length - 1][1]) > 0.002) pts.push(p);
    }
    if (pts.length < 2) return { error: '公交路线太短' };
    const count = stageOnly && g.draft ? g.draft.busRoutes.length : (g.busRoutes || []).length;
    const route = { id: 'bus_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: '公交 ' + (count + 1) + '号线',
      stops: stops.map(p => [p[0], p[1]]), pts: pts, buses: Math.max(1, Math.min(30, buses | 0)), interval: Math.max(2, Math.min(60, interval | 0)), fare: Math.max(0, Number(fare) || CFG.fareDefault.flat) };
    if (!stageOnly) { g.busRoutes ||= []; g.busRoutes.push(route); g.touch(); }
    return { route: route };
  };

  function routeLengthKm(route) {
    if (Number.isFinite(route.lengthKm)) return route.lengthKm;
    let m = 0; for (let i = 1; i < route.pts.length; i++) m += Math.hypot(route.pts[i][0] - route.pts[i - 1][0], route.pts[i][1] - route.pts[i - 1][1]) * CM.CFG.CELL_M;
    return route.lengthKm = m / 1000;
  }
  function refreshCatchment(city, route, year) {
    if (route.catchYear === year && Number.isFinite(route.catchPop)) return;
    const W = city.W, radius2 = 2.25, stops = route.stops || [];
    let pop = 0, jobs = 0;
    for (let c = 0; c < city.N; c++) {
      const p = city.pop[c] || 0, j = city.jobs[c] || 0; if (!(p + j)) continue;
      const x = c % W + 0.5, y = (c / W | 0) + 0.5;
      let d2 = Infinity;
      for (const s of stops) { const dx = x - s[0], dy = y - s[1], q = dx * dx + dy * dy; if (q < d2) d2 = q; }
      if (d2 <= radius2) { pop += p; jobs += j; }
    }
    route.catchPop = pop; route.catchJobs = jobs; route.catchYear = year;
  }
  Bus.daily = function (g, dt) {
    const city = g.city, daily = g.model && g.model.dailyFor(dt), serviceHours = CM.CFG.serviceHours || 18;
    let riders = 0, rev = 0, ops = 0;
    const routes = [];
    for (const r of g.busRoutes || []) {
      if (!r.pts || r.pts.length < 2) continue;
      refreshCatchment(city, r, g.clock.y);
      const lengthKm = routeLengthKm(r), buses = Math.max(1, r.buses | 0), desired = Math.max(2, r.interval | 0);
      const cycleMin = Math.max(1, lengthKm * 6), headway = Math.max(desired, cycleMin / buses);
      const departures = 2 * serviceHours * 60 / headway, capacity = departures * 55;
      const metroShare = daily && Number.isFinite(daily.metroShare) ? daily.metroShare : 0;
      const weekend = dt === 'we' ? 0.62 : 1;
      const demand = (r.catchPop * 0.075 + r.catchJobs * 0.045) * weekend * (1 - 0.32 * metroShare);
      const pax = Math.min(capacity, demand), fare = Number(r.fare) || CM.CFG.fareDefault.flat;
      const km = departures * lengthKm, perKm = (CM.CFG.ops.carKmCost || 0.0009) * 20000;
      const income = pax * fare, cost = km * perKm;
      riders += pax; rev += income; ops += cost;
      routes.push({ id: r.id, riders: pax, capacity: capacity, income: income, cost: cost, net: income - cost, lengthKm: lengthKm, headway: headway, busKm: km });
    }
    return { riders: riders, rev: rev, ops: ops, net: rev - ops, routes: routes };
  };
  Bus.draw = function (ctx, R, g) {
    const routes = g && g.busRoutes || [], planned = g && g.draft ? (g.draft.busRoutes || []).slice(g.draft.busBaseCount || 0) : [];
    if ((!routes.length && !planned.length) || R.layerFade > 0.35) return;
    for (const route of routes) {
      const pts = route.pts; if (!pts || pts.length < 2) continue;
      ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = route.color || '#e67e22'; ctx.globalAlpha = 0.9; ctx.lineWidth = Math.max(2, Math.min(5, R.z * 0.18));
      let q = R.P(pts[0][0], pts[0][1], 0); ctx.beginPath(); ctx.moveTo(q.x, q.y);
      for (let i = 1; i < pts.length; i++) { q = R.P(pts[i][0], pts[i][1], 0); ctx.lineTo(q.x, q.y); } ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.strokeStyle = route.color || '#e67e22'; ctx.lineWidth = 2;
      for (const stop of route.stops || []) { q = R.P(stop[0], stop[1], 0); ctx.beginPath(); ctx.arc(q.x, q.y, 5.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
      const cum = route.cum || (route.cum = [0]); if (cum.length !== pts.length) { cum.length = 1; cum[0] = 0; for (let i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]); }
      const total = cum[cum.length - 1] || 1, count = Math.max(1, Math.min(30, route.buses | 0)), phase = (R.time * (g.speed || 0) * 0.018 * (10 / Math.max(2, route.interval || 10))) % total;
      for (let b = 0; b < count; b++) {
        const d = (phase + total * b / count) % total; let i = 1; while (i < cum.length - 1 && cum[i] < d) i++;
        const f = (d - cum[i - 1]) / Math.max(0.001, cum[i] - cum[i - 1]), x = pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f, y = pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f, s = R.P(x, y, 0);
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(s.x, s.y, 5.2, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = route.color || '#e67e22'; ctx.beginPath(); ctx.arc(s.x, s.y, 3.5, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
    // 建设草案中的公交路线只显示规划线和站点，确认建设后才变成运营线路并显示车辆。
    for (const route of planned) {
      const pts = route.pts; if (!pts || pts.length < 2) continue;
      ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(255,255,255,.96)'; ctx.lineWidth = Math.max(5, Math.min(9, R.z * 0.28));
      let q = R.P(pts[0][0], pts[0][1], 0); ctx.beginPath(); ctx.moveTo(q.x, q.y);
      for (let i = 1; i < pts.length; i++) { q = R.P(pts[i][0], pts[i][1], 0); ctx.lineTo(q.x, q.y); } ctx.stroke();
      ctx.strokeStyle = '#e67e22'; ctx.lineWidth = Math.max(3, Math.min(6, R.z * 0.19)); ctx.setLineDash([9, 6]); ctx.lineDashOffset = -R.time * 15;
      q = R.P(pts[0][0], pts[0][1], 0); ctx.beginPath(); ctx.moveTo(q.x, q.y);
      for (let i = 1; i < pts.length; i++) { q = R.P(pts[i][0], pts[i][1], 0); ctx.lineTo(q.x, q.y); } ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = '#fff'; ctx.strokeStyle = '#d96c1f'; ctx.lineWidth = 2;
      for (const stop of route.stops || []) { q = R.P(stop[0], stop[1], 0); ctx.beginPath(); ctx.arc(q.x, q.y, 5.2, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); }
      ctx.restore();
    }
  };
})(window.CM);
