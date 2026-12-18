// jeju-bus.mjs — 제주 버스 노선 질의 라이브러리 (순수 ES 모듈, 빌드·의존성 없음)
//
// 같은 코드를 세 곳에서 씁니다.
//   · 브라우저(<script type="module"> / 빌드된 jeju-bus.js 전역 JejuBus)
//   · Cloudflare Worker(MCP Streamable HTTP)  ·  Node stdio MCP 서버
//
// 데이터는 scripts/extract.mjs 가 시뮬레이션 HTML에서 뽑은 JSON입니다. 없는 값은 만들지 않습니다.
// (요금, 실시간 도착정보, 공식 배차간격 원자료는 HTML에 없으므로 제공하지 않습니다.)

import { buildRaptorIndex, raptor } from './raptor.mjs';
import { looksLikeAddress } from './geocode.mjs';

/** 데이터 안내 문구: 운행표 데이터의 출처와 실시간(TAGO) 정보의 관계 */
const DATA_NOTICE = '노선·정류장·운행표 데이터는 제주 버스 시뮬레이터 HTML에 내장된 값을 옮긴 것으로, 공식 시간표가 아닙니다. 실시간 도착 예정과 버스 위치는 국토교통부 TAGO API로 제공하며(get_realtime_arrivals, get_route_arrivals_near_place, get_bus_locations), 운행표와 실시간 정보가 다르면 TAGO 실시간 정보가 우선입니다.';

// ───────────────────────── 데이터 로더 ─────────────────────────
/** 번들(전역 JEJU_BUS_DATA 또는 객체)에서 읽는 로더 */
export function bundleLoader(bundle) {
  return async (name) => {
    if (name.startsWith('timetable/')) {
      const v = bundle.timetables?.[name.slice(10)];
      if (!v) throw new Error('시간표 없음: ' + name);
      return v;
    }
    const v = bundle[name];
    if (v === undefined) throw new Error('데이터 없음: ' + name);
    return v;
  };
}
/** baseUrl(예: https://<owner>.github.io/jeju-bus-mcp/data/) 아래 JSON을 fetch 하는 로더 */
export function urlLoader(baseUrl, fetchImpl) {
  const base = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
  return async (name) => {
    const f = fetchImpl || globalThis.fetch;
    const res = await f(base + name + '.json');
    if (!res.ok) throw new Error(`데이터를 불러오지 못했습니다 (${res.status}): ${base}${name}.json`);
    return res.json();
  };
}

// ───────────────────────── 유틸 ─────────────────────────
const norm = (s) => String(s ?? '').toLowerCase().replace(/[\s·\-_.,/]+/g, '');
const coreName = (s) => norm(String(s).replace(/\([^)]*\)|\[[^\]]*\]/g, '')).replace(/\d+$/, ''); // 괄호·[방면] 제거, 끝 숫자(승강장 번호) 제거
const toRad = (d) => (d * Math.PI) / 180;
export function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371008.8, dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
/** 분(자정 기준) → "HH:MM" (1440 이상은 "익일 HH:MM") */
export function fmtTime(m) {
  const r = Math.round(m);
  const hh = Math.floor(r / 60) % 24, mm = r % 60;
  return (r >= 1440 ? '익일 ' : '') + String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}
export function parseTime(s) {
  if (typeof s === 'number') return s;
  if (!s) return null;
  const m = String(s).match(/^(\d{1,2}):(\d{2})$/);
  return m ? +m[1] * 60 + +m[2] : null;
}
const median = (a) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); const n = b.length; return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2; };
/** 오늘의 요일 유형(Asia/Seoul). 공휴일 정보는 데이터에 없으므로 토·일만 주말로 봅니다. */
export function todayDayType(now = new Date()) {
  const wd = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', weekday: 'short' }).format(now);
  return wd === 'Sat' || wd === 'Sun' ? 'weekend' : 'weekday';
}
function normDay(day) {
  if (!day) return todayDayType();
  const d = String(day).toLowerCase();
  if (['weekday', '평일', '주중', 'wd'].includes(d)) return 'weekday';
  if (['weekend', '주말', '휴일', '공휴일', '토요일', '일요일', 'we'].includes(d)) return 'weekend';
  if (['all', '전체', '모두'].includes(d)) return 'all';
  return todayDayType();
}
const DAY_KO = { weekday: '평일', weekend: '주말·공휴일', all: '전체(평일+주말)' };
/** 지금 시각(Asia/Seoul): 자정 이후 분 + 요일 유형 */
export function nowSeoul(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(now).map((x) => [x.type, x.value]));
  return { minutes: +p.hour * 60 + +p.minute, day: p.weekday === 'Sat' || p.weekday === 'Sun' ? 'weekend' : 'weekday' };
}
const runsOn = (trip, day) => day === 'all' || (day === 'weekday' ? trip.d !== 1 : trip.d !== 0);

// ───────────────────────── 본체 ─────────────────────────
/**
 * @param {object} opts  { loader } 또는 { data } 또는 { baseUrl } — 아무것도 없으면 전역 JEJU_BUS_DATA, 그다음 이 모듈 옆 ../data/
 */
export function createBus(opts = {}) {
  let loader = opts.loader;
  if (!loader && opts.data) loader = bundleLoader(opts.data);
  if (!loader && opts.baseUrl) loader = urlLoader(opts.baseUrl, opts.fetch);
  if (!loader && globalThis.JEJU_BUS_DATA) loader = bundleLoader(globalThis.JEJU_BUS_DATA);
  if (!loader) {
    let base = null;
    try { base = new URL('../data/', import.meta.url).href; } catch { /* 클래식 스크립트 */ }
    if (!base) throw new Error('데이터 위치를 알 수 없습니다. createBus({baseUrl}) 또는 jeju-bus-data.js 를 먼저 불러오세요.');
    loader = urlLoader(base, opts.fetch);
  }

  const cache = new Map();
  const load = (name) => {
    if (!cache.has(name)) cache.set(name, loader(name).catch((e) => { cache.delete(name); throw e; }));
    return cache.get(name);
  };

  let S = null; // 색인
  let readyP = null;
  function ready() {
    if (!readyP) readyP = (async () => {
      const [meta, stops, routes] = await Promise.all([load('meta'), load('stops'), load('routes')]);
      const stopById = new Map();
      for (const s of stops) { s._n = norm(s.name); s._c = coreName(s.name); stopById.set(s.id, s); }
      const routeById = new Map();
      const atStop = new Map(); // stopId → [{route, pi, idx}]
      for (const r of routes) {
        routeById.set(r.id, r);
        for (const p of r.patterns) {
          p.from = stopById.get(p.stops[0])?.name; p.to = stopById.get(p.stops.at(-1))?.name;
          p.stops.forEach((id, idx) => {
            let a = atStop.get(id); if (!a) atStop.set(id, (a = []));
            a.push({ route: r, pi: p.i, idx });
          });
        }
      }
      const routeCount = new Map();
      for (const [id, a] of atStop) routeCount.set(id, new Set(a.map((x) => x.route.id)).size);
      S = { meta, stops, routes, stopById, routeById, atStop, routeCount };
    })();
    return readyP;
  }

  // ── 정류장 찾기 ──
  function scoreStop(s, nq) {
    if (s._n === nq || s._c === nq) return 100;
    if (s._c.startsWith(nq) || s._n.startsWith(nq)) return 80;
    if (s._n.includes(nq)) return 70;
    return 0;
  }
  function isSubseq(q, t) { let i = 0; for (const c of t) if (c === q[i] && ++i === q.length) return true; return false; }

  /** 이름(부분·오타 허용 한글)으로 정류장 후보를 점수순으로 반환 */
  async function matchStops(query, { includeUnserved = false, limit = 30 } = {}) {
    await ready();
    const raw = String(query ?? '').trim();
    if (/^\d{9}$/.test(raw)) { const s = S.stopById.get(+raw); return s ? [{ stop: s, score: 100 }] : []; }
    const ALIAS = { 공항: '제주국제공항', 제주공항: '제주국제공항' }; // 질문 표현 → 정류장 이름 (자주 쓰는 약칭)
    let nq = norm(raw.replace(/(정류장|정류소|버스정류장)$/, ''));
    if (ALIAS[nq]) nq = norm(ALIAS[nq]);
    if (!nq) return [];
    const pool = includeUnserved ? S.stops : S.stops.filter((s) => s.served);
    let res = [];
    for (const s of pool) { const sc = scoreStop(s, nq); if (sc) res.push({ stop: s, score: sc }); }
    if (!res.length && nq.length >= 3) {
      for (const s of pool) if (isSubseq(nq, s._c) || isSubseq(nq, s._n)) res.push({ stop: s, score: 40 });
    }
    const rc = (x) => S.routeCount.get(x.stop.id) || 0;
    res.sort((a, b) => b.score - a.score || rc(b) - rc(a) || a.stop.name.length - b.stop.name.length);
    if (res.length) { // 같은 점수대 중 최상위 구간만 (노선 탐색용으로 쓸 때 잡음 줄이기)
      res._best = res[0].score;
    }
    return res.slice(0, limit);
  }
  const bestTier = (m) => (m.length ? m.filter((x) => x.score >= (m[0].score >= 95 ? 95 : m[0].score)) : []);
  const brief = (s) => ({ id: s.id, name: s.name, lat: s.lat, lon: s.lon, city: s.city, dong: s.dong });

  // ── 노선 찾기 ──
  function normRouteQuery(q) {
    return String(q ?? '').trim().replace(/\s+/g, '').replace(/(번|번노선|번버스|노선|버스)$/g, '').replace(/^no\.?/i, '');
  }
  async function resolveRoutes(q) {
    await ready();
    const id = normRouteQuery(q);
    if (!id) return [];
    const exact = S.routeById.get(id);
    if (exact) return [exact];
    const fam = S.routes.filter((r) => r.id.startsWith(id + '-'));
    if (fam.length) return fam;
    if (/^[\d-]+$/.test(id)) return [];
    const nq = norm(q);
    return S.routes.filter((r) => r.labels.some((l) => norm(l).includes(nq)));
  }
  const termOf = (p) => ({ from: p.from, to: p.to });
  function routeSummary(r) {
    return {
      id: r.id, type: r.type, labels: r.labels,
      operators: r.operators, drt: r.drt, ...(r.note ? { note: r.note } : {}),
      patternCount: r.patterns.length,
      mainPattern: { index: 0, label: r.patterns[0].label, ...termOf(r.patterns[0]), stopCount: r.patterns[0].stops.length },
    };
  }
  async function getTimetable(routeId) { return load('timetable/' + routeId); }

  // 패턴의 정류장(또는 첫 정류장) 출발 시각 목록
  function timesAt(trips, idx, day) {
    return trips.filter((t) => runsOn(t, day)).map((t) => t.t[idx]).sort((a, b) => a - b);
  }
  function gapStats(times) {
    if (times.length < 2) return null;
    const gaps = []; for (let i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]);
    return { avgGapMin: Math.round((gaps.reduce((a, b) => a + b, 0) / gaps.length) * 10) / 10, medianGapMin: Math.round(median(gaps) * 10) / 10, minGapMin: Math.round(Math.min(...gaps) * 10) / 10, maxGapMin: Math.round(Math.max(...gaps) * 10) / 10 };
  }


  // ── RAPTOR 최단시간 경로 ──
  const raptorIdx = new Map();
  async function getRaptorIndex(day) {
    await ready();
    if (!raptorIdx.has(day)) {
      const timetables = await load('timetables');
      raptorIdx.set(day, buildRaptorIndex({ stops: S.stops, routes: S.routes, timetables }, day));
    }
    return raptorIdx.get(day);
  }
  const COORD = /^\s*(-?\d{1,3}\.\d+)\s*[,\s]\s*(-?\d{1,3}\.\d+)\s*$/;
  // 주소처럼 보이고 정류장 이름과 맞지 않으면 지오코더로 좌표를 구합니다(지오코더가 설정된 경우).
  async function geocodeIfAddress(spec) {
    if (typeof spec !== 'string' || !looksLikeAddress(spec)) return null;
    const m = await matchStops(spec, { limit: 1 });
    if (m.length && m[0].score >= 80) return null; // 정류장 이름이 우선
    if (!api.geocoder) return { error: `'${spec}' 은(는) 주소로 보이지만, 이 환경에서는 주소를 좌표로 바꿀 수 없습니다(주소 변환은 서버에 카카오 REST API 키가 설정된 경우에만 됩니다). 정류장 이름이나 "위도,경도"로 입력하세요.` };
    const g = await api.geocoder.geocode(spec);
    if (!g.found) return { error: g.message };
    if (!g.inJeju) return { error: `'${spec}' 의 좌표(${g.lat}, ${g.lng})가 제주 지역 밖입니다.` };
    return { coord: { lat: g.lat, lng: g.lng }, geocoded: { input: spec, address: g.address || g.name, name: g.name, matchType: g.matchType, matchTypeKo: g.matchTypeKo, lat: g.lat, lng: g.lng } };
  }
  async function resolveEndpoint(spec, idx, accessMeters, speed) {
    let c = null, geocoded = null;
    const ga = await geocodeIfAddress(spec);
    if (ga?.error) return { label: String(spec), kind: 'address', stops: [], error: ga.error };
    if (ga) { spec = ga.coord; geocoded = ga.geocoded; }
    if (spec && typeof spec === 'object' && Number.isFinite(+spec.lat) && Number.isFinite(+(spec.lng ?? spec.lon))) c = { lat: +spec.lat, lng: +(spec.lng ?? spec.lon) };
    else if (typeof spec === 'string' && COORD.test(spec)) { const m = spec.match(COORD); c = { lat: +m[1], lng: +m[2] }; }
    if (c) {
      const res = [];
      for (let i = 0; i < idx.n; i++) { if (Math.abs(idx.lat[i] - c.lat) > 0.01 || Math.abs(idx.lon[i] - c.lng) > 0.012) continue; const d = haversine(c.lat, c.lng, idx.lat[i], idx.lon[i]); if (d <= accessMeters) res.push({ i, meters: Math.round(d), min: d / speed }); }
      res.sort((a, b) => a.meters - b.meters);
      return { label: geocoded ? `${geocoded.input} (주소→좌표 ${c.lat}, ${c.lng})` : `(${c.lat}, ${c.lng})`, kind: geocoded ? 'address' : 'coord', center: c, stops: res.slice(0, 12), ...(geocoded ? { geocoded } : {}) };
    }
    // 이름이 같거나 앞부분이 같은(≥80점) 정류장 중, 노선이 많이 서는 상위 6개 이름 묶음(같은 이름·끝 숫자만 다른 정류장은 한 묶음)
    const all = await matchStops(spec, { limit: 60 });
    const pool = all.length && all[0].score >= 80 ? all.filter((x) => x.score >= 80) : bestTier(all);
    const groups = new Map();
    for (const m of pool) { const g = m.stop._c.replace(/\d+$/, ''); const e = groups.get(g) || { w: 0, list: [] }; e.w += S.routeCount.get(m.stop.id) || 0; e.list.push(m); groups.set(g, e); }
    const ms = [...groups.values()].sort((a, b) => b.w - a.w).slice(0, 6).flatMap((e) => e.list);
    const stops = ms.map((m) => ({ i: idx.idOf.get(m.stop.id), meters: 0, min: 0, stop: m.stop })).filter((x) => x.i !== undefined);
    return { label: String(spec), kind: 'name', stops, matched: ms.map((m) => m.stop.name) };
  }
  function assemble(r, depart, from, to, speed) {
    const legs = []; let cur = depart, walkMin = 0, rideMin = 0, waitMin = 0;
    const sname = (i) => S.stopById.get(idxRef.stopIds[i]);
    const idxRef = r._idx;
    const src = from.stops.find((x) => x.i === r.origin);
    if (src && src.min > 0) { legs.push({ type: 'walk', kind: 'access', from: from.label, to: brief(sname(r.origin)), meters: src.meters, minutes: Math.round(src.min * 10) / 10, depart: fmtTime(cur), arrive: fmtTime(cur + src.min) }); cur += src.min; walkMin += src.min; }
    for (const l of r.legs) {
      if (l.type === 'walk') {
        const m = l.meters / speed;
        legs.push({ type: 'walk', kind: 'transfer', from: brief(sname(l.from)), to: brief(sname(l.to)), meters: l.meters, minutes: Math.round(m * 10) / 10, depart: fmtTime(cur), arrive: fmtTime(cur + m) });
        cur += m; walkMin += m;
      } else {
        const route = S.routeById.get(l.route), pat = route.patterns[l.pattern];
        const wait = Math.max(0, l.boardTime - cur), ride = l.alightTime - l.boardTime;
        legs.push({ type: 'trip', route: route.id, routeType: route.type, label: pat.label, direction: `${pat.from} → ${pat.to}`, boardStop: brief(sname(l.board)), boardTime: fmtTime(l.boardTime), alightStop: brief(sname(l.alight)), alightTime: fmtTime(l.alightTime), stops: l.alightPos - l.boardPos, waitMinutes: Math.round(wait), rideMinutes: Math.round(ride) });
        waitMin += wait; rideMin += ride; cur = l.alightTime;
      }
    }
    const dst = to.stops.find((x) => x.i === r.destStop);
    if (dst && dst.min > 0) { legs.push({ type: 'walk', kind: 'egress', from: brief(sname(r.destStop)), to: to.label, meters: dst.meters, minutes: Math.round(dst.min * 10) / 10, depart: fmtTime(cur), arrive: fmtTime(cur + dst.min) }); cur += dst.min; walkMin += dst.min; }
    const trips = legs.filter((x) => x.type === 'trip').length;
    const firstBoard = r.legs.find((l) => l.type === 'trip');
    return {
      departTime: fmtTime(depart), arriveTime: fmtTime(cur), durationMinutes: Math.round(cur - depart), transfers: Math.max(0, trips - 1), busCount: trips,
      rideMinutes: Math.round(rideMin), walkMinutes: Math.round(walkMin), waitMinutes: Math.round(waitMin), legs,
      _arrival: cur, _firstBoard: firstBoard ? firstBoard.boardTime : null, _key: firstBoard ? `${firstBoard.route}|${firstBoard.pattern}|${firstBoard.tripIndex}|${firstBoard.board}` : 'walk',
    };
  }

  // ─────────── 공개 API ───────────
  const api = {
    ready,
    async info() {
      await ready();
      const m = S.meta;
      return { 노선수: m.routeCount, 운행패턴수: m.patternCount, 운행횟수: m.tripCount, 정류장수: m.stopCount, 노선이_정차하는_정류장수: m.servedStopCount, 노선유형: m.routeTypes, 요일구분: m.dayTypes, 시간단위: m.timeUnit, 원본: m.generatedFrom, 시뮬레이터버전: m.simVersionHint, 안내: DATA_NOTICE };
    },

    /** 노선 검색: 번호(202), 번호 계열(202 → 202-1…), 표기명, 유형(간선 등), 정류장 이름 */
    async searchRoutes({ query, type, limit = 30 } = {}) {
      await ready();
      let list = [];
      let how = '';
      if (query) {
        list = await resolveRoutes(query);
        const id = normRouteQuery(query); // 번호 계열(202 → 202-1, 202-2 …)도 함께
        if (list.length === 1 && list[0].id === id) list = [list[0], ...S.routes.filter((r) => r.id.startsWith(id + '-'))];
        how = list.length ? '노선번호·표기명' : '';
        if (!list.length && !/^[\d-]+$/.test(id)) {
          const ms = bestTier(await matchStops(query, { limit: 20 }));
          const ids = new Set(); for (const m of ms) for (const o of S.atStop.get(m.stop.id) || []) ids.add(o.route.id);
          list = [...ids].map((id) => S.routeById.get(id));
          how = list.length ? '정류장 이름으로 찾은 경유 노선' : '';
        }
      } else list = S.routes;
      if (type) list = list.filter((r) => r.type === type);
      return { how, total: list.length, routes: list.slice(0, limit).map(routeSummary) };
    },

    /** 노선 상세(패턴별 기·종점, 첫차/막차, 운행횟수) */
    async getRoute({ route, day } = {}) {
      const rs = await resolveRoutes(route);
      if (!rs.length) return { found: false, message: `'${route}' 노선을 찾지 못했습니다.` };
      const d = normDay(day);
      const out = [];
      for (const r of rs.slice(0, 8)) {
        const tt = await getTimetable(r.id);
        const patterns = r.patterns.map((p) => {
          const times = timesAt(tt[p.i], 0, d);
          return { index: p.i, label: p.label, from: p.from, to: p.to, stopCount: p.stops.length, tripsPerDay: times.length, firstDeparture: times.length ? fmtTime(times[0]) : null, lastDeparture: times.length ? fmtTime(times.at(-1)) : null };
        });
        out.push({ ...routeSummary(r), day: d, patterns });
      }
      return { found: true, day: d, routes: out, ...(rs.length > 8 ? { truncated: rs.length } : {}) };
    },

    /** 노선의 정류장을 순서대로. pattern 을 생략하면 모든 패턴 */
    async listRouteStops({ route, pattern } = {}) {
      const rs = await resolveRoutes(route);
      if (!rs.length) return { found: false, message: `'${route}' 노선을 찾지 못했습니다.` };
      const r = rs[0];
      const pats = (pattern === undefined || pattern === null || pattern === '') ? r.patterns : r.patterns.filter((p) => p.i === +pattern);
      return {
        found: true, route: r.id, type: r.type, labels: r.labels, matchedRoutes: rs.map((x) => x.id),
        patterns: pats.map((p) => ({ index: p.i, label: p.label, from: p.from, to: p.to, stopCount: p.stops.length, stops: p.stops.map((id, n) => { const s = S.stopById.get(id); return { seq: n + 1, id, name: s.name, lat: s.lat, lon: s.lon }; }) })),
      };
    },

    async searchStops({ query, limit = 10, includeUnserved = false, includeDrt = false } = {}) {
      const ms = await matchStops(query, { includeUnserved, limit });
      const res = ms.slice(0, limit).map((m) => ({ ...brief(m.stop), score: m.score, routeCount: S.routeCount.get(m.stop.id) || 0, routes: [...new Set((S.atStop.get(m.stop.id) || []).map((o) => o.route.id))] }));
      let drt = [];
      if (includeDrt) {
        const nq = norm(query), d = await load('drt');
        drt = d.filter((x) => norm(x.name).includes(nq)).slice(0, limit);
      }
      return { query, count: res.length, stops: res, ...(includeDrt ? { drtStops: drt } : {}) };
    },

    /** 어떤 노선이 이 정류장에 서는가 */
    async routesAtStop({ stop, limit = 40 } = {}) {
      const ms = bestTier(await matchStops(stop, { limit: 30 }));
      if (!ms.length) return { found: false, message: `'${stop}' 정류장을 찾지 못했습니다.` };
      const byRoute = new Map();
      for (const m of ms) for (const o of S.atStop.get(m.stop.id) || []) {
        const p = o.route.patterns[o.pi];
        let e = byRoute.get(o.route.id);
        if (!e) byRoute.set(o.route.id, (e = { route: o.route.id, type: o.route.type, labels: o.route.labels, atStops: new Set(), toward: new Set() }));
        e.atStops.add(m.stop.name);
        if (o.idx < p.stops.length - 1) e.toward.add(p.to);
      }
      const routes = [...byRoute.values()].map((e) => ({ ...e, atStops: [...e.atStops], toward: [...e.toward] }));
      routes.sort((a, b) => a.route.localeCompare(b.route, 'en', { numeric: true }));
      return { found: true, matchedStops: ms.map((m) => brief(m.stop)), routeCount: routes.length, routes: routes.slice(0, limit), ...(routes.length > limit ? { truncated: routes.length } : {}) };
    },


    /** RAPTOR 최단시간 경로(파레토: 도착시각 vs 환승횟수) + 이후 출발 편 */
    async planTrip({ from, to, depart, day, maxTransfers = 3, maxWalkMeters = 300, accessMeters = 500, walkSpeedKmh = 4.5, transferBufferMin = 2, count = 2 } = {}) {
      const now = nowSeoul();
      const dayUsed = day ? normDay(day) : now.day;
      const dep = parseTime(depart) ?? now.minutes;
      const speed = (walkSpeedKmh * 1000) / 60; // m/분
      const idx = await getRaptorIndex(dayUsed);
      const F = await resolveEndpoint(from, idx, accessMeters, speed), T = await resolveEndpoint(to, idx, accessMeters, speed);
      if (F.error || T.error) return { found: false, message: F.error || T.error };
      if (!F.stops.length || !T.stops.length) return { found: false, message: `${!F.stops.length ? `출발지 '${from}'` : `도착지 '${to}'`}에 해당하는, 운행표에 있는 정류장을 찾지 못했습니다.` };
      const targets = T.stops.map((x) => ({ stop: x.i, egress: x.min }));
      const run = (t0) => raptor(idx, { sources: F.stops.map((x) => ({ stop: x.i, time: t0 + x.min })), targets, maxTransfers: Math.min(+maxTransfers, 6), buffer: +transferBufferMin, walkSpeed: speed, maxWalk: +maxWalkMeters })
        .map((r) => { r._idx = idx; return assemble(r, t0, F, T, speed); })
        .sort((a, b) => a._arrival - b._arrival || a.transfers - b.transfers);
      const clean = ({ _arrival, _firstBoard, _key, ...j }) => j;
      const first = run(dep).filter((j) => j.legs.length);
      const out = { found: first.length > 0, day: dayUsed, depart: fmtTime(dep), from: { query: F.label, stops: (F.matched || F.stops.map((x) => S.stopById.get(idx.stopIds[x.i]).name)).slice(0, 6) }, to: { query: T.label, stops: (T.matched || T.stops.map((x) => S.stopById.get(idx.stopIds[x.i]).name)).slice(0, 6) },
        settings: { maxTransfers: Math.min(+maxTransfers, 6), maxWalkMeters: +maxWalkMeters, walkSpeedKmh: +walkSpeedKmh, transferBufferMin: +transferBufferMin, accessMeters: F.kind === 'coord' || T.kind === 'coord' ? +accessMeters : undefined } };
      if (F.geocoded) out.from.geocoded = F.geocoded;
      if (T.geocoded) out.to.geocoded = T.geocoded;
      if (!first.length) { out.message = `${DAY_KO[dayUsed]} ${fmtTime(dep)} 이후 ${maxTransfers}회 이하 환승으로 갈 수 있는 경로를 찾지 못했습니다. (운행이 끝났거나, 데이터의 정류장이 이어지지 않을 수 있습니다)`; out.journeys = []; out.later = []; return out; }
      out.journeys = first.map(clean);
      // 이후 출발 편: 가장 빠른 경로의 첫 승차 시각 뒤로 다시 탐색(프로파일 방식)
      const later = [], seen = new Set(first.map((j) => j._key));
      let fastest = first[0];
      let t0 = dep, lastArr = first[0]._arrival;
      const want = Math.max(0, Math.min(+count, 8));
      for (let it = 0; it < want * 6 && later.length < want; it++) {
        if (fastest._firstBoard == null) break;
        const access = fastest.legs[0]?.kind === 'access' ? fastest.legs[0].minutes : 0;
        t0 = Math.max(t0 + 0.5, fastest._firstBoard - access + 0.5);
        if (t0 > dep + 240) break;
        const next = run(t0).filter((j) => j.legs.length);
        if (!next.length) break;
        fastest = next[0];
        if (seen.has(fastest._key) || fastest._arrival <= lastArr + 1e-6) continue; // 앞선 편보다 늦게 도착하는 '다음 편'만
        seen.add(fastest._key); lastArr = fastest._arrival; later.push(fastest);
      }
      out.later = later.map(clean);
      out.note = '정류장 목록·운행표는 시뮬레이터 데이터에 있는 정류장(시간점 포함)만 경로 탐색에 쓰입니다. 도보는 직선거리 기준이며, 자정을 넘긴 전날 막차 운행은 고려하지 않습니다.';
      return out;
    },

    /** 직행 노선 A → B */
    async findDirect({ from, to, day, after, limit = 10 } = {}) {
      const ma = bestTier(await matchStops(from, { limit: 30 })), mb = bestTier(await matchStops(to, { limit: 30 }));
      if (!ma.length || !mb.length) return { found: false, message: `${!ma.length ? `'${from}'` : `'${to}'`} 정류장을 찾지 못했습니다.` };
      const d = normDay(day), afterMin = parseTime(after);
      const cands = new Map(); // route|pi → best
      for (const a of ma) for (const oa of S.atStop.get(a.stop.id) || []) {
        const p = oa.route.patterns[oa.pi];
        for (const b of mb) for (const ob of S.atStop.get(b.stop.id) || []) {
          if (ob.route.id !== oa.route.id || ob.pi !== oa.pi || ob.idx <= oa.idx) continue;
          const key = oa.route.id + '|' + oa.pi, hops = ob.idx - oa.idx;
          const cur = cands.get(key);
          if (!cur || hops < cur.hops) cands.set(key, { route: oa.route, p, i: oa.idx, j: ob.idx, hops, a: a.stop, b: b.stop });
        }
      }
      // 같은 노선의 여러 패턴 중 가장 짧은 것만
      const byRoute = new Map();
      for (const c of cands.values()) { const cur = byRoute.get(c.route.id); if (!cur || c.hops < cur.hops) byRoute.set(c.route.id, c); }
      const list = [...byRoute.values()].sort((x, y) => x.hops - y.hops).slice(0, limit * 2);
      const out = [];
      for (const c of list) {
        const tt = (await getTimetable(c.route.id))[c.p.i].filter((t) => runsOn(t, d));
        const dep = tt.map((t) => t.t[c.i]).sort((x, y) => x - y);
        const ride = median(tt.map((t) => t.t[c.j] - t.t[c.i]));
        const upcoming = afterMin == null ? [] : dep.filter((x) => x >= afterMin).slice(0, 3);
        out.push({
          route: c.route.id, type: c.route.type, label: c.p.label, pattern: c.p.i,
          boardStop: brief(c.a), alightStop: brief(c.b), stopsBetween: c.hops,
          rideMinutes: ride == null ? null : Math.round(ride),
          tripsPerDay: dep.length, firstDeparture: dep.length ? fmtTime(dep[0]) : null, lastDeparture: dep.length ? fmtTime(dep.at(-1)) : null,
          ...(afterMin != null ? { nextDepartures: upcoming.map(fmtTime), after: fmtTime(afterMin) } : {}),
          direction: `${c.p.from} → ${c.p.to}`,
        });
      }
      out.sort((x, y) => (y.tripsPerDay > 0) - (x.tripsPerDay > 0) || (x.rideMinutes ?? 1e9) - (y.rideMinutes ?? 1e9) || x.stopsBetween - y.stopsBetween);
      return { found: true, day: d, matchedFrom: ma.slice(0, 5).map((m) => m.stop.name), matchedTo: mb.slice(0, 5).map((m) => m.stop.name), count: out.length, routes: out.slice(0, limit) };
    },

    /** 1회 환승: A → (환승 정류장) → B. 같은 정류장 또는 같은 이름·300m 이내 정류장에서 갈아탐 */
    async findTransfer({ from, to, limit = 8, maxWalkMeters = 300 } = {}) {
      const ma = bestTier(await matchStops(from, { limit: 30 })), mb = bestTier(await matchStops(to, { limit: 30 }));
      if (!ma.length || !mb.length) return { found: false, message: `${!ma.length ? `'${from}'` : `'${to}'`} 정류장을 찾지 못했습니다.` };
      // A에서 탄 뒤 내릴 수 있는 정류장 (노선·패턴 단위)
      const down = new Map(); // coreName → [{...}]
      for (const a of ma) for (const o of S.atStop.get(a.stop.id) || []) {
        const p = o.route.patterns[o.pi];
        for (let k = o.idx + 1; k < p.stops.length; k++) {
          const s = S.stopById.get(p.stops[k]);
          const key = s._c || String(s.id);
          let arr = down.get(key); if (!arr) down.set(key, (arr = []));
          arr.push({ route: o.route, p, board: a.stop, i: o.idx, k, tstop: s });
        }
      }
      const results = new Map(); // route1|route2|name → best
      for (const b of mb) for (const o of S.atStop.get(b.stop.id) || []) {
        const p2 = o.route.patterns[o.pi];
        for (let m = 0; m < o.idx; m++) {
          const s2 = S.stopById.get(p2.stops[m]);
          const arr = down.get(s2._c || String(s2.id)); if (!arr) continue;
          for (const l1 of arr) {
            if (l1.route.id === o.route.id) continue;
            const walk = l1.tstop.id === s2.id ? 0 : Math.round(haversine(l1.tstop.lat, l1.tstop.lon, s2.lat, s2.lon));
            if (walk > maxWalkMeters) continue;
            const stops1 = l1.k - l1.i, stops2 = o.idx - m;
            const score = stops1 + stops2 + (walk ? 3 + walk / 100 : 0) + 6;
            const key = l1.route.id + '|' + o.route.id + '|' + s2._c;
            const cur = results.get(key);
            if (!cur || score < cur.score) results.set(key, { score, l1, l2: { route: o.route, p: p2, m, j: o.idx, board: s2, alight: b.stop }, walk, stops1, stops2 });
          }
        }
      }
      const list = [...results.values()].sort((x, y) => x.score - y.score);
      // 같은 (노선1, 노선2) 쌍은 하나만
      const seen = new Set(), out = [];
      for (const r of list) {
        const k = r.l1.route.id + '|' + r.l2.route.id; if (seen.has(k)) continue; seen.add(k);
        out.push({
          totalStops: r.stops1 + r.stops2, walkMeters: r.walk,
          first: { route: r.l1.route.id, type: r.l1.route.type, label: r.l1.p.label, boardStop: brief(r.l1.board), alightStop: brief(r.l1.tstop), stops: r.stops1, direction: `${r.l1.p.from} → ${r.l1.p.to}` },
          second: { route: r.l2.route.id, type: r.l2.route.type, label: r.l2.p.label, boardStop: brief(r.l2.board), alightStop: brief(r.l2.alight), stops: r.stops2, direction: `${r.l2.p.from} → ${r.l2.p.to}` },
        });
        if (out.length >= limit) break;
      }
      return { found: true, matchedFrom: ma.slice(0, 5).map((m) => m.stop.name), matchedTo: mb.slice(0, 5).map((m) => m.stop.name), count: out.length, transfers: out, note: '환승 대기시간은 계산하지 않았습니다. 시각은 get_schedule 로 확인하세요.' };
    },

    async nearestStops({ lat, lng, address, radiusMeters = 500, limit = 5, includeUnserved = false, includeDrt = false } = {}) {
      await ready();
      let geocoded;
      if (address && !(Number.isFinite(+lat) && Number.isFinite(+lng))) {
        if (!api.geocoder) return { found: false, message: '주소로 찾기는 서버에 카카오 REST API 키가 설정된 경우에만 됩니다. 위도(lat)와 경도(lng)를 입력하세요.' };
        const g = await api.geocoder.geocode(address);
        if (!g.found) return { found: false, message: g.message };
        lat = g.lat; lng = g.lng; geocoded = { input: address, address: g.address || g.name, matchType: g.matchType, lat: g.lat, lng: g.lng, inJeju: g.inJeju };
      }
      if (!Number.isFinite(+lat) || !Number.isFinite(+lng)) return { found: false, message: '위도(lat)와 경도(lng)가 필요합니다.' };
      lat = +lat; lng = +lng;
      const pool = includeUnserved ? S.stops : S.stops.filter((s) => s.served);
      const res = [];
      for (const s of pool) { if (Math.abs(s.lat - lat) > 0.1 || Math.abs(s.lon - lng) > 0.12) continue; const d = haversine(lat, lng, s.lat, s.lon); if (d <= radiusMeters) res.push({ s, d }); }
      res.sort((a, b) => a.d - b.d);
      const stops = res.slice(0, limit).map(({ s, d }) => ({ ...brief(s), distanceMeters: Math.round(d), routes: [...new Set((S.atStop.get(s.id) || []).map((o) => o.route.id))] }));
      let drtStops;
      if (includeDrt) {
        const dr = (await load('drt')).map((x) => ({ x, d: haversine(lat, lng, x.lat, x.lon) })).filter((e) => e.d <= radiusMeters).sort((a, b) => a.d - b.d).slice(0, limit);
        drtStops = dr.map(({ x, d }) => ({ ...x, distanceMeters: Math.round(d) }));
      }
      return { found: true, center: { lat, lng }, ...(geocoded ? { geocoded } : {}), radiusMeters, count: stops.length, stops, ...(drtStops ? { drtStops } : {}) };
    },

    /** 시간표: 노선(+정류장) 기준 첫차·막차·운행횟수·배차간격(계산값)·시각표 */
    async getSchedule({ route, pattern, stop, day, after, limit = 12 } = {}) {
      const rs = await resolveRoutes(route);
      if (!rs.length) return { found: false, message: `'${route}' 노선을 찾지 못했습니다.` };
      const r = rs[0], d = normDay(day), afterMin = parseTime(after);
      const tt = await getTimetable(r.id);
      let stopMatches = null;
      if (stop) { stopMatches = bestTier(await matchStops(stop, { limit: 30 })); if (!stopMatches.length) return { found: false, message: `'${stop}' 정류장을 찾지 못했습니다.` }; }
      const pats = (pattern === undefined || pattern === null || pattern === '') ? r.patterns : r.patterns.filter((p) => p.i === +pattern);
      const out = [];
      for (const p of pats) {
        let idx = 0, at = p.from;
        if (stopMatches) {
          const ids = new Set(stopMatches.map((m) => m.stop.id));
          idx = p.stops.findIndex((id) => ids.has(id));
          if (idx < 0) continue;
          at = S.stopById.get(p.stops[idx]).name;
        }
        const times = timesAt(tt[p.i], idx, d);
        const upcoming = afterMin == null ? undefined : times.filter((x) => x >= afterMin).slice(0, limit);
        const byHour = {};
        for (const t of times) { const h = Math.floor(t / 60); byHour[h] = (byHour[h] || 0) + 1; }
        out.push({
          pattern: p.i, label: p.label, direction: `${p.from} → ${p.to}`, atStop: at, atStopSeq: idx + 1,
          tripsPerDay: times.length, firstDeparture: times.length ? fmtTime(times[0]) : null, lastDeparture: times.length ? fmtTime(times.at(-1)) : null,
          headway: gapStats(times), // 운행 시각 간의 간격(계산값). 공식 배차간격 자료가 아님
          tripsByHour: byHour,
          times: (upcoming ?? times).slice(0, limit * (afterMin == null ? 4 : 1)).map(fmtTime),
          ...(afterMin != null ? { after: fmtTime(afterMin), timesAreAfter: true } : {}),
        });
      }
      if (!out.length) return { found: false, message: stop ? `${r.id}번 노선은 '${stop}' 정류장을 지나지 않습니다.` : '운행 패턴이 없습니다.' };
      return { found: true, route: r.id, type: r.type, day: d, patterns: out, note: '시각은 시뮬레이터에 내장된 운행표 기준이며, 소수점 시각은 시간점 사이 보간값입니다. 요일 구분은 평일/주말(공휴일 정보 없음)입니다.' };
    },

  };
  /** 주소/장소 → 좌표 + 근처 정류장 */
  api.geocodeAddress = async ({ address, type = 'auto', radiusMeters = 500, limit = 5 } = {}) => {
    if (!api.geocoder) return { found: false, message: '주소→좌표 변환은 서버(Cloudflare Worker 또는 키가 설정된 stdio 서버)에서만 됩니다. 브라우저 오프라인 데이터로는 주소를 좌표로 바꿀 수 없습니다. 정류장 이름이나 "위도,경도"로 입력하세요.' };
    const g = await api.geocoder.geocode(address, { type });
    if (!g.found) return g;
    const near = await api.nearestStops({ lat: g.lat, lng: g.lng, radiusMeters, limit });
    return { ...g, nearestStops: near.stops || [] };
  };
  api.matchStops = matchStops;
  /** (Worker 시작 시) 경로탐색 색인을 미리 만들어 첫 요청 지연/CPU 를 없앱니다 */
  api.warm = async () => { await getRaptorIndex('weekday'); await getRaptorIndex('weekend'); };
  return api;
}

// ───────────────────────── 한국어 출력 ─────────────────────────
export const STOP_NOTE = '※ 노선별 정류장 목록은 시뮬레이터 운행표에 등록된 정류장 기준입니다. 노선에 따라 전 정류장이 들어 있기도 하고 주요 정류장(시간점)만 들어 있기도 해서, 실제로 서는 모든 정류장을 포함하지 않을 수 있습니다.';
const nameList = (a, n = 6) => a.slice(0, n).join(', ') + (a.length > n ? ` 외 ${a.length - n}곳` : '');
export const formatters = {
  info(r) { return `제주 버스 데이터: 노선 ${r.노선수}개, 운행 패턴 ${r.운행패턴수}개, 운행 ${r.운행횟수}회, 정류장 ${r.정류장수}곳(노선이 서는 곳 ${r.노선이_정차하는_정류장수}곳). 원본 ${r.원본}${r.시뮬레이터버전 ? ` (${r.시뮬레이터버전})` : ''}.\n※ ${r.안내}`; },
  searchRoutes(r) {
    if (!r.total) return '조건에 맞는 노선이 없습니다.';
    return `노선 ${r.total}개${r.how ? ` (${r.how})` : ''}:\n` + r.routes.map((x) => `- ${x.id}번 [${x.type}] ${x.mainPattern.from} → ${x.mainPattern.to}${x.patternCount > 1 ? ` (패턴 ${x.patternCount}개)` : ''}`).join('\n') + (r.total > r.routes.length ? `\n… 외 ${r.total - r.routes.length}개` : '');
  },
  getRoute(r) {
    if (!r.found) return r.message;
    return r.routes.map((x) => {
      const head = `${x.id}번 [${x.type}] 표기: ${x.labels.join(' / ')}` + (x.operators.length ? `\n운수사: ${x.operators.map((o) => o.name + (o.phone ? ` (☎${o.phone})` : '')).join(', ')}` : '\n운수사: 자료 없음') + (x.drt ? '\n수요응답형(옵서버스) 운행 노선' : '') + (x.note ? `\n※ ${x.note}` : '');
      const pats = x.patterns.slice(0, 6).map((p) => `  · [${p.index}] ${p.from} → ${p.to} (정류장 ${p.stopCount}개, ${DAY_KO[r.day]} ${p.tripsPerDay}회${p.firstDeparture ? `, 첫차 ${p.firstDeparture} / 막차 ${p.lastDeparture}` : ''})`).join('\n');
      return head + '\n' + pats + (x.patterns.length > 6 ? `\n  … 패턴 ${x.patterns.length - 6}개 더` : '');
    }).join('\n\n');
  },
  listRouteStops(r) {
    if (!r.found) return r.message;
    const p = r.patterns[0];
    let t = `${r.route}번 [${r.type}] ${p.label} · 패턴 ${p.index}: ${p.from} → ${p.to} (${p.stopCount}개 정류장)\n` + p.stops.map((s) => `${s.seq}. ${s.name}`).join('\n');
    if (r.patterns.length > 1) t += `\n\n다른 패턴 ${r.patterns.length - 1}개: ` + r.patterns.slice(1, 8).map((q) => `[${q.index}] ${q.from} → ${q.to} (${q.stopCount})`).join(', ') + (r.patterns.length > 8 ? ' …' : '') + '\n(pattern 번호를 지정하면 해당 패턴의 정류장을 볼 수 있습니다)';
    return t + '\n' + STOP_NOTE;
  },
  searchStops(r) {
    if (!r.count) return `'${r.query}'에 해당하는 정류장이 없습니다.`;
    return `'${r.query}' 정류장 ${r.count}곳:\n` + r.stops.map((s) => `- ${s.name} (${s.id}, ${s.city} ${s.dong}) 노선: ${nameList(s.routes, 10) || '없음'}`).join('\n');
  },
  routesAtStop(r) {
    if (!r.found) return r.message;
    return `'${nameList(r.matchedStops.map((s) => s.name), 3)}' 정류장을 지나는 노선 ${r.routeCount}개:\n` + r.routes.map((x) => `- ${x.route}번 [${x.type}] → ${nameList(x.toward, 3) || '종점'}`).join('\n') + '\n' + STOP_NOTE;
  },
  geocodeAddress(r) {
    if (!r.found) return r.message;
    const head = r.matchType === 'place' ? `${r.input} → 장소 '${r.name}'${r.address ? ` (${r.address})` : ''}` : `${r.input} → ${r.address}`;
    let t = `${head}\n좌표: 위도 ${r.lat}, 경도 ${r.lng} (${r.matchTypeKo})`;
    if (!r.inJeju) t += '\n⚠ 제주 지역 밖의 좌표입니다.';
    if (r.candidates?.length > 1) t += '\n다른 후보: ' + r.candidates.slice(1, 4).map((c) => `${c.title}(${c.lat}, ${c.lng})`).join(', ');
    if (r.nearestStops?.length) t += '\n근처 정류장:\n' + r.nearestStops.map((s) => `- ${s.name} ${s.distanceMeters}m · 노선 ${nameList(s.routes, 10) || '없음'}`).join('\n');
    else t += '\n근처(기본 500m) 정류장이 없습니다.';
    return t;
  },
  planTrip(r) {
    if (!r.found) return r.message;
    const dur = (m) => (m >= 60 ? `${Math.floor(m / 60)}시간 ${m % 60}분` : `${m}분`);
    const legText = (l) => {
      if (l.type === 'walk') return `도보 ${Math.round(l.minutes)}분 (${l.meters}m): ${typeof l.from === 'string' ? l.from : l.from.name} → ${typeof l.to === 'string' ? l.to : l.to.name}`;
      return `${l.route}번 [${l.routeType}] ${l.boardTime} ${l.boardStop.name} → ${l.alightTime} ${l.alightStop.name} (${l.stops}개 구간, 승차 ${l.rideMinutes}분${l.waitMinutes ? `, 대기 ${l.waitMinutes}분` : ''}) 방향: ${l.direction}`;
    };
    const one = (j) => `${j.departTime} 출발 → ${j.arriveTime} 도착 · 총 ${dur(j.durationMinutes)} · ${j.busCount ? `버스 ${j.busCount}회(환승 ${j.transfers}회)` : '도보만'} · 승차 ${j.rideMinutes}분 / 도보 ${j.walkMinutes}분 / 대기 ${j.waitMinutes}분\n` + j.legs.map((l, i) => `   ${i + 1}. ${legText(l)}`).join('\n');
    let t = `최단시간 경로 (${DAY_KO[r.day]} ${r.depart} 이후 출발, ${r.from.query} → ${r.to.query})\n`;
    t += `출발 정류장: ${nameList(r.from.stops, 3)} / 도착 정류장: ${nameList(r.to.stops, 3)}\n\n`;
    r.journeys.forEach((j, i) => { t += `${i === 0 ? '▶ 가장 빠른 경로' : `▷ 더 느리지만 버스를 덜 타는 경로`}: ${one(j)}\n\n`; });
    // 파레토: 마지막(가장 빠른)이 먼저 나오도록 정렬
    if (r.later?.length) t += '다음 출발 편:\n' + r.later.map((j) => ` - ${j.legs.find((l) => l.type === 'trip').boardTime} 승차 → ${j.arriveTime} 도착 (환승 ${j.transfers}회): ` + j.legs.filter((l) => l.type === 'trip').map((l) => `${l.route}번 ${l.boardTime}`).join(' → ')).join('\n') + '\n\n';
    return t + `※ RAPTOR로 운행표의 실제 통과 시각을 따라 계산했습니다. 버스 환승 시 최소 ${r.settings.transferBufferMin}분 여유, 환승 도보는 ${r.settings.maxWalkMeters}m 이내(시속 ${r.settings.walkSpeedKmh}km 직선거리)로 계산합니다.\n` + STOP_NOTE;
  },
  findDirect(r) {
    if (!r.found) return r.message;
    if (!r.count) return `직행 노선이 없습니다 (${nameList(r.matchedFrom, 2)} → ${nameList(r.matchedTo, 2)}). 환승 노선(find_transfer_routes)을 확인해 보세요.`;
    return `직행 노선 ${r.count}개 (${DAY_KO[r.day]} 기준, ${nameList(r.matchedFrom, 2)} → ${nameList(r.matchedTo, 2)}):\n` + r.routes.map((x) => `- ${x.route}번 [${x.type}] ${x.boardStop.name} → ${x.alightStop.name}: ${x.stopsBetween}개 구간${x.rideMinutes != null ? `, 약 ${x.rideMinutes}분` : ''}, 하루 ${x.tripsPerDay}회${x.firstDeparture ? ` (첫차 ${x.firstDeparture} / 막차 ${x.lastDeparture})` : ''}${x.nextDepartures ? `\n    ${x.after} 이후: ${x.nextDepartures.join(', ') || '없음'}` : ''}`).join('\n') + '\n' + STOP_NOTE;
  },
  findTransfer(r) {
    if (!r.found) return r.message;
    if (!r.count) return '1회 환승으로 갈 수 있는 경로를 찾지 못했습니다.';
    return `1회 환승 경로 ${r.count}개 (${nameList(r.matchedFrom, 2)} → ${nameList(r.matchedTo, 2)}):\n` + r.transfers.map((t) => `- ${t.first.route}번(${t.first.boardStop.name} → ${t.first.alightStop.name}, ${t.first.stops}개 구간) → ${t.second.route}번(${t.second.boardStop.name} → ${t.second.alightStop.name}, ${t.second.stops}개 구간)${t.walkMeters ? ` · 환승 도보 약 ${t.walkMeters}m` : ' · 같은 정류장 환승'}`).join('\n') + `\n※ ${r.note}\n` + STOP_NOTE;
  },
  nearestStops(r) {
    if (!r.found) return r.message;
    if (!r.count) return `반경 ${r.radiusMeters}m 안에 정류장이 없습니다.`;
    return `(${r.center.lat}, ${r.center.lng}) 반경 ${r.radiusMeters}m 정류장 ${r.count}곳:\n` + r.stops.map((s) => `- ${s.name} ${s.distanceMeters}m · 노선 ${nameList(s.routes, 10) || '없음'}`).join('\n') + (r.drtStops?.length ? `\n옵서버스(DRT) 정류장: ` + r.drtStops.map((s) => `${s.name} ${s.distanceMeters}m`).join(', ') : '');
  },
  getSchedule(r) {
    if (!r.found) return r.message;
    return `${r.route}번 [${r.type}] 시간표 (${DAY_KO[r.day]})\n` + r.patterns.map((p) => {
      const h = p.headway ? `, 평균 간격 ${p.headway.avgGapMin}분(최소 ${p.headway.minGapMin}~최대 ${p.headway.maxGapMin}분, 시각에서 계산한 값)` : '';
      return `· [${p.pattern}] ${p.direction} / ${p.atStop} 기준: 하루 ${p.tripsPerDay}회${p.firstDeparture ? `, 첫차 ${p.firstDeparture} · 막차 ${p.lastDeparture}` : ''}${h}\n   ${p.after ? p.after + ' 이후 ' : ''}${p.times.join(' ') || '없음'}`;
    }).join('\n') + `\n※ ${r.note}`;
  },
};
