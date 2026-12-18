// tago.mjs — 국토교통부(TAGO) 실시간 버스 정보 연동.
//   버스도착정보  https://apis.data.go.kr/1613000/ArvlInfoInqireService
//     getSttnAcctoArvlPrearngeInfoList            정류소별 도착예정정보 (cityCode, nodeId)
//     getSttnAcctoSpcifyRouteBusArvlPrearngeInfoList 정류소별 특정노선 도착예정정보 (cityCode, nodeId, routeId)
//   버스위치정보  https://apis.data.go.kr/1613000/BusLcInfoInqireService
//     getRouteAcctoBusLcList                      노선별 버스 위치 (cityCode, routeId)
//     getRouteAcctoSpcifySttnAccesBusLcInfo       노선별 특정정류소 접근 버스 위치 (cityCode, routeId, nodeId)
//   서비스키는 서버 비밀값 TAGO_SERVICE_KEY 에만 둡니다(코드·저장소에 넣지 않음).
import { nowSeoul, haversine } from './jeju-bus.mjs';

export const TAGO_BASE = 'https://apis.data.go.kr/1613000/ArvlInfoInqireService';
export const TAGO_LOCATION_BASE = 'https://apis.data.go.kr/1613000/BusLcInfoInqireService';
export const TAGO_JEJU_CITY_CODE = '39'; // 도시코드 목록 조회(getCtyCodeList) 실제 응답: 39 = 제주도
export const TAGO_NO_KEY_MESSAGE = '실시간 버스 정보(국토교통부 TAGO)가 이 서버에 설정되어 있지 않습니다. 관리자가 Cloudflare Worker 비밀값 TAGO_SERVICE_KEY 를 등록하면 사용할 수 있습니다. 다른 도구(노선·정류장·시간표·길안내)는 그대로 쓸 수 있습니다.';

/** /health 용: TAGO 키가 설정되어 있는지 */
export const tagoConfigured = (env = {}) => ['TAGO_SERVICE_KEY', 'TAGO_ARVL_KEY', 'TAGO_BUSLC_KEY', 'TAGO_STTN_KEY'].some((n) => !!normalizeServiceKeySafe(env?.[n]));
const normalizeServiceKeySafe = (v) => (v == null ? '' : String(v).trim());

/**
 * 기존 데이터(제주 BIS 정류장 id, 예: 405002036) → TAGO 정류소ID(nodeId).
 * 실제 호출로 확인: nodeId=JEB405002036 → 도착정보 반환, 405002036(접두어 없음) → 0건.
 * TAGO 제주 정류소ID = 'JEB' + 9자리 BIS 정류장 id. (전국 버스정류장 위치정보 2024-10-28 기준 제주 4,195개 모두 JEB405…/JEB406…)
 */
export function toTagoNodeId(stopId) {
  const s = String(stopId ?? '').trim().toUpperCase();
  if (/^JEB\d{9}$/.test(s)) return s;
  if (/^\d{9}$/.test(s)) return 'JEB' + s;
  return null;
}

const AUTH_ERRORS = {
  '01': '어플리케이션 에러', '1': '어플리케이션 에러', '02': '데이터베이스 에러', '2': '데이터베이스 에러',
  '03': '데이터없음 에러', '04': 'HTTP 에러', '4': 'HTTP 에러', '05': '서비스 연결실패 에러',
  '10': '잘못된 요청 파라미터 에러', '11': '필수 요청 파라미터 없음', '12': '해당 오픈API 서비스가 없거나 폐기됨',
  '20': '서비스 접근거부', '21': '일시적으로 사용할 수 없는 서비스 키', '22': '서비스 요청제한횟수 초과',
  '30': '등록되지 않은 서비스키', '31': '활용기간 만료', '32': '등록되지 않은 IP', '33': '서명되지 않은 호출',
  '99': '기타 에러',
};

/** 공공데이터포털 인증 오류(XML 또는 JSON 으로 옴) 파싱. 오류가 아니면 null */
export function parsePortalError(text) {
  if (!text || !/OpenAPI_ServiceResponse|returnReasonCode|returnAuthMsg/.test(text)) return null;
  let code = '', msg = '';
  try {
    const h = JSON.parse(text)?.OpenAPI_ServiceResponse?.cmmMsgHeader;
    if (h) { code = String(h.returnReasonCode ?? ''); msg = String(h.returnAuthMsg ?? h.errMsg ?? ''); }
  } catch { /* XML */ }
  if (!code && !msg) {
    const pick = (tag) => (text.match(new RegExp(`<${tag}>([^<]*)</${tag}>`)) || [])[1]?.trim() || '';
    code = pick('returnReasonCode'); msg = pick('returnAuthMsg') || pick('errMsg');
  }
  return { code, message: msg, description: AUTH_ERRORS[code] || AUTH_ERRORS[String(+code)] || '' };
}

/** items.item 을 항상 배열로 (0건: '' 또는 {}, 1건: 객체, 여러 건: 배열) */
export function itemsToArray(items) {
  if (!items || typeof items !== 'object') return [];
  const it = items.item;
  if (it == null || it === '') return [];
  return Array.isArray(it) ? it : [it];
}

const num = (v) => { if (v === undefined || v === null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const str = (v) => (v === undefined || v === null ? null : String(v));

/** TAGO 도착정보 항목 → 정리 */
export function normalizeArrival(it) {
  const sec = num(it.arrtime);
  return {
    routeNo: str(it.routeno),
    routeType: it.routetp ?? null,
    remainingStops: num(it.arrprevstationcnt),
    etaSeconds: sec,
    etaMinutes: sec == null ? null : Math.max(0, Math.ceil(sec / 60)),
    vehicleType: it.vehicletp ?? null,
    lowFloor: typeof it.vehicletp === 'string' ? /저상/.test(it.vehicletp) : null,
    routeId: str(it.routeid),
    nodeId: str(it.nodeid),
    nodeName: it.nodenm ?? null,
  };
}

/** TAGO 버스위치 항목 → 정리 */
export function normalizeLocation(it) {
  return {
    routeNo: str(it.routenm),
    routeType: it.routetp ?? null,
    vehicleNo: it.vehicleno ?? null,
    lat: num(it.gpslati),
    lon: num(it.gpslong),
    nodeOrder: num(it.nodeord),
    nodeId: str(it.nodeid),
    nodeName: it.nodenm ?? null,
  };
}

/**
 * 서비스키 정리: 비밀값은 Decoding 키(끝이 '==')로 저장하는 것을 기준으로 합니다.
 * Encoding 키(%2B, %3D 등 '%' 포함)가 들어와도 되도록 '%' 가 있으면 decodeURIComponent 로 먼저 풉니다.
 * 돌려준 값은 URLSearchParams 가 한 번만 인코딩해서 붙입니다.
 */
export function normalizeServiceKey(rawKey) {
  let k = String(rawKey ?? '').trim();
  if (k.includes('%')) { try { k = decodeURIComponent(k); } catch { /* 잘못된 % 는 그대로 둠 */ } }
  return k;
}

/**
 * TAGO 호출기 생성.
 * 키: TAGO_SERVICE_KEY 하나를 두 API 가 함께 씁니다. TAGO_ARVL_KEY(도착정보)·TAGO_BUSLC_KEY(버스위치)가 있으면 그쪽이 우선합니다.
 * @param {{TAGO_SERVICE_KEY?:string, TAGO_ARVL_KEY?:string, TAGO_BUSLC_KEY?:string, TAGO_CITY_CODE?:string}} env
 * @param {{fetch?:Function, timeoutMs?:number}} extra
 */
export function createTagoClient(env = {}, extra = {}) {
  const pick = (...names) => { for (const n of names) { const v = normalizeServiceKey(env?.[n]); if (v) return v; } return ''; };
  const commonKey = pick('TAGO_SERVICE_KEY');
  const keys = { arrival: pick('TAGO_ARVL_KEY', 'TAGO_SERVICE_KEY'), location: pick('TAGO_BUSLC_KEY', 'TAGO_SERVICE_KEY'), station: pick('TAGO_STTN_KEY', 'TAGO_SERVICE_KEY') };
  const cityCode = env?.TAGO_CITY_CODE ? String(env.TAGO_CITY_CODE).trim() : TAGO_JEJU_CITY_CODE;
  const doFetch = extra.fetch || ((...a) => fetch(...a));
  const timeoutMs = extra.timeoutMs ?? 7000;
  let netFailUntil = 0; // 연결 실패 직후에는 잠시 바로 실패 처리(여러 정류장을 조회할 때 오래 기다리지 않도록)
  const arrivalCache = new Map(); // nodeId → Promise (같은 요청 안에서 같은 정류장을 여러 번 부르지 않도록, 20초)

  async function getJson(base, op, params) {
    const key = base === TAGO_LOCATION_BASE ? keys.location : base === TAGO_STATION_BASE ? keys.station : keys.arrival;
    if (!key) return nokey;
    if (Date.now() < netFailUntil) return { ok: false, error: { kind: 'network', message: 'TAGO 서버에 연결하지 못했습니다(직전 연결 실패로 잠시 건너뜀). 잠시 뒤 다시 시도하세요.' } };
    const sp = new URLSearchParams();
    sp.set('serviceKey', key); // Decoding 키의 '+', '/', '=' 를 한 번만 인코딩
    for (const [k, v] of Object.entries(params)) sp.set(k, String(v));
    sp.set('_type', 'json');
    const url = `${base}/${op}?${sp.toString()}`;
    let res, text, lastErr;
    for (let attempt = 0; attempt < 2; attempt++) { // 연결이 가끔 끊기므로(ECONNRESET 등) 최대 3번 시도
      try {
        res = await doFetch(url, { signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(timeoutMs) : undefined, headers: { Accept: 'application/json' } });
        text = await res.text();
        if (res.status >= 502 && res.status <= 504 && attempt < 1) { lastErr = new Error('HTTP ' + res.status); continue; }
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        // 시간 초과도 다시 시도(연결이 약 8초 뒤 끊기는 경우가 있음)
      }
    }
    if (lastErr) { netFailUntil = Date.now() + 15000; return { ok: false, error: { kind: 'network', message: `TAGO 서버에 연결하지 못했습니다: ${lastErr?.name === 'TimeoutError' ? '응답 시간 초과' : (lastErr?.cause?.code || lastErr?.message || lastErr)}` } };}
    const perr = parsePortalError(text);
    if (perr) return { ok: false, error: { kind: 'auth', httpStatus: res.status, ...perr, message: `TAGO 인증/요청 오류 ${perr.code} ${perr.message}${perr.description ? ' (' + perr.description + ')' : ''}` } };
    let j;
    try { j = JSON.parse(text); } catch {
      return { ok: false, error: { kind: 'parse', httpStatus: res.status, message: `TAGO 응답을 해석하지 못했습니다(HTTP ${res.status}).` } };
    }
    const header = j?.response?.header ?? j?.header ?? {};
    const code = header.resultCode != null ? String(header.resultCode) : null;
    if (!res.ok || (code != null && code !== '00' && code !== '0')) {
      return { ok: false, error: { kind: 'api', httpStatus: res.status, code, message: `TAGO 오류 ${code ?? ''} ${header.resultMsg ?? ''}`.trim() + (AUTH_ERRORS[code] ? ` (${AUTH_ERRORS[code]})` : '') } };
    }
    return { ok: true, body: j?.response?.body ?? j?.body ?? {} };
  }
  const nokey = { ok: false, error: { kind: 'nokey', message: TAGO_NO_KEY_MESSAGE } };
  const sorted = (items) => items.map(normalizeArrival).sort((a, b) => (a.etaSeconds ?? 1e9) - (b.etaSeconds ?? 1e9));

  return {
    configured: !!(keys.arrival || keys.location),
    stationConfigured: !!keys.station,
    arrivalConfigured: !!keys.arrival,
    locationConfigured: !!keys.location,
    cityCode,
    /** 정류소 하나의 도착예정 목록(도착이 빠른 순) */
    async arrivalsByNode(nodeId) {
      if (!keys.arrival) return nokey;
      const hit = arrivalCache.get(nodeId);
      if (hit && Date.now() - hit.t < 20000) return hit.p;
      const p = (async () => {
        const r = await getJson(TAGO_BASE, 'getSttnAcctoArvlPrearngeInfoList', { cityCode, nodeId, numOfRows: 100, pageNo: 1 });
        if (!r.ok) return r;
        const arrivals = sorted(itemsToArray(r.body.items));
        return { ok: true, arrivals, totalCount: num(r.body.totalCount) ?? arrivals.length };
      })();
      arrivalCache.set(nodeId, { t: Date.now(), p });
      p.then((r) => { if (!r.ok) arrivalCache.delete(nodeId); }, () => arrivalCache.delete(nodeId));
      return p;
    },
    /** 정류소 + 특정 노선(routeId)의 도착예정 목록 */
    async arrivalsByNodeRoute(nodeId, routeId) {
      if (!keys.arrival) return nokey;
      const r = await getJson(TAGO_BASE, 'getSttnAcctoSpcifyRouteBusArvlPrearngeInfoList', { cityCode, nodeId, routeId, numOfRows: 100, pageNo: 1 });
      if (!r.ok) return r;
      const arrivals = sorted(itemsToArray(r.body.items));
      return { ok: true, arrivals, totalCount: num(r.body.totalCount) ?? arrivals.length };
    },
    /** 노선(routeId)에서 운행 중인 버스 위치 목록 */
    async busLocations(routeId) {
      if (!keys.location) return nokey;
      const r = await getJson(TAGO_LOCATION_BASE, 'getRouteAcctoBusLcList', { cityCode, routeId, numOfRows: 200, pageNo: 1 });
      if (!r.ok) return r;
      const buses = itemsToArray(r.body.items).map(normalizeLocation).sort((a, b) => (a.nodeOrder ?? 0) - (b.nodeOrder ?? 0));
      return { ok: true, buses, totalCount: num(r.body.totalCount) ?? buses.length };
    },
    /** 노선(routeId)에서 특정 정류소(nodeId)로 접근 중인 버스 위치 */
    async approachingBus(routeId, nodeId) {
      if (!keys.location) return nokey;
      const r = await getJson(TAGO_LOCATION_BASE, 'getRouteAcctoSpcifySttnAccesBusLcInfo', { cityCode, routeId, nodeId, numOfRows: 50, pageNo: 1 });
      if (!r.ok) return r;
      const buses = itemsToArray(r.body.items).map(normalizeLocation);
      return { ok: true, buses, totalCount: num(r.body.totalCount) ?? buses.length };
    },
    /** 버스정류소정보: 캐시(메모리 + caches.default)를 거쳐 조회 */
    async stationCall(op, params) {
      if (!keys.station) return nokey;
      const ck = `${TAGO_STATION_BASE}/${op}?` + Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
      const hit = await stationCacheGet(ck);
      if (hit) return { ok: true, items: hit, cached: true };
      // 페이지를 넘겨 최대 5쪽(500건)까지
      const all = [];
      for (let page = 1; page <= 5; page++) {
        const r = await getJson(TAGO_STATION_BASE, op, { ...params, numOfRows: 100, pageNo: page });
        if (!r.ok) return all.length ? { ok: true, items: all } : r;
        const items = itemsToArray(r.body.items);
        all.push(...items);
        const total = num(r.body.totalCount) ?? items.length;
        if (all.length >= total || items.length < 100) break;
      }
      await stationCachePut(ck, all);
      return { ok: true, items: all, cached: false };
    },
    /** 정류소명으로 정류소 검색 (getSttnNoList) */
    async stationsByName(nodeNm) {
      const r = await this.stationCall('getSttnNoList', { cityCode, nodeNm });
      return r.ok ? { ...r, stations: r.items.map(normStation) } : r;
    },
    /** 좌표 주변 500m 정류소 (getCrdntPrxmtSttnList) */
    async stationsNearby(lat, lon) {
      const r = await this.stationCall('getCrdntPrxmtSttnList', { gpsLati: lat, gpsLong: lon });
      if (!r.ok) return r;
      const stations = r.items.map(normStation).filter((x) => !x.cityCode || x.cityCode === String(cityCode));
      return { ...r, stations };
    },
    /** 정류소를 지나는 노선 목록 (getSttnThrghRouteList). 파라미터 이름은 소문자 nodeid (실제 호출로 확인: nodeId 로 보내면 정류소가 무시되고 전체 노선이 옴) */
    async routesThroughStation(nodeId) {
      const r = await this.stationCall('getSttnThrghRouteList', { cityCode, nodeid: nodeId });
      if (!r.ok) return r;
      return { ...r, routes: r.items.map((it) => ({ routeId: str(it.routeid), routeNo: str(it.routeno), routeType: it.routetp ?? null, startStop: it.startnodenm ?? null, endStop: it.endnodenm ?? null })) };
    },
    /** 도시코드 목록 (설정 확인용) */
    async cityCodes() {
      if (!keys.arrival) return nokey;
      const r = await getJson(TAGO_BASE, 'getCtyCodeList', {});
      if (!r.ok) return r;
      return { ok: true, cities: itemsToArray(r.body.items) };
    },
  };
}

// ── TAGO 버스정류소정보(BusSttnInfoInqireService) ──
export const TAGO_STATION_BASE = 'https://apis.data.go.kr/1613000/BusSttnInfoInqireService';
const STATION_TTL_MS = 12 * 60 * 60 * 1000; // 정류소·경유노선 목록은 자주 바뀌지 않으므로 12시간 캐시(호출 한도 절약)
const stationMemCache = new Map(); // 모듈 메모리 캐시 (isolate 가 살아 있는 동안)

async function stationCacheGet(key) {
  const hit = stationMemCache.get(key);
  if (hit && Date.now() - hit.t < STATION_TTL_MS) return hit.v;
  try {
    const c = globalThis.caches?.default;
    if (c) { const r = await c.match(new Request(key)); if (r) { const v = await r.json(); stationMemCache.set(key, { t: Date.now(), v }); return v; } }
  } catch { /* 캐시 사용 불가 환경 */ }
  return null;
}
async function stationCachePut(key, v) {
  stationMemCache.set(key, { t: Date.now(), v });
  if (stationMemCache.size > 500) stationMemCache.delete(stationMemCache.keys().next().value);
  try {
    const c = globalThis.caches?.default;
    if (c) await c.put(new Request(key), new Response(JSON.stringify(v), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'max-age=' + Math.floor(STATION_TTL_MS / 1000) } }));
  } catch { /* 캐시 사용 불가 환경 */ }
}
export function _clearStationCache() { stationMemCache.clear(); }

const normStation = (it) => ({ nodeId: str(it.nodeid), name: it.nodenm ?? null, lat: num(it.gpslati), lon: num(it.gpslong), nodeNo: it.nodeno != null ? String(it.nodeno) : null, cityCode: it.citycode != null ? String(it.citycode) : null });
/** TAGO 정류소ID(JEB405002036) → 숫자 id. 형식이 다르면 null */
export function fromTagoNodeId(nodeId) {
  const m = /^JEB(\d{9})$/i.exec(String(nodeId ?? '').trim());
  return m ? +m[1] : null;
}

/** 내장 데이터에 이 숫자 id 의 정류장이 있는가 */
async function embeddedHasStop(bus, id) {
  if (id == null) return false;
  const sr = await bus.searchStops({ query: String(id), limit: 1, includeUnserved: true });
  return sr.stops.some((s) => s.id === id);
}

/** TAGO 정류소 → 도구 내부 정류장 형태 */
async function tagoStationToStop(bus, st) {
  const id = fromTagoNodeId(st.nodeId);
  const embedded = await embeddedHasStop(bus, id);
  return { id: id ?? st.nodeId, name: st.name, lat: st.lat, lon: st.lon, dong: null, routes: [], tagoNodeId: st.nodeId, tagoOnly: !embedded, stopSource: embedded ? 'embedded' : 'tago-station' };
}

/** 이름으로 TAGO 정류소 검색(내장 데이터에 없을 때 예비) */
async function tagoStopsByName(bus, name) {
  const tago = bus.tago;
  if (!tago?.stationConfigured) return [];
  const q = String(name ?? '').replace(/(정류장|정류소|버스정류장)$/, '').trim();
  if (!q || /^\d+$/.test(q)) return [];
  const r = await tago.stationsByName(q);
  if (!r.ok) return [];
  const out = [];
  for (const st of r.stations) if (st.nodeId) out.push(await tagoStationToStop(bus, st));
  return out;
}

/** 좌표 주변 TAGO 정류소 중 내장 데이터에 없는 정류장(TAGO 전용) */
async function tagoOnlyNearby(bus, place, radiusMeters, knownIds) {
  const tago = bus.tago;
  if (!tago?.stationConfigured) return [];
  const r = await tago.stationsNearby(place.lat, place.lon);
  if (!r.ok) return [];
  const out = [];
  for (const st of r.stations) {
    if (st.lat == null || st.lon == null) continue;
    const id = fromTagoNodeId(st.nodeId);
    if (id != null && knownIds.has(id)) continue;
    if (await embeddedHasStop(bus, id)) continue;
    const d = haversine(place.lat, place.lon, st.lat, st.lon);
    if (d > Math.max(radiusMeters, 500)) continue;
    out.push({ id: id ?? st.nodeId, name: st.name, lat: st.lat, lon: st.lon, dong: null, routes: [], distanceMeters: Math.round(d), tagoNodeId: st.nodeId, tagoOnly: true, stopSource: 'tago-station' });
  }
  return out;
}

/** 정류소를 지나는 노선(TAGO). 실패하면 빈 배열 */
async function tagoRoutesThrough(bus, nodeId) {
  const tago = bus.tago;
  if (!tago?.stationConfigured || !nodeId) return { ok: false, routes: [] };
  const r = await tago.routesThroughStation(nodeId);
  return r.ok ? { ok: true, routes: r.routes, cached: r.cached } : { ok: false, routes: [], error: r.error };
}
const routeNoMatches = (a, b) => String(a ?? '').replace(/번$/, '').trim() === String(b ?? '').replace(/번$/, '').trim();

/** TAGO 우선 규칙: 운행표는 TAGO 실시간 정보가 없는 노선에만 씁니다. */
const PRIORITY_NOTE = '도착 예정은 국토교통부 TAGO 실시간 정보가 우선입니다. 시뮬레이터 운행표 시각은 TAGO 실시간 정보가 없는 노선·정류장에만 대신 보여 줍니다.';
function splitScheduleFallback(routes, tagoRouteNos, explicit) {
  const have = new Set((tagoRouteNos || []).map((x) => String(x)));
  const kept = routes.filter((r) => !have.has(String(r.route)));
  const out = { source: 'schedule', note: 'TAGO 실시간 정보가 없는 노선만 시뮬레이터 운행표 기준 예정 통과 시각으로 보여 줍니다(실시간 아님, 오늘 요일 유형).', routes: kept };
  if (explicit && have.size) out.referenceNote = 'TAGO 실시간 정보가 있는 노선은 운행표를 표시하지 않았습니다(TAGO 우선).';
  return out;
}

const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const seoulClock = (d = new Date()) => new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).format(d) + ' (한국 시간)';
const routeList = (v) => (v == null || v === '' ? null : String(v).split(/[,\s]+/).map((s) => s.replace(/번$/, '').trim()).filter(Boolean));
const isTrue = (v) => v === true || v === 'true';

/**
 * 대체용: 시뮬레이터 운행표 기준, 이 정류장을 지나는 노선별 '지금 이후' 통과 예정 시각(오늘 요일 유형, 한국 시간).
 * getSchedule 에 after=지금, stop=이 정류장 id 를 주어 이후 시각만 받습니다. 실시간 정보가 아닙니다.
 */
export async function scheduledNextAtStop(bus, stopId, { routes: routeFilter, perRoute = 2, maxRoutes = 15, now = new Date() } = {}) {
  const { minutes, day } = nowSeoul(now);
  const at = await bus.routesAtStop({ stop: String(stopId), limit: 200 });
  if (!at.found) return [];
  let list = at.routes;
  if (routeFilter?.length) {
    const want = routeFilter.map((r) => String(r).replace(/번$/, '').trim());
    list = list.filter((r) => want.includes(String(r.route)));
  }
  const out = [];
  for (const r of list.slice(0, maxRoutes)) {
    const sch = await bus.getSchedule({ route: r.route, stop: String(stopId), day, after: hhmm(minutes), limit: Math.max(perRoute, 1) * 3 });
    if (!sch.found) continue;
    const next = [];
    for (const p of sch.patterns) for (const t of p.times || []) {
      const m = /(\d{1,2}):(\d{2})/.exec(t); if (!m) continue;
      const mm = (+m[1]) * 60 + (+m[2]) + (/익일/.test(t) ? 1440 : 0);
      if (mm >= minutes) next.push({ time: t, inMinutes: mm - minutes, direction: p.direction });
    }
    next.sort((a, b) => a.inMinutes - b.inMinutes);
    out.push({ route: r.route, type: r.type, toward: r.toward, next: next.slice(0, perRoute) });
  }
  return out;
}

/**
 * 노선(번호)의 운행 패턴에서 특정 정류장이 나오는 위치마다 방향 정보를 만듭니다.
 * 방향: 정류장 이름에 '(○○방면)'이 있으면 그것, 없으면 다음 정류장 이름 + ' 방면'. 행선지: 그 패턴의 종점.
 */
export async function routeDirectionsAtStop(bus, routeNo, stopId, { nextCount = 3 } = {}) {
  const lr = await bus.listRouteStops({ route: String(routeNo) });
  if (!lr.found) return { found: false, message: lr.message, directions: [] };
  const routes = lr.matchedRoutes?.length ? lr.matchedRoutes : [lr.route];
  const dirs = [];
  for (const rid of routes) {
    const l = rid === lr.route ? lr : await bus.listRouteStops({ route: rid });
    if (!l.found) continue;
    for (const p of l.patterns) {
      p.stops.forEach((s, i) => {
        if (s.id !== stopId || i >= p.stops.length - 1) return; // 종점에서 끝나는 경우는 승차 방향이 아님
        const next = p.stops.slice(i + 1, i + 1 + nextCount).map((x) => x.name);
        const m = /\(([^()]*방면)\)/.exec(s.name);
        dirs.push({
          route: rid, pattern: p.index, patternLabel: p.label,
          direction: m ? m[1] : `${p.stops[i + 1].name} 방면`,
          destination: p.to, origin: p.from, seq: s.seq, stopCount: p.stopCount,
          nextStops: next, remainingStopsToDestination: p.stopCount - s.seq,
        });
      });
    }
  }
  // 같은 방향·행선지 중복 제거
  const seen = new Set();
  const uniq = dirs.filter((d) => { const k = `${d.route}|${d.direction}|${d.destination}|${d.nextStops[0]}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return { found: true, routes, directions: uniq };
}

/**
 * 장소 → 기준 좌표. 입력 형태: "위도,경도" / 정류장 이름·id / 주소·장소명(카카오 지오코더가 설정된 경우).
 */
export async function resolvePlace(bus, place, { lat, lng } = {}) {
  if (Number.isFinite(+lat) && Number.isFinite(+lng) && lat !== undefined && lat !== null && lat !== '' && lng !== '') return { found: true, lat: +lat, lon: +lng, label: `좌표 ${+lat},${+lng}`, via: 'coordinates' };
  const q = String(place ?? '').trim();
  if (!q) return { found: false, message: '장소(place: 정류장 이름·주소·장소명) 또는 좌표(lat, lng)를 입력하세요.' };
  const c = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(q);
  if (c) return { found: true, lat: +c[1], lon: +c[2], label: `좌표 ${c[1]},${c[2]}`, via: 'coordinates' };
  const idq = /^JEB(\d{9})$/i.exec(q);
  const sr = await bus.searchStops({ query: idq ? idq[1] : q, limit: 10, includeUnserved: true });
  const best = sr.stops[0];
  if (best && best.score >= 70) {
    const same = sr.stops.filter((s) => s.score === best.score);
    const lat0 = same.reduce((a, s) => a + s.lat, 0) / same.length, lon0 = same.reduce((a, s) => a + s.lon, 0) / same.length;
    return { found: true, lat: lat0, lon: lon0, label: same.length > 1 ? q : best.name, via: 'stop', matchedStops: same.map((s) => ({ id: s.id, name: s.name })) };
  }
  if (bus.geocoder) {
    const g = await bus.geocoder.geocode(q);
    if (g?.found) return { found: true, lat: g.lat, lon: g.lng, label: g.address || g.name || q, via: 'geocoder', input: q };
  }
  if (best) return { found: true, lat: best.lat, lon: best.lon, label: best.name, via: 'stop-approx', matchedStops: [{ id: best.id, name: best.name }], note: '정확히 일치하는 정류장이 없어 이름이 비슷한 정류장을 기준으로 했습니다.' };
  const ts = await tagoStopsByName(bus, q);
  if (ts.length) {
    const lat0 = ts.reduce((a, x) => a + x.lat, 0) / ts.length, lon0 = ts.reduce((a, x) => a + x.lon, 0) / ts.length;
    return { found: true, lat: lat0, lon: lon0, label: ts.length > 1 ? q : ts[0].name, via: 'tago-station', matchedStops: ts.map((x) => ({ id: x.id, name: x.name })) };
  }
  return { found: false, message: `'${q}' 의 위치를 찾지 못했습니다. 정류장 이름, "위도,경도", 또는 주소(서버에 카카오 키가 설정된 경우)로 입력하세요.` };
}

/** 기준 좌표 주변 정류장(거리순) */
async function nearby(bus, p, radiusMeters, limit) {
  const r = await bus.nearestStops({ lat: p.lat, lng: p.lon, radiusMeters, limit, includeUnserved: false });
  return r.found ? r.stops : [];
}

const realtimeErr = (r) => ({ available: false, reason: r.error.kind, message: r.error.message, ...(r.error.code ? { code: r.error.code } : {}) });

/** 도착 항목에 방향·행선지 붙이기 */
async function attachDirections(bus, stopId, arrivals) {
  const cache = new Map();
  for (const a of arrivals) {
    if (!a.routeNo) continue;
    if (!cache.has(a.routeNo)) cache.set(a.routeNo, await routeDirectionsAtStop(bus, a.routeNo, stopId));
    const d = cache.get(a.routeNo).directions;
    if (d.length) {
      a.directions = d.map((x) => ({ direction: x.direction, destination: x.destination, nextStops: x.nextStops }));
      a.directionText = [...new Set(d.map((x) => `${x.direction} → ${x.destination}`))].join(' / ');
    }
  }
  return arrivals;
}

function etaText(x) {
  if (x.etaMinutes == null) return '도착시간 미상';
  if (x.etaSeconds != null && x.etaSeconds <= 60) return '곧 도착';
  return `약 ${x.etaMinutes}분 후(${x.etaSeconds}초)`;
}

/** get_realtime_arrivals 도구: 정류장(이름/id)의 실시간 도착 예정 버스 목록 */
export async function getRealtimeArrivals(bus, a = {}) {
  const tago = bus.tago;
  const query = String(a.stop ?? '').trim();
  if (!query) return { found: false, message: '정류장 이름이나 정류장 id 를 입력하세요.' };
  const routeFilter = routeList(a.route);
  const maxStops = Math.min(Math.max(Number(a.maxStops) || 3, 1), 6);

  const q = /^JEB\d{9}$/i.test(query) ? query.slice(3) : query;
  const sr = await bus.searchStops({ query: q, limit: 30, includeUnserved: true });
  let tier;
  const exactId = /^\d{9}$/.test(q);
  if (!sr.stops.length || (!exactId && sr.stops[0].score < 70)) {
    // 내장 데이터에 없는 이름 → TAGO 버스정류소정보(getSttnNoList)로 찾아봄
    const ts = await tagoStopsByName(bus, q);
    if (ts.length) tier = ts;
    else if (!sr.stops.length) return { found: false, query, message: `'${query}' 정류장을 찾지 못했습니다. search_stops 로 이름을 확인해 보세요.` };
  }
  if (!tier) {
    const top = sr.stops[0].score;
    tier = sr.stops.filter((s) => s.score >= (top >= 95 ? 95 : top));
  }
  if (!exactId && tier.length > maxStops) {
    return {
      found: false, ambiguous: true, query,
      message: `'${query}' 에 해당하는 정류장이 ${tier.length}곳입니다. 방향까지 포함한 이름이나 정류장 id 로 다시 물어보거나 maxStops 를 늘리세요.`,
      candidates: tier.slice(0, 20).map((s) => ({ id: s.id, name: s.name, dong: s.dong, lat: s.lat, lon: s.lon, routes: s.routes })),
    };
  }
  const cands = tier.slice(0, exactId ? 1 : maxStops);

  const stops = [];
  for (const s of cands) {
    const nodeId = s.tagoNodeId || toTagoNodeId(s.id);
    const entry = { id: s.id, name: s.name, dong: s.dong, lat: s.lat, lon: s.lon, tagoNodeId: nodeId, servedRoutes: s.routes, stopSource: s.tagoOnly ? 'tago-station' : 'embedded', ...(s.tagoOnly ? { tagoOnly: true, note: '내장 정류장 데이터에 없어 TAGO 버스정류소정보에서 찾은 정류장입니다(운행표 정보 없음).' } : {}) };
    if (!tago || !tago.configured) entry.realtime = { available: false, reason: 'nokey', message: TAGO_NO_KEY_MESSAGE };
    else if (!nodeId) entry.realtime = { available: false, reason: 'badid', message: '이 정류장의 id 를 TAGO 정류소ID 로 바꿀 수 없습니다.' };
    else {
      const r = await tago.arrivalsByNode(nodeId);
      if (!r.ok) entry.realtime = realtimeErr(r);
      else {
        let arr = r.arrivals;
        if (routeFilter) arr = arr.filter((x) => routeFilter.includes(String(x.routeNo)));
        arr = s.tagoOnly ? arr.map((x) => ({ ...x })) : await attachDirections(bus, s.id, arr.map((x) => ({ ...x })));
        for (const x of arr) x.source = 'tago';
        entry.realtime = { available: true, source: 'tago', count: arr.length, arrivals: arr };
        if (!arr.length) entry.realtime.message = routeFilter ? `지금 이 정류장으로 오고 있는 ${routeFilter.join(', ')}번 버스의 도착 예정 정보가 없습니다.` : '지금 이 정류장으로 오고 있는 버스의 도착 예정 정보가 없습니다(운행 종료·배차 간격이 긴 시간대이거나, TAGO 에 이 정류소의 실시간 정보가 없을 수 있음).';
        if (isTrue(a.includeBusLocation) && tago.configured) {
          for (const x of arr.slice(0, 5)) if (x.routeId) {
            const b = await tago.approachingBus(x.routeId, nodeId);
            if (b.ok) x.approachingBusLocation = b.buses;
          }
        }
      }
    }
    const fb = a.fallbackSchedule;
    const rt = entry.realtime;
    const tagoRoutes = rt.available ? [...new Set(rt.arrivals.map((x) => String(x.routeNo)))] : [];
    // TAGO 우선: 운행표는 TAGO 실시간 정보가 없는 경우에만. 명시적으로 요청해도 TAGO 정보가 있는 노선은 제외.
    if (s.tagoOnly) {
      // 내장 운행표 없음
    } else if (!rt.available || rt.count === 0) {
      const sch = await scheduledNextAtStop(bus, s.id, { routes: routeFilter });
      entry.scheduledFallback = splitScheduleFallback(sch, [], false);
    } else if (isTrue(fb)) {
      const sch = await scheduledNextAtStop(bus, s.id, { routes: routeFilter });
      const sf = splitScheduleFallback(sch, tagoRoutes, true);
      if (sf.routes.length) entry.scheduledFallback = sf;
    } else if (!routeFilter) {
      // 이 정류장을 지나지만 지금 TAGO 도착 예정에 없는 노선만 운행표로 보충
      const sch = await scheduledNextAtStop(bus, s.id, { routes: routeFilter });
      const sf = splitScheduleFallback(sch, tagoRoutes, false);
      if (sf.routes.length) entry.scheduledFallback = sf;
    }
    entry.primarySource = rt.available && rt.count > 0 ? 'tago' : entry.scheduledFallback ? 'schedule' : 'none';
    entry.priorityNote = PRIORITY_NOTE;
    stops.push(entry);
  }
  return {
    found: true, query, source: '국토교통부(TAGO) 버스도착정보 — 정류소별 도착예정정보', cityCode: tago?.cityCode || TAGO_JEJU_CITY_CODE,
    queriedAt: seoulClock(), realtimeConfigured: !!(tago && tago.configured), stops,
    ...(cands.length < tier.length ? { otherMatches: tier.filter((s) => !cands.includes(s)).slice(0, 10).map((s) => ({ id: s.id, name: s.name })) } : {}),
  };
}

export function formatRealtimeArrivals(d) {
  if (!d.found) {
    let t = d.message || '결과 없음';
    if (d.candidates) t += '\n' + d.candidates.map((c) => `· ${c.name} (id ${c.id}${c.dong ? ', ' + c.dong : ''})`).join('\n');
    return t;
  }
  const lines = [`실시간 도착정보 (${d.source}) — 조회 ${d.queriedAt}`];
  for (const s of d.stops) {
    lines.push(`\n■ ${s.name} (id ${s.id}, TAGO ${s.tagoNodeId}, ${s.lat},${s.lon})${s.tagoOnly ? ' [TAGO 정류소정보에서 찾음]' : ''}`);
    const rt = s.realtime;
    if (!rt.available) lines.push(`  실시간 정보 없음: ${rt.message}`);
    else if (!rt.count) lines.push(`  ${rt.message}`);
    else for (const x of rt.arrivals) {
      lines.push(`  · ${x.routeNo}번${x.routeType ? ' [' + x.routeType + ']' : ''}: ${etaText(x)}${x.remainingStops != null ? `, ${x.remainingStops}개 정류장 전` : ''}${x.vehicleType ? `, ${x.vehicleType}` : ''}${x.directionText ? ` (${x.directionText})` : ''}`);
      if (x.approachingBusLocation?.length) for (const b of x.approachingBusLocation) lines.push(`      접근 중 버스 위치: ${b.nodeName ?? '?'}${b.lat != null ? ` (${b.lat},${b.lon})` : ''}`);
    }
    if (s.scheduledFallback) {
      lines.push(s.primarySource === 'tago' ? '  ▷ TAGO 실시간 정보가 없는 노선 — 운행표 기준(실시간 아님):' : '  ▷ 운행표 기준 다음 통과 예정(실시간 아님, TAGO 정보 없음):');
      for (const r of s.scheduledFallback.routes) lines.push(`    - ${r.route}번: ${r.next.length ? r.next.map((n) => `${n.time}(${n.inMinutes}분 후, ${n.direction})`).join(', ') : '오늘 남은 운행 없음'}`);
    }
  }
  if (d.otherMatches?.length) lines.push(`\n다른 후보: ${d.otherMatches.map((o) => `${o.name}(${o.id})`).join(', ')}`);
  lines.push(`\n※ ${PRIORITY_NOTE}`);
  return lines.join('\n');
}

/**
 * get_route_arrivals_near_place 도구 (피클 사례 대응):
 * 장소 + 노선 → 그 장소 근처에서 그 노선이 서는 정류장(거리순), 정류장 좌표, 운행 방향(~방면)·다음 정류장·행선지(종점),
 * 실시간 도착 예정(해당 노선만), 접근 중 버스 위치, 실시간이 없으면 운행표 기준 예정 시각.
 * route 를 생략하면 주변 정류장과 각 정류장의 전체 도착 예정 버스를 돌려줍니다.
 */
export async function getRouteArrivalsNearPlace(bus, a = {}) {
  const tago = bus.tago;
  const place = await resolvePlace(bus, a.place, { lat: a.lat, lng: a.lng });
  if (!place.found) return place;
  const routes = routeList(a.route);
  const radius = Math.min(Math.max(Number(a.radiusMeters) || 600, 100), 3000);
  const maxStops = Math.min(Math.max(Number(a.maxStops) || 4, 1), 8);
  const near = await nearby(bus, place, radius, 40);
  // TAGO 좌표기반근접정류소(500m): 내장 데이터에 없는 정류장을 보충
  const extra = await tagoOnlyNearby(bus, place, radius, new Set(near.map((s) => s.id)));
  if (extra.length) { near.push(...extra); near.sort((x, y) => x.distanceMeters - y.distanceMeters); }
  if (!near.length) return { found: false, place, message: `${place.label} 에서 ${radius}m 안에 버스가 서는 정류장이 없습니다. radiusMeters 를 늘려 보세요.` };

  // 노선별 패턴 미리 읽기
  const routeStops = new Map(); // routeNo → Map(stopId → true)
  const unknownRoutes = [];
  if (routes) for (const rn of routes) {
    const lr = await bus.listRouteStops({ route: rn });
    if (!lr.found) { unknownRoutes.push(rn); continue; }
    const ids = new Set();
    for (const rid of lr.matchedRoutes?.length ? lr.matchedRoutes : [lr.route]) {
      const l = rid === lr.route ? lr : await bus.listRouteStops({ route: rid });
      for (const p of l.patterns || []) for (const s of p.stops) ids.add(s.id);
    }
    routeStops.set(rn, ids);
  }
  if (routes && !routeStops.size) return { found: false, place, message: `${unknownRoutes.join(', ')}번 노선을 찾지 못했습니다.` };

  let picked = near;
  if (routes) {
    const keep = [];
    for (const s of near) {
      if (!s.tagoOnly) { if ([...routeStops.values()].some((ids) => ids.has(s.id))) keep.push(s); continue; }
      const tr = await tagoRoutesThrough(bus, s.tagoNodeId);
      s.tagoThroughRoutes = tr.routes;
      if (tr.ok && tr.routes.some((r) => routes.some((rn) => routeNoMatches(r.routeNo, rn)))) keep.push(s);
    }
    picked = keep;
  }
  const totalMatched = picked.length;
  picked = picked.slice(0, routes ? maxStops : Math.min(maxStops, 3));
  if (!picked.length) {
    return { found: false, place, nearbyStops: near.slice(0, 8).map((s) => ({ id: s.id, name: s.name, distanceMeters: s.distanceMeters, routes: s.routes })),
      message: `${place.label} 주변 ${radius}m 안의 정류장에는 ${routes.join(', ')}번 노선이 서지 않습니다. 주변 정류장과 서는 노선을 nearbyStops 에 적었습니다.` };
  }

  const results = await Promise.all(picked.map(async (s) => {
    const nodeId = s.tagoNodeId || toTagoNodeId(s.id);
    const entry = { id: s.id, name: s.name, lat: s.lat, lon: s.lon, distanceMeters: s.distanceMeters, stopSource: s.tagoOnly ? 'tago-station' : 'embedded', ...(s.tagoOnly ? { tagoOnly: true } : {}), walkMinutes: Math.max(1, Math.round(s.distanceMeters / 75)), dong: s.dong, tagoNodeId: nodeId };
    let arrivals = null, rterr = null;
    if (tago?.configured && nodeId) {
      const r = await tago.arrivalsByNode(nodeId);
      if (r.ok) arrivals = r.arrivals; else rterr = r;
    }
    if (routes) {
      entry.routes = [];
      for (const rn of routes) {
        if (!s.tagoOnly && !routeStops.get(rn)?.has(s.id)) continue;
        let dd;
        if (s.tagoOnly) {
          const tr = s.tagoThroughRoutes || (await tagoRoutesThrough(bus, nodeId)).routes;
          const mineTr = tr.filter((r) => routeNoMatches(r.routeNo, rn));
          if (tr.length && !mineTr.length) continue; // 경유노선 목록이 있고 그 노선이 없으면 제외
          dd = { routes: [...new Set(mineTr.map((r) => String(r.routeNo)))], directions: mineTr.map((r) => ({ route: String(r.routeNo), direction: r.startStop ? `${r.startStop} → ${r.endStop}` : null, destination: r.endStop, nextStops: [], routeId: r.routeId, source: 'tago-station' })) };
        } else dd = await routeDirectionsAtStop(bus, rn, s.id);
        const item = { route: rn, directions: dd.directions.map((x) => ({ route: x.route, direction: x.direction, destination: x.destination, nextStops: x.nextStops, seq: x.seq, stopCount: x.stopCount })) };
        item.directionText = [...new Set(item.directions.map((x) => `${x.direction} → ${x.destination}행`))].join(' / ') || null;
        const mine = arrivals ? arrivals.filter((x) => String(x.routeNo) === rn || dd.routes.includes(String(x.routeNo))) : [];
        if (arrivals) {
          item.realtime = { available: true, count: mine.length, arrivals: mine.map((x) => ({ ...x })) };
          // 특정 노선 도착정보 API 로 한 번 더 확인(전체 목록에 없을 때). routeId 는 도착정보 결과에서만 얻을 수 있음.
          if (!mine.length) {
            let rid = arrivals.find((x) => String(x.routeNo) === rn)?.routeId;
            if (!rid) { const tr = await tagoRoutesThrough(bus, nodeId); rid = tr.routes.find((r) => routeNoMatches(r.routeNo, rn) || dd.routes.includes(String(r.routeNo)))?.routeId; if (rid) item.routeIdSource = 'tago-station'; }
            // rid 가 있어도 특정노선 조회는 '현재 도착 예정'만 주므로, 결과가 없으면 그대로 둠
            if (rid) { const sp = await tago.arrivalsByNodeRoute(nodeId, rid); if (sp.ok) { item.realtime.arrivals = sp.arrivals; item.realtime.count = sp.arrivals.length; } }
          }
          if (!item.realtime.count) item.realtime.message = `지금 ${s.name} 으로 오고 있는 ${rn}번 버스의 도착 예정 정보가 없습니다.`;
          // 접근 중 버스 위치
          let rid = (item.realtime.arrivals[0] || arrivals.find((x) => String(x.routeNo) === rn))?.routeId;
          if (!rid && (a.includeBusLocation === undefined || isTrue(a.includeBusLocation))) { const tr = await tagoRoutesThrough(bus, nodeId); rid = tr.routes.find((r) => routeNoMatches(r.routeNo, rn))?.routeId; if (rid) item.routeIdSource = 'tago-station'; }
          if (rid) {
            item.routeId = rid;
            if (a.includeBusLocation === undefined || isTrue(a.includeBusLocation)) {
              const b = await tago.approachingBus(rid, nodeId);
              item.approachingBus = b.ok ? { available: true, buses: b.buses.map((x) => ({ ...x, distanceToStopMeters: x.lat != null && x.lon != null ? Math.round(haversine(x.lat, x.lon, s.lat, s.lon)) : null })) } : realtimeErr(b);
            }
          }
        } else item.realtime = rterr ? realtimeErr(rterr) : { available: false, reason: 'nokey', message: TAGO_NO_KEY_MESSAGE };
        if (item.realtime.available) for (const x of item.realtime.arrivals) x.source = 'tago';
        const fb = a.fallbackSchedule;
        const hasTago = item.realtime.available && item.realtime.count > 0;
        // TAGO 우선: 이 노선의 TAGO 도착 예정이 있으면 운행표를 보여 주지 않음
        if (!hasTago && !s.tagoOnly && (fb == null || isTrue(fb))) {
          const sch = await scheduledNextAtStop(bus, s.id, { routes: dd.routes.length ? dd.routes : [rn], maxRoutes: 4 });
          item.scheduledFallback = splitScheduleFallback(sch, [], false);
        } else if (hasTago && isTrue(fb)) item.scheduleOmitted = 'TAGO 실시간 도착 예정이 있어 운행표 시각은 표시하지 않았습니다(TAGO 우선).';
        item.source = hasTago ? 'tago' : item.scheduledFallback ? 'schedule' : 'none';
        entry.routes.push(item);
      }
    } else {
      if (arrivals) {
        const arr = s.tagoOnly ? arrivals.map((x) => ({ ...x })) : await attachDirections(bus, s.id, arrivals.map((x) => ({ ...x })));
        for (const x of arr) x.source = 'tago';
        entry.realtime = { available: true, source: 'tago', count: arr.length, arrivals: arr };
      } else entry.realtime = rterr ? realtimeErr(rterr) : { available: false, reason: 'nokey', message: TAGO_NO_KEY_MESSAGE };
      const rt0 = entry.realtime;
      if (!s.tagoOnly) {
        if (!rt0.available || !rt0.count) {
          entry.scheduledFallback = splitScheduleFallback(await scheduledNextAtStop(bus, s.id, { maxRoutes: 10 }), [], false);
        } else if (isTrue(a.fallbackSchedule)) {
          const sf = splitScheduleFallback(await scheduledNextAtStop(bus, s.id, { maxRoutes: 10 }), rt0.arrivals.map((x) => String(x.routeNo)), true);
          if (sf.routes.length) entry.scheduledFallback = sf;
        }
      }
      entry.primarySource = rt0.available && rt0.count > 0 ? 'tago' : entry.scheduledFallback ? 'schedule' : 'none';
    }
    if (entry.routes) entry.primarySource = entry.routes.some((r) => r.source === 'tago') ? 'tago' : entry.routes.some((r) => r.source === 'schedule') ? 'schedule' : 'none';
    entry.priorityNote = PRIORITY_NOTE;
    return entry;
  }));
  return {
    found: true, place: { input: a.place ?? null, label: place.label, lat: place.lat, lon: place.lon, resolvedVia: place.via, ...(place.note ? { note: place.note } : {}) },
    route: routes ? routes.join(',') : null, radiusMeters: radius, matchedStopCount: totalMatched,
    ...(unknownRoutes.length ? { unknownRoutes } : {}),
    source: '국토교통부(TAGO) 버스도착정보·버스위치정보 + 제주 버스 시뮬레이터 노선·정류장 데이터',
    queriedAt: seoulClock(), realtimeConfigured: !!tago?.configured, stops: results,
  };
}

export function formatRouteArrivalsNearPlace(d) {
  if (!d.found) {
    let t = d.message || '결과 없음';
    if (d.nearbyStops) t += '\n' + d.nearbyStops.map((s) => `· ${s.name} (${s.distanceMeters}m, id ${s.id}) 노선: ${(s.routes || []).join(', ')}`).join('\n');
    return t;
  }
  const lines = [`${d.place.label} (${d.place.lat},${d.place.lon}) 주변${d.route ? ` ${d.route}번` : ''} 정류장·도착정보 — 조회 ${d.queriedAt}`];
  for (const s of d.stops) {
    lines.push(`\n■ ${s.name} — ${d.place.label}에서 ${s.distanceMeters}m(도보 약 ${s.walkMinutes}분), 좌표 ${s.lat},${s.lon}, id ${s.id}${s.tagoOnly ? ' [TAGO 정류소정보에서 찾음]' : ''}`);
    if (s.routes) for (const r of s.routes) {
      lines.push(`  ● ${r.route}번: ${r.directionText || '방향 정보 없음'}`);
      for (const x of r.directions) lines.push(`     - ${x.direction}, 행선지 ${x.destination} (다음 정류장: ${x.nextStops.join(' → ')})`);
      const rt = r.realtime;
      if (!rt.available) lines.push(`     실시간 정보 없음: ${rt.message}`);
      else if (!rt.count) lines.push(`     ${rt.message}`);
      else for (const x of rt.arrivals) lines.push(`     실시간: ${etaText(x)}${x.remainingStops != null ? `, ${x.remainingStops}개 정류장 전` : ''}${x.vehicleType ? `, ${x.vehicleType}` : ''}`);
      if (r.approachingBus?.available && r.approachingBus.buses.length) for (const b of r.approachingBus.buses) lines.push(`     접근 중 버스 위치: ${b.nodeName ?? '?'}${b.distanceToStopMeters != null ? ` (정류장까지 직선 약 ${b.distanceToStopMeters}m)` : ''}`);
      if (r.scheduleOmitted) lines.push(`     (${r.scheduleOmitted})`);
      if (r.scheduledFallback) for (const x of r.scheduledFallback.routes) lines.push(`     운행표 기준(실시간 아님, TAGO 정보 없음): ${x.next.length ? x.next.map((n) => `${n.time}(${n.inMinutes}분 후, ${n.direction})`).join(', ') : '오늘 남은 운행 없음'}`);
    }
    if (s.realtime) {
      const rt = s.realtime;
      if (!rt.available) lines.push(`  실시간 정보 없음: ${rt.message}`);
      else if (!rt.count) lines.push('  지금 도착 예정인 버스가 없습니다.');
      else for (const x of rt.arrivals) lines.push(`  · ${x.routeNo}번: ${etaText(x)}${x.remainingStops != null ? `, ${x.remainingStops}개 정류장 전` : ''}${x.directionText ? ` (${x.directionText})` : ''}`);
    }
    if (s.scheduledFallback) for (const x of s.scheduledFallback.routes) lines.push(`  ▷ 운행표 기준 ${x.route}번: ${x.next.length ? x.next.map((n) => `${n.time}(${n.inMinutes}분 후)`).join(', ') : '오늘 남은 운행 없음'}`);
  }
  lines.push(`\n※ ${PRIORITY_NOTE}`);
  return lines.join('\n');
}

/**
 * get_bus_locations 도구: 노선의 실시간 버스 위치.
 * routeId 는 사용자가 모르므로, 그 노선이 서는 정류장의 도착정보 결과에서 routeid 를 찾습니다.
 * stop 을 주면 그 정류소로 접근 중인 버스 위치도 함께 조회합니다.
 */
export async function getBusLocations(bus, a = {}) {
  const tago = bus.tago;
  const routes = routeList(a.route);
  if (!routes && !a.routeId) return { found: false, message: '노선번호(route)를 입력하세요.' };
  if (!tago?.configured) return { found: false, realtimeConfigured: false, message: TAGO_NO_KEY_MESSAGE };
  let stopInfo = null;
  if (a.stop) {
    const q = /^JEB\d{9}$/i.test(String(a.stop).trim()) ? String(a.stop).trim().slice(3) : String(a.stop).trim();
    const sr = await bus.searchStops({ query: q, limit: 5, includeUnserved: true });
    if (sr.stops.length && (/^\d{9}$/.test(q) || sr.stops[0].score >= 70)) stopInfo = sr.stops[0];
    else { const ts = await tagoStopsByName(bus, q); if (ts.length) stopInfo = ts[0]; else if (sr.stops.length) stopInfo = sr.stops[0]; }
  }
  const out = [];
  for (const rn of routes || [null]) {
    const entry = { route: rn, routeIds: [] };
    const ids = new Map(); // routeId → routeno
    if (a.routeId) ids.set(String(a.routeId), rn);
    else {
      // 후보 정류장: 지정 정류장, 없으면 노선 패턴의 정류장을 고르게 뽑아 도착정보를 조회
      const cand = [];
      if (stopInfo) cand.push(stopInfo.id);
      const lr = await bus.listRouteStops({ route: rn });
      if (!lr.found && !stopInfo) { entry.error = lr.message; out.push(entry); continue; }
      if (lr.found) for (const rid of lr.matchedRoutes || [lr.route]) {
        const l = rid === lr.route ? lr : await bus.listRouteStops({ route: rid });
        for (const p of l.patterns || []) {
          const n = p.stops.length;
          for (const f of [0.2, 0.5, 0.8, 0.35, 0.65]) { const s = p.stops[Math.min(n - 1, Math.floor(n * f))]; if (s && !cand.includes(s.id)) cand.push(s.id); }
        }
      }
      const wantNos = new Set([rn]);
      if (lr.found) for (const r of lr.matchedRoutes || []) wantNos.add(r);
      let calls = 0;
      // 도착정보가 비는 정류장이 많으면(야간 등) 조회 수를 제한
      for (const sid of cand.slice(0, 12)) {
        if (calls >= 4 || ids.size >= wantNos.size) break;
        const nodeId = toTagoNodeId(sid); if (!nodeId) continue;
        calls++;
        const r = await tago.arrivalsByNode(nodeId);
        if (!r.ok) { entry.error = r.error.message; if (r.error.kind === 'auth' || r.error.kind === 'network') break; continue; }
        for (const x of r.arrivals) if (x.routeId && wantNos.has(String(x.routeNo))) ids.set(x.routeId, String(x.routeNo));
      }
      entry.lookupCalls = calls;
      // 도착정보에서 노선ID를 못 찾으면(도착 예정 버스 없음 등) 정류소별경유노선(getSttnThrghRouteList)에서 찾음
      if (!ids.size && tago.stationConfigured) {
        const lookupStops = [];
        if (stopInfo) lookupStops.push(stopInfo);
        for (const sid of cand) { if (lookupStops.length >= 3) break; if (!lookupStops.some((x) => x.id === sid)) lookupStops.push({ id: sid }); }
        for (const st of lookupStops) {
          const nodeId = st.tagoNodeId || toTagoNodeId(st.id); if (!nodeId) continue;
          const tr = await tagoRoutesThrough(bus, nodeId);
          if (!tr.ok) { if (tr.error) entry.stationLookupError = tr.error.message; if (tr.error?.kind === 'network') break; continue; }
          for (const r of tr.routes) if (r.routeId && (routeNoMatches(r.routeNo, rn) || wantNos.has(String(r.routeNo)))) ids.set(r.routeId, String(r.routeNo));
          if (ids.size) { entry.routeIdSource = 'tago-station (getSttnThrghRouteList)'; break; }
        }
      }
    }
    if (!ids.size) {
      entry.message = entry.error || `지금 ${rn}번 버스의 도착 예정 정보가 잡히는 정류장을 찾지 못해 TAGO 노선ID(routeId)를 알 수 없습니다(운행 종료 시간대이거나 실시간 정보 없음). routeId 를 직접 알고 있으면 routeId 로 입력하세요.`;
      out.push(entry); continue;
    }
    for (const [rid, no] of ids) {
      const loc = await tago.busLocations(rid);
      const e = { routeId: rid, routeNo: no };
      if (!loc.ok) Object.assign(e, realtimeErr(loc));
      else {
        e.available = true; e.count = loc.buses.length;
        e.buses = loc.buses;
        if (!loc.buses.length) e.message = '현재 이 노선에서 위치가 잡히는 버스가 없습니다.';
      }
      if (stopInfo) {
        const ap = await tago.approachingBus(rid, stopInfo.tagoNodeId || toTagoNodeId(stopInfo.id));
        e.approachingStop = { id: stopInfo.id, name: stopInfo.name, ...(ap.ok ? { available: true, buses: ap.buses.map((x) => ({ ...x, distanceToStopMeters: x.lat != null && x.lon != null ? Math.round(haversine(x.lat, x.lon, stopInfo.lat, stopInfo.lon)) : null })) } : realtimeErr(ap)) };
      }
      entry.routeIds.push(e);
    }
    out.push(entry);
  }
  return { found: true, source: '국토교통부(TAGO) 버스위치정보', queriedAt: seoulClock(), routes: out };
}

export function formatBusLocations(d) {
  if (!d.found) return d.message || '결과 없음';
  const lines = [`실시간 버스 위치 (${d.source}) — 조회 ${d.queriedAt}`];
  for (const r of d.routes) {
    lines.push(`\n■ ${r.route ?? ''}번`);
    if (r.message) lines.push(`  ${r.message}`);
    for (const e of r.routeIds) {
      lines.push(`  ● 노선ID ${e.routeId}${e.routeNo ? ` (${e.routeNo}번)` : ''}: ${e.available ? `운행 중 버스 ${e.count}대` : '조회 실패: ' + e.message}`);
      for (const b of e.buses || []) lines.push(`    - ${b.vehicleNo ?? '차량번호 없음'}: ${b.nodeName ?? '?'}${b.nodeOrder != null ? ` (${b.nodeOrder}번째 정류소)` : ''}${b.lat != null ? ` ${b.lat},${b.lon}` : ''}`);
      if (e.approachingStop) {
        const ap = e.approachingStop;
        lines.push(`    ▷ ${ap.name} 접근 버스: ${ap.available ? (ap.buses.length ? ap.buses.map((b) => `${b.nodeName ?? '?'}${b.distanceToStopMeters != null ? ` (직선 약 ${b.distanceToStopMeters}m)` : ''}`).join(', ') : '없음') : '조회 실패: ' + ap.message}`);
      }
    }
  }
  return lines.join('\n');
}

/**
 * get_routes_through_stop 도구: TAGO 정류소별경유노선(getSttnThrghRouteList)으로 정류장을 지나는 노선과 TAGO 노선ID·기점·종점을 보여 주고,
 * 내장 데이터의 경유 노선과 비교합니다.
 */
export async function getRoutesThroughStop(bus, a = {}) {
  const tago = bus.tago;
  const query = String(a.stop ?? '').trim();
  if (!query) return { found: false, message: '정류장 이름이나 정류장 id 를 입력하세요.' };
  if (!tago?.stationConfigured) return { found: false, message: TAGO_NO_KEY_MESSAGE };
  const q = /^JEB\d{9}$/i.test(query) ? query.slice(3) : query;
  const sr = await bus.searchStops({ query: q, limit: 30, includeUnserved: true });
  let cands = [];
  if (sr.stops.length && (/^\d{9}$/.test(q) || sr.stops[0].score >= 70)) {
    const top = sr.stops[0].score;
    cands = sr.stops.filter((s) => s.score >= (top >= 95 ? 95 : top)).slice(0, 3).map((s) => ({ ...s, stopSource: 'embedded' }));
  } else {
    cands = (await tagoStopsByName(bus, q)).slice(0, 3);
    if (!cands.length && sr.stops.length) cands = sr.stops.slice(0, 3).map((s) => ({ ...s, stopSource: 'embedded' }));
  }
  if (!cands.length) return { found: false, query, message: `'${query}' 정류장을 찾지 못했습니다.` };
  const stops = [];
  for (const s of cands) {
    const nodeId = s.tagoNodeId || toTagoNodeId(s.id);
    const entry = { id: s.id, name: s.name, lat: s.lat, lon: s.lon, tagoNodeId: nodeId, stopSource: s.stopSource || 'embedded' };
    const tr = await tagoRoutesThrough(bus, nodeId);
    if (!tr.ok) { entry.error = tr.error?.message || 'TAGO 경유노선 조회 실패'; stops.push(entry); continue; }
    entry.cached = !!tr.cached;
    entry.routes = tr.routes;
    entry.routeNumbers = [...new Set(tr.routes.map((r) => r.routeNo))].sort((x, y) => String(x).localeCompare(String(y), 'en', { numeric: true }));
    if (entry.stopSource === 'embedded') {
      const at = await bus.routesAtStop({ stop: String(s.id), limit: 200 });
      const emb = at.found ? at.routes.map((r) => String(r.route)) : [];
      entry.embeddedRouteNumbers = emb;
      entry.onlyInTago = entry.routeNumbers.filter((r) => !emb.includes(String(r)));
      entry.onlyInEmbedded = emb.filter((r) => !entry.routeNumbers.map(String).includes(r));
    }
    stops.push(entry);
  }
  return { found: true, query, source: 'tago-station', api: '국토교통부(TAGO) 버스정류소정보 — 정류소별경유노선 목록조회', queriedAt: seoulClock(), stops };
}

export function formatRoutesThroughStop(d) {
  if (!d.found) return d.message || '결과 없음';
  const lines = [`정류장 경유 노선 (${d.api})`];
  for (const s of d.stops) {
    lines.push(`\n■ ${s.name} (id ${s.id}, TAGO ${s.tagoNodeId})${s.stopSource === 'tago-station' ? ' [TAGO 정류소정보에서 찾음]' : ''}`);
    if (s.error) { lines.push(`  조회 실패: ${s.error}`); continue; }
    lines.push(`  노선 ${s.routeNumbers.length}개: ${s.routeNumbers.join(', ') || '없음'}`);
    for (const r of s.routes) lines.push(`  · ${r.routeNo}번${r.routeType ? ' [' + r.routeType + ']' : ''}: ${r.startStop ?? '?'} → ${r.endStop ?? '?'} (노선ID ${r.routeId})`);
    if (s.onlyInTago?.length) lines.push(`  내장 데이터에는 없고 TAGO 에만 있는 노선: ${s.onlyInTago.join(', ')}`);
    if (s.onlyInEmbedded?.length) lines.push(`  TAGO 에는 없고 내장 데이터에만 있는 노선: ${s.onlyInEmbedded.join(', ')}`);
  }
  return lines.join('\n');
}
