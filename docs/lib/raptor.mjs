// raptor.mjs — RAPTOR(Round-bAsed Public Transit Optimized Router) 최단시간 경로 탐색
// Delling, Pajor, Werneck (2012). 시뮬레이터에 내장된 실제 운행(trip)별 정류장 통과 시각을 그대로 사용합니다.
//
//  · 라운드 k = 버스를 k번 탄 경로. 라운드별 최단 도착시각을 구해 (도착시각, 환승횟수) 파레토 최적 경로를 돌려줍니다.
//  · 환승 도보(footpath): 서로 maxWalk(기본 300m) 이내의 정류장 사이를 직선거리 / 도보속도(기본 4.5km/h)로 이동.
//  · 버스 갈아탈 때는 최소 환승 여유 시간(기본 2분)을 둡니다(첫 승차에는 적용 안 함).
//  · 운행표에 정차 시간 개념이 없어 도착=출발 시각으로 봅니다.
const INF = 1e18;
const R_EARTH = 6371008.8;
const rad = (d) => (d * Math.PI) / 180;
function dist(lat1, lon1, lat2, lon2) {
  const dLat = rad(lat2 - lat1), dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(a));
}

/**
 * 요일 유형별 RAPTOR 색인 생성.
 * @param {{stops:Array, routes:Array, timetables:Object}} data  stops.json / routes.json / 전체 시간표
 * @param {'weekday'|'weekend'|'all'} day
 * @param {number} maxWalkIndex  환승 도보 이웃 사전계산 반경(m)
 */
export function buildRaptorIndex(data, day, maxWalkIndex = 500) {
  const runs = (t) => day === 'all' || (day === 'weekday' ? t.d !== 1 : t.d !== 0);
  const patterns = [];
  const idOf = new Map(); // stop id → 색인
  const stopIds = [];
  const ensure = (id) => { let i = idOf.get(id); if (i === undefined) { i = stopIds.length; idOf.set(id, i); stopIds.push(id); } return i; };
  for (const r of data.routes) {
    const tt = data.timetables[r.id];
    if (!tt) continue;
    for (const p of r.patterns) {
      const trips = (tt[p.i] || []).filter(runs).map((t) => ({ t: Float64Array.from(t.t), d: t.d }));
      if (!trips.length) continue;
      trips.sort((a, b) => a.t[0] - b.t[0]);
      patterns.push({ route: r.id, pi: p.i, stops: Int32Array.from(p.stops.map(ensure)), trips });
    }
  }
  const n = stopIds.length;
  const byId = new Map(data.stops.map((s) => [s.id, s]));
  const lat = new Float64Array(n), lon = new Float64Array(n);
  stopIds.forEach((id, i) => { const s = byId.get(id); lat[i] = s.lat; lon[i] = s.lon; });
  // 정류장 → (패턴, 위치)
  const tmp = Array.from({ length: n }, () => []);
  patterns.forEach((p, pi) => p.stops.forEach((s, pos) => tmp[s].push(pi, pos)));
  const atStop = tmp.map((a) => Int32Array.from(a));
  // 도보 이웃 (격자)
  const cellLat = 0.0046, cellLon = 0.0055; // ≈ 510m × 510m
  const grid = new Map();
  const key = (a, b) => a * 100000 + b;
  for (let i = 0; i < n; i++) { const k = key(Math.floor(lat[i] / cellLat), Math.floor(lon[i] / cellLon)); let a = grid.get(k); if (!a) grid.set(k, (a = [])); a.push(i); }
  const wTo = new Array(n), wDist = new Array(n);
  for (let i = 0; i < n; i++) {
    const cy = Math.floor(lat[i] / cellLat), cx = Math.floor(lon[i] / cellLon), found = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const j of grid.get(key(cy + dy, cx + dx)) || []) {
      if (j === i) continue;
      const d = dist(lat[i], lon[i], lat[j], lon[j]);
      if (d <= maxWalkIndex) found.push([j, d]);
    }
    found.sort((a, b) => a[1] - b[1]);
    wTo[i] = Int32Array.from(found.map((f) => f[0])); wDist[i] = Float32Array.from(found.map((f) => f[1]));
  }
  return { day, n, stopIds, idOf, lat, lon, patterns, atStop, wTo, wDist };
}

/**
 * RAPTOR 1회 실행.
 * @param {object} idx buildRaptorIndex 결과
 * @param {{sources:Array<{stop:number,time:number}>, targets:Array<{stop:number,egress:number}>, maxTransfers?:number, buffer?:number, walkSpeed?:number, maxWalk?:number}} q
 *   sources: 출발 정류장 색인과 그 정류장에 도착(=출발 준비)하는 시각(분). targets: 도착 정류장과 최종 도보 시간(분).
 * @returns 라운드별 파레토 경로 [{rounds, arrival, legs}] (legs: {type:'trip'|'walk', ...})
 */
export function raptor(idx, q) {
  const { n, patterns, atStop, wTo, wDist } = idx;
  const K = (q.maxTransfers ?? 3) + 1;
  const buffer = q.buffer ?? 2, speed = q.walkSpeed ?? 75, maxWalk = q.maxWalk ?? 300; // 75 m/분 = 4.5 km/h
  const tau = [new Float64Array(n).fill(INF)];
  const wF = [new Int32Array(n)], kind = [new Int8Array(n)], pA = [new Int32Array(n)], pB = [new Int32Array(n)], pC = [new Int32Array(n)], pD = [new Int32Array(n)];
  const best = new Float64Array(n).fill(INF);      // 어떤 방법이든 지금까지 최단 도착
  const bestTrip = new Float64Array(n).fill(INF);  // 버스로 도착한 최단 시각(도보 환승 출발점 판단용)
  const tripArr = [new Float64Array(n).fill(INF)];
  const egress = new Float64Array(n).fill(INF);
  for (const t of q.targets) egress[t.stop] = Math.min(egress[t.stop], t.egress);
  let bestDest = INF;
  const touchDest = (s, arr) => { if (egress[s] < INF && arr + egress[s] < bestDest) bestDest = arr + egress[s]; };

  let marked = [];
  const markFlag = new Uint8Array(n);
  for (const s of q.sources) if (s.time < tau[0][s.stop]) { tau[0][s.stop] = s.time; best[s.stop] = s.time; if (!markFlag[s.stop]) { markFlag[s.stop] = 1; marked.push(s.stop); } touchDest(s.stop, s.time); }
  const srcSet = new Set(q.sources.map((s) => s.stop));
  const relaxWalk = (list, k) => {
    const out = [];
    const snap = list.map((s) => (k === 0 ? tau[0][s] : tripArr[k][s])); // 버스로 도착한 시각에서만 걷는다(연속 도보 금지)
    for (let li = 0; li < list.length; li++) {
      const s = list[li], arr = snap[li];
      const to = wTo[s], d = wDist[s];
      for (let j = 0; j < to.length; j++) {
        if (d[j] > maxWalk) break; // 가까운 순 정렬
        const m = to[j], a = arr + d[j] / speed;
        if (a < best[m] && a < bestDest) {
          tau[k][m] = a; best[m] = a; kind[k][m] = 2; wF[k][m] = s; touchDest(m, a); // 도보 정보는 별도 배열(버스 도착 정보를 덮어쓰지 않음)
          if (!markFlag[m]) { markFlag[m] = 1; out.push(m); }
        }
      }
    }
    return out;
  };
  marked = marked.concat(relaxWalk(marked.slice(), 0));

  const results = [];
  let prevBest = INF;
  const record = (k) => {
    let bs = -1, ba = INF;
    for (let s = 0; s < n; s++) if (egress[s] < INF && tau[k][s] < INF && tau[k][s] + egress[s] < ba) { ba = tau[k][s] + egress[s]; bs = s; }
    if (bs >= 0 && ba < prevBest - 1e-9) { prevBest = ba; results.push({ rounds: k, arrival: ba, stop: bs }); }
  };
  if (srcSet.size) record(0); // 도보만으로 도착(출발=도착 정류장 근처)하는 경우

  for (let k = 1; k <= K; k++) {
    tau.push(Float64Array.from(tau[k - 1])); tripArr.push(new Float64Array(n).fill(INF));
    kind.push(new Int8Array(n)); wF.push(new Int32Array(n)); pA.push(new Int32Array(n)); pB.push(new Int32Array(n)); pC.push(new Int32Array(n)); pD.push(new Int32Array(n));
    const Q = new Map();
    for (const s of marked) { markFlag[s] = 0; const a = atStop[s]; for (let j = 0; j < a.length; j += 2) { const p = a[j], pos = a[j + 1]; const cur = Q.get(p); if (cur === undefined || pos < cur) Q.set(p, pos); } }
    const newly = [], tripList = [];
    const tk = tau[k], tp = tau[k - 1];
    for (const [pi, startPos] of Q) {
      const pat = patterns[pi], L = pat.stops.length, trips = pat.trips;
      let cur = -1, boardPos = -1;
      for (let i = startPos; i < L; i++) {
        const s = pat.stops[i];
        if (cur >= 0) {
          const arr = trips[cur].t[i];
          if (arr < bestTrip[s] && arr < bestDest) {
            bestTrip[s] = arr; tripArr[k][s] = arr; pA[k][s] = pi; pB[k][s] = cur; pC[k][s] = boardPos; pD[k][s] = i; tripList.push(s);
            if (arr < best[s]) { tk[s] = arr; best[s] = arr; kind[k][s] = 1; touchDest(s, arr); if (!markFlag[s]) { markFlag[s] = 1; newly.push(s); } }
          }
        }
        const prev = tp[s];
        if (prev < INF) {
          const thr = prev + (k > 1 ? buffer : 0);
          let cand = -1, ct = INF;
          for (let m = 0; m < trips.length; m++) { const tt = trips[m].t[i]; if (tt >= thr && tt < ct) { ct = tt; cand = m; } }
          if (cand >= 0 && cand !== cur && (cur < 0 || ct < trips[cur].t[i])) { cur = cand; boardPos = i; }
        }
      }
    }
    const walked = relaxWalk([...new Set(tripList)], k);
    marked = newly.concat(walked);
    record(k);
    if (!marked.length) break;
  }

  // 경로 복원
  const build = (r) => {
    const legs = [];
    let s = r.stop, k = r.rounds, viaTrip = false; // viaTrip: 도보로 덮이기 전의 '버스 도착' 정보를 따라간다
    for (;;) {
      if (!viaTrip) while (k > 0 && kind[k][s] === 0) k--;
      if (viaTrip || kind[k][s] === 1) {
        if (k === 0) break;
        const pat = patterns[pA[k][s]], trip = pat.trips[pB[k][s]], bp = pC[k][s], ap = pD[k][s];
        legs.push({ type: 'trip', route: pat.route, pattern: pat.pi, tripIndex: pB[k][s], board: pat.stops[bp], boardPos: bp, boardTime: trip.t[bp], alight: s, alightPos: ap, alightTime: trip.t[ap], tripD: trip.d });
        s = pat.stops[bp]; k--; viaTrip = false;
      } else if (kind[k][s] === 2) {
        const from = wF[k][s];
        legs.push({ type: 'walk', from, to: s, meters: Math.round(dist(idx.lat[from], idx.lon[from], idx.lat[s], idx.lon[s])) });
        s = from; viaTrip = k > 0;
      } else break; // 출발 정류장
    }
    legs.reverse();
    return { rounds: r.rounds, arrival: r.arrival, origin: s, destStop: r.stop, egress: egress[r.stop], legs };
  };
  return results.map(build);
}
