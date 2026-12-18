/* 자동 생성: scripts/build-global.mjs — 직접 수정하지 마세요. (원본: docs/lib/*.mjs) */
(function (global) {
'use strict';
const __SCRIPT_URL = (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) || (typeof location !== 'undefined' ? location.href : 'file:///');
// ───── kakao-geocode.mjs ─────
// kakao-geocode.mjs — 카카오 로컬(Local) API로 주소·장소 이름을 위도·경도로 바꿉니다.
// 키(KAKAO_REST_KEY, REST API 키)는 서버(Worker 비밀값 또는 stdio 환경변수)에만 두고, 요청 헤더 Authorization: KakaoAK <키> 로 보냅니다.
// 변환 결과는 저장·캐시하지 않습니다.
// 참고 문서:
//   로컬 API: https://developers.kakao.com/docs/latest/ko/local/dev-guide
//   카카오맵 사용 설정/쿼터: https://developers.kakao.com/docs/ko/kakaomap/common


const KAKAO_ADDRESS_URL = 'https://dapi.kakao.com/v2/local/search/address.json';
const KAKAO_KEYWORD_URL = 'https://dapi.kakao.com/v2/local/search/keyword.json';

const kclean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** 카카오 오류 응답(HTTP 상태 + {errorType, message})을 한국어로 */
function kakaoErrorKo(status, body) {
  const msg = String(body?.message || body?.msg || '');
  if (status === 401) return '카카오 REST API 키가 올바르지 않습니다. Cloudflare 비밀값 KAKAO_REST_KEY 에 앱의 REST API 키(JavaScript 키·Admin 키 아님)가 들어 있는지 확인하세요.';
  if (status === 403) {
    if (/OPEN_MAP_AND_LOCAL|disabled/i.test(msg)) return '카카오 디벨로퍼스 앱 설정에서 카카오맵 사용 설정을 켜야 합니다. ([내 애플리케이션] → 해당 앱 → [카카오맵] → [사용 설정] ON)';
    return '카카오 API 사용 권한이 없습니다' + (msg ? ` (${msg})` : '') + '. 앱 설정에서 카카오맵 사용 설정과 REST API 키의 호출 허용 IP 설정을 확인하세요.';
  }
  if (status === 429 || /limit|quota/i.test(msg)) return '카카오 API 사용량 한도(쿼터)를 넘었습니다. 잠시 후 다시 시도하거나 카카오 디벨로퍼스의 쿼터를 확인하세요.';
  if (status === 400) return '카카오 API 요청이 올바르지 않습니다' + (msg ? ` (${msg})` : '') + '.';
  return `카카오 API 응답 오류(HTTP ${status})` + (msg ? `: ${msg}` : '');
}

/**
 * @param {{key?:string, fetchImpl?:Function, timeoutMs?:number}} opts
 */
function createKakaoGeocoder(opts = {}) {
  const key = opts.key ? String(opts.key).trim() : '';
  const timeoutMs = opts.timeoutMs ?? 6000;
  const doFetch = (...a) => (opts.fetchImpl || globalThis.fetch)(...a);

  async function getJson(base, params) {
    const u = new URL(base);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await doFetch(u.toString(), { signal: ctl.signal, headers: { Authorization: `KakaoAK ${key}`, Accept: 'application/json' } });
      let j = null;
      try { j = await res.json(); } catch { j = null; }
      if (!res.ok) return { error: { code: `HTTP_${res.status}`, status: res.status, errorType: j?.errorType, message: j?.message, ko: kakaoErrorKo(res.status, j) } };
      if (!j || !Array.isArray(j.documents)) return { error: { code: 'BAD_RESPONSE', ko: '카카오 API 응답 형식을 해석하지 못했습니다' } };
      return { documents: j.documents };
    } catch (e) {
      if (e?.name === 'AbortError') return { error: { code: 'TIMEOUT', ko: `카카오 API 응답이 ${timeoutMs / 1000}초 안에 오지 않았습니다` } };
      return { error: { code: 'NETWORK_ERROR', ko: '카카오 API에 연결하지 못했습니다: ' + (e?.message || e) } };
    } finally { clearTimeout(timer); }
  }

  async function searchAddress(query) {
    const r = await getJson(KAKAO_ADDRESS_URL, { query, analyze_type: 'similar', size: 10 });
    if (r.error) return r;
    const list = r.documents.map((d) => {
      const lat = +d.y, lng = +d.x;
      const road = kclean(d.road_address?.address_name), jibun = kclean(d.address?.address_name) || kclean(d.address_name);
      const at = d.address_type;
      return { lat, lng, addressType: at, road, jibun, building: kclean(d.road_address?.building_name), address: at === 'REGION_ADDR' ? (jibun || road) : (road || jibun) };
    }).filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lng));
    return { list };
  }

  async function searchKeyword(query) {
    const r = await getJson(KAKAO_KEYWORD_URL, { query, rect: JEJU_SEARCH_BBOX_STR, size: 10 });
    if (r.error) return r;
    const list = r.documents.map((d) => ({ title: kclean(d.place_name), category: d.category_name, road: kclean(d.road_address_name), parcel: kclean(d.address_name), lat: +d.y, lng: +d.x }))
      .filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lng));
    return { list };
  }

  /**
   * 주소(도로명/지번) 또는 장소 이름 → 좌표
   * @param {string} query
   * @param {{type?:'auto'|'road'|'parcel', placeFallback?:boolean}} o
   */
  async function geocode(query, o = {}) {
    if (!key) return { found: false, unavailable: true, provider: 'kakao', message: NO_KEY_MESSAGE };
    const input = kclean(query);
    if (!input) return { found: false, message: '주소를 입력하세요.' };
    const type = ['road', 'parcel'].includes(String(o.type || '').toLowerCase()) ? String(o.type).toLowerCase() : 'auto';
    const { address, prefixed } = withJejuPrefix(input);
    const tried = ['ADDRESS'];
    let outside = null;

    const a = await searchAddress(address);
    if (a.error) return { found: false, input, tried, provider: 'kakao', error: a.error, message: `카카오 주소 변환 오류: ${a.error.ko}` };
    if (a.list.length) {
      // 요청한 유형(도로명/지번)에 맞는 결과를 앞에 두되, 없으면 첫 결과를 씁니다
      const pref = type === 'road' ? 'ROAD' : type === 'parcel' ? 'REGION' : null;
      const sorted = pref ? [...a.list.filter((d) => String(d.addressType).startsWith(pref)), ...a.list.filter((d) => !String(d.addressType).startsWith(pref))] : a.list;
      const jeju = sorted.filter((d) => inJeju(d.lat, d.lng));
      const best = jeju[0];
      if (best) {
        const isParcel = best.addressType === 'REGION_ADDR' || best.addressType === 'REGION';
        return { found: true, provider: 'kakao', input, query: address, prefixedJeju: !!prefixed, matchType: isParcel ? 'parcel' : 'road', matchTypeKo: isParcel ? '지번주소' : '도로명주소', address: best.address, ...(best.building ? { building: best.building } : {}), ...(best.jibun ? { jibun: best.jibun } : {}), ...(best.road ? { road: best.road } : {}), lat: best.lat, lng: best.lng, inJeju: true, tried };
      }
      const d = sorted[0];
      outside = { found: true, provider: 'kakao', input, query: address, prefixedJeju: !!prefixed, matchType: d.addressType === 'REGION_ADDR' ? 'parcel' : 'road', matchTypeKo: d.addressType === 'REGION_ADDR' ? '지번주소' : '도로명주소', address: d.address, lat: d.lat, lng: d.lng, inJeju: false, tried };
    }

    let placeErr = null;
    if (o.placeFallback !== false) {
      tried.push('KEYWORD');
      const p = await searchKeyword(input.includes('제주') ? input : '제주 ' + input);
      if (p.error) placeErr = p.error;
      else if (p.list.length) {
        const jeju = p.list.filter((x) => inJeju(x.lat, x.lng));
        const best = jeju[0] || p.list[0];
        return { found: true, provider: 'kakao', input, query: input, matchType: 'place', matchTypeKo: '장소(키워드 검색)', name: best.title, address: best.road || best.parcel, lat: best.lat, lng: best.lng, inJeju: inJeju(best.lat, best.lng), candidates: (jeju.length ? jeju : p.list).slice(0, 5), tried };
      }
    }
    if (placeErr) return { found: false, input, tried, provider: 'kakao', error: placeErr, message: `카카오 주소 변환 오류: ${placeErr.ko}` };
    if (outside) return { ...outside, warning: '제주 지역 밖의 좌표입니다. 주소를 다시 확인하세요.' };
    return { found: false, input, tried, provider: 'kakao', message: `'${input}' 주소나 장소를 찾지 못했습니다. 도로명+건물번호(예: 제주시 문연로 6) 또는 지번(예: 제주시 연동 312-1)으로 입력해 보세요.` };
  }

  return { available: !!key, provider: 'kakao', geocode };
}

// ───── geocode.mjs ─────
// geocode.mjs — 브이월드(VWorld) 지오코더/검색 API로 주소·장소 이름을 위도·경도로 바꿉니다.
// 키(VWORLD_KEY)는 서버(Worker 비밀값 또는 stdio 환경변수)에만 둡니다.
// 브이월드 이용 조건(결과는 실시간으로만 사용, 별도 저장장치·DB 저장 금지)에 따라 결과를 저장·캐시하지 않습니다.
// 참고 문서:
//   Geocoder API 2.0: https://www.vworld.kr/dev/v4dv_geocoderguide2_s001.do
//   검색 API 2.0:     https://www.vworld.kr/dev/v4dv_search2_s001.do

const DEFAULT_DOMAIN = 'https://jeju-bus-mcp.hjs1118.workers.dev';
const GEOCODE_URL = 'https://api.vworld.kr/req/address';
const SEARCH_URL = 'https://api.vworld.kr/req/search';
// 제주 범위(본섬 + 추자도·우도·마라도 포함하도록 여유를 둔 상자)
const JEJU_BBOX = { minLat: 33.1, maxLat: 34.05, minLng: 126.08, maxLng: 127.0 };
// 장소 검색(bbox)용: 본섬 범위
const JEJU_SEARCH_BBOX_STR = '126.1,33.1,127.0,33.6';
const inJeju = (lat, lng) => lat >= JEJU_BBOX.minLat && lat <= JEJU_BBOX.maxLat && lng >= JEJU_BBOX.minLng && lng <= JEJU_BBOX.maxLng;

const NO_KEY_MESSAGE = '주소→좌표 변환(카카오 로컬 API)이 이 서버에 설정되어 있지 않습니다. 관리자가 Cloudflare Worker 비밀값 KAKAO_REST_KEY 를 등록하면 사용할 수 있습니다. 다른 도구(노선·정류장·시간표·길안내)는 그대로 쓸 수 있고, 길안내의 출발지·도착지는 정류장 이름이나 "위도,경도"로 입력하세요.';
const OFFLINE_MESSAGE = '주소→좌표 변환은 서버(Cloudflare Worker 또는 키가 설정된 stdio 서버)에서만 됩니다. 브라우저 오프라인 데이터로는 주소를 좌표로 바꿀 수 없습니다. 정류장 이름이나 "위도,경도"로 입력하세요.';

const ERROR_KO = {
  PARAM_REQUIRED: '필수 파라미터가 빠졌습니다',
  INVALID_TYPE: '파라미터 값이 올바르지 않습니다',
  INVALID_RANGE: '파라미터 값이 범위를 벗어났습니다',
  INVALID_KEY: '등록되지 않은 인증키입니다',
  INCORRECT_KEY: '인증키 정보가 올바르지 않습니다(인증키 발급 때 입력한 서비스URL/도메인과 다를 때 발생)',
  UNAVAILABLE_KEY: '인증키를 일시적으로 사용할 수 없습니다',
  OVER_REQUEST_LIMIT: '브이월드 일일 사용량 한도를 넘었습니다',
  SYSTEM_ERROR: '브이월드 시스템 오류입니다',
  UNKNOWN_ERROR: '브이월드의 알 수 없는 오류입니다',
};

/** 도로명주소/지번주소처럼 보이는가 (정류장 이름과 구분하는 용도) */
function looksLikeAddress(s) {
  const t = String(s ?? '').trim();
  if (!t || /^\s*-?\d{1,3}\.\d+\s*[,\s]\s*-?\d{1,3}\.\d+\s*$/.test(t)) return false;
  // 도로명 + 건물번호: 문연로 6, 중앙로 100, 한림중앙로 12-3, 1100로 2897, 문연로6
  if (/[가-힣0-9]+(로|길)\s*\d+(-\d+)?(?!\d)/.test(t)) return true;
  // 지번: 연동 312-1, 애월읍 광령리 123, 이도2동 1176-1, 산 12 (동/리/가 + 번지, 끝에 '번지' 허용)
  if (/(^|\s)[가-힣]+\d*(동|리|가)\s*(산\s*)?\d+(-\d+)?\s*(번지)?\s*$/.test(t)) return true;
  return false;
}

/** 지역명이 없으면 '제주특별자치도'를 앞에 붙입니다(제주로 한정). */
function withJejuPrefix(address) {
  const t = String(address ?? '').trim().replace(/\s+/g, ' ');
  if (/^(제주|서귀포)/.test(t) || /(^|\s)(제주시|서귀포시)(\s|$)/.test(t)) return { address: t, prefixed: false };
  if (/^(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충청|충북|충남|전라|전북|전남|경상|경북|경남)/.test(t)) return { address: t, prefixed: false, otherRegion: true };
  return { address: '제주특별자치도 ' + t, prefixed: true };
}


const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * @param {{key?:string, domain?:string, fetchImpl?:Function, timeoutMs?:number, }} opts
 */
function createGeocoder(opts = {}) {
  const key = opts.key ? String(opts.key).trim() : '';
  // 인증키는 발급 때 입력한 서비스URL(도메인)과 대조될 수 있어 domain 을 함께 보냅니다. VWORLD_DOMAIN 으로 바꿀 수 있습니다.
  const domain = opts.domain ? String(opts.domain).trim() : DEFAULT_DOMAIN;
  const timeoutMs = opts.timeoutMs ?? 6000;
  const doFetch = (...a) => (opts.fetchImpl || globalThis.fetch)(...a);


  async function getJson(base, params) {
    const u = new URL(base);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
    u.searchParams.set('key', key);
    if (domain) u.searchParams.set('domain', domain); // 문서 파라미터 표에는 없지만, INCORRECT_KEY(발급 시 도메인 불일치) 대응용
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await doFetch(u.toString(), { signal: ctl.signal, headers: { Accept: 'application/json' } });
      if (!res.ok) return { status: 'HTTP_ERROR', message: `브이월드 응답 오류(HTTP ${res.status})` };
      const j = await res.json();
      return j?.response ?? { status: 'BAD_RESPONSE', message: '브이월드 응답 형식을 해석하지 못했습니다' };
    } catch (e) {
      if (e?.name === 'AbortError') return { status: 'TIMEOUT', message: `브이월드 응답이 ${timeoutMs / 1000}초 안에 오지 않았습니다` };
      return { status: 'NETWORK_ERROR', message: '브이월드에 연결하지 못했습니다: ' + (e?.message || e) };
    } finally { clearTimeout(timer); }
  }

  const errOf = (r) => {
    const code = r?.error?.code || r.status;
    return { code, message: r?.error?.text || r.message || ERROR_KO[code] || code, ko: ERROR_KO[code] || r.message || code };
  };
  const fatal = (r) => ['HTTP_ERROR', 'TIMEOUT', 'NETWORK_ERROR', 'BAD_RESPONSE'].includes(r.status) || r.status === 'ERROR';

  async function geocodeOne(address, type) {
    const r = await getJson(GEOCODE_URL, { service: 'address', request: 'getcoord', version: '2.0', crs: 'epsg:4326', address, type, format: 'json', refine: 'true', simple: 'false' });
    if (r.status === 'OK' && r.result?.point) {
      const lat = +r.result.point.y, lng = +r.result.point.x;
      if (Number.isFinite(lat) && Number.isFinite(lng)) return { ok: true, lat, lng, normalized: clean(r.refined?.text) || address, structure: r.refined?.structure };
    }
    return { ok: false, notFound: r.status === 'NOT_FOUND', ...(r.status === 'NOT_FOUND' ? {} : { error: errOf(r) }), fatal: fatal(r) };
  }

  async function searchPlace(query) {
    const r = await getJson(SEARCH_URL, { service: 'search', request: 'search', version: '2.0', crs: 'EPSG:4326', query, type: 'PLACE', size: 10, page: 1, format: 'json', errorformat: 'json', bbox: JEJU_SEARCH_BBOX_STR });
    if (r.status === 'OK') {
      const items = r.result?.items || [];
      const list = (Array.isArray(items) ? items : [items]).map((it) => ({ title: clean(it.title), category: it.category, road: clean(it.address?.road), parcel: clean(it.address?.parcel), lat: +it.point?.y, lng: +it.point?.x })).filter((x) => Number.isFinite(x.lat) && Number.isFinite(x.lng));
      return { ok: list.length > 0, list };
    }
    return { ok: false, notFound: r.status === 'NOT_FOUND', ...(r.status === 'NOT_FOUND' ? {} : { error: errOf(r) }), fatal: fatal(r) };
  }

  /**
   * 주소(도로명/지번) 또는 장소 이름 → 좌표
   * @param {string} query
   * @param {{type?:'auto'|'road'|'parcel', placeFallback?:boolean}} o
   */
  async function geocode(query, o = {}) {
    if (!key) return { found: false, unavailable: true, message: opts.offline ? OFFLINE_MESSAGE : NO_KEY_MESSAGE };
    const input = clean(query);
    if (!input) return { found: false, message: '주소를 입력하세요.' };
    const type = ['road', 'parcel'].includes(String(o.type || '').toLowerCase()) ? String(o.type).toLowerCase() : 'auto';

    const { address, prefixed, otherRegion } = withJejuPrefix(input);
    const order = type === 'road' ? ['ROAD'] : type === 'parcel' ? ['PARCEL'] : ['ROAD', 'PARCEL'];
    const tried = [];
    let lastErr = null;
    for (const t of order) {
      tried.push(t);
      const g = await geocodeOne(address, t);
      if (g.ok) {
        const res = { found: true, input, query: address, prefixedJeju: !!prefixed, matchType: t === 'ROAD' ? 'road' : 'parcel', matchTypeKo: t === 'ROAD' ? '도로명주소' : '지번주소', address: g.normalized, lat: g.lat, lng: g.lng, inJeju: inJeju(g.lat, g.lng), tried };
        if (res.inJeju) return res;
        // 제주 밖 결과면 다음 방식으로 계속 시도하고, 끝내 없으면 이 결과를 경고와 함께 돌려줌
        lastErr = { outside: res };
        continue;
      }
      if (g.error) { lastErr = { error: g.error }; if (g.fatal && !g.notFound) break; }
    }
    if (o.placeFallback !== false && !(lastErr && lastErr.error && lastErr.error.code !== 'NOT_FOUND' && ['INVALID_KEY', 'INCORRECT_KEY', 'OVER_REQUEST_LIMIT'].includes(lastErr.error.code))) {
      tried.push('PLACE');
      const p = await searchPlace(input.includes('제주') ? input : '제주 ' + input);
      if (p.ok) {
        const jeju = p.list.filter((x) => inJeju(x.lat, x.lng));
        const best = jeju[0] || p.list[0];
        const res = { found: true, input, query: input, matchType: 'place', matchTypeKo: '장소(관심지점)', name: best.title, address: best.road || best.parcel, lat: best.lat, lng: best.lng, inJeju: inJeju(best.lat, best.lng), candidates: (jeju.length ? jeju : p.list).slice(0, 5), tried };
        return res;
      }
      if (p.error && !lastErr?.error) lastErr = { error: p.error };
    }
    if (lastErr?.outside) { const res = { ...lastErr.outside, warning: '제주 지역 밖의 좌표입니다. 주소를 다시 확인하세요.' }; return res; }
    if (lastErr?.error) return { found: false, input, tried, error: lastErr.error, message: `브이월드 오류(${lastErr.error.code}): ${lastErr.error.ko}` };
    return { found: false, input, tried, message: `'${input}' 주소나 장소를 찾지 못했습니다. 도로명+건물번호(예: 제주시 문연로 6) 또는 지번(예: 제주시 연동 312-1)으로 입력해 보세요.` };
  }

  return { available: !!key, provider: 'vworld', geocode };
}

/**
 * 서버 환경에 맞는 주소→좌표 변환기 선택.
 * KAKAO_REST_KEY 가 있으면 카카오, 없고 VWORLD_KEY 만 있으면 브이월드(예비), 둘 다 없으면 카카오 변환기(키 없음 → 안내 메시지).
 * @param {{KAKAO_REST_KEY?:string, VWORLD_KEY?:string, VWORLD_DOMAIN?:string}} env
 */
function selectGeocoder(env = {}, extra = {}) {
  const kakao = env?.KAKAO_REST_KEY ? String(env.KAKAO_REST_KEY).trim() : '';
  const vworld = env?.VWORLD_KEY ? String(env.VWORLD_KEY).trim() : '';
  if (!kakao && vworld) { const g = createGeocoder({ key: vworld, domain: env?.VWORLD_DOMAIN, ...extra }); g.provider = 'vworld'; return g; }
  const g = createKakaoGeocoder({ key: kakao, ...extra });
  if (!kakao) g.available = false;
  return g;
}
/** /health 표시용: "kakao" | "vworld" | false */
function geocoderProvider(env = {}) {
  if (env?.KAKAO_REST_KEY && String(env.KAKAO_REST_KEY).trim()) return 'kakao';
  if (env?.VWORLD_KEY && String(env.VWORLD_KEY).trim()) return 'vworld';
  return false;
}

// ───── raptor.mjs ─────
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
function buildRaptorIndex(data, day, maxWalkIndex = 500) {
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
function raptor(idx, q) {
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

// ───── jeju-bus.mjs ─────
// jeju-bus.mjs — 제주 버스 노선 질의 라이브러리 (순수 ES 모듈, 빌드·의존성 없음)
//
// 같은 코드를 세 곳에서 씁니다.
//   · 브라우저(<script type="module"> / 빌드된 jeju-bus.js 전역 JejuBus)
//   · Cloudflare Worker(MCP Streamable HTTP)  ·  Node stdio MCP 서버
//
// 데이터는 scripts/extract.mjs 가 시뮬레이션 HTML에서 뽑은 JSON입니다. 없는 값은 만들지 않습니다.
// (요금, 실시간 도착정보, 공식 배차간격 원자료는 HTML에 없으므로 제공하지 않습니다.)



/** 데이터 안내 문구: 운행표 데이터의 출처와 실시간(TAGO) 정보의 관계 */
const DATA_NOTICE = '노선·정류장·운행표 데이터는 제주 버스 시뮬레이터 HTML에 내장된 값을 옮긴 것으로, 공식 시간표가 아닙니다. 실시간 도착 예정과 버스 위치는 국토교통부 TAGO API로 제공하며(get_realtime_arrivals, get_route_arrivals_near_place, get_bus_locations), 운행표와 실시간 정보가 다르면 TAGO 실시간 정보가 우선입니다.';

// ───────────────────────── 데이터 로더 ─────────────────────────
/** 번들(전역 JEJU_BUS_DATA 또는 객체)에서 읽는 로더 */
function bundleLoader(bundle) {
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
function urlLoader(baseUrl, fetchImpl) {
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
function haversine(lat1, lon1, lat2, lon2) {
  const R = 6371008.8, dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
/** 분(자정 기준) → "HH:MM" (1440 이상은 "익일 HH:MM") */
function fmtTime(m) {
  const r = Math.round(m);
  const hh = Math.floor(r / 60) % 24, mm = r % 60;
  return (r >= 1440 ? '익일 ' : '') + String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}
function parseTime(s) {
  if (typeof s === 'number') return s;
  if (!s) return null;
  const m = String(s).match(/^(\d{1,2}):(\d{2})$/);
  return m ? +m[1] * 60 + +m[2] : null;
}
const median = (a) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); const n = b.length; return n % 2 ? b[(n - 1) / 2] : (b[n / 2 - 1] + b[n / 2]) / 2; };
/** 오늘의 요일 유형(Asia/Seoul). 공휴일 정보는 데이터에 없으므로 토·일만 주말로 봅니다. */
function todayDayType(now = new Date()) {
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
function nowSeoul(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(now).map((x) => [x.type, x.value]));
  return { minutes: +p.hour * 60 + +p.minute, day: p.weekday === 'Sat' || p.weekday === 'Sun' ? 'weekend' : 'weekday' };
}
const runsOn = (trip, day) => day === 'all' || (day === 'weekday' ? trip.d !== 1 : trip.d !== 0);

// ───────────────────────── 본체 ─────────────────────────
/**
 * @param {object} opts  { loader } 또는 { data } 또는 { baseUrl } — 아무것도 없으면 전역 JEJU_BUS_DATA, 그다음 이 모듈 옆 ../data/
 */
function createBus(opts = {}) {
  let loader = opts.loader;
  if (!loader && opts.data) loader = bundleLoader(opts.data);
  if (!loader && opts.baseUrl) loader = urlLoader(opts.baseUrl, opts.fetch);
  if (!loader && globalThis.JEJU_BUS_DATA) loader = bundleLoader(globalThis.JEJU_BUS_DATA);
  if (!loader) {
    let base = null;
    try { base = new URL('../data/', __SCRIPT_URL).href; } catch { /* 클래식 스크립트 */ }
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
const STOP_NOTE = '※ 노선별 정류장 목록은 시뮬레이터 운행표에 등록된 정류장 기준입니다. 노선에 따라 전 정류장이 들어 있기도 하고 주요 정류장(시간점)만 들어 있기도 해서, 실제로 서는 모든 정류장을 포함하지 않을 수 있습니다.';
const nameList = (a, n = 6) => a.slice(0, n).join(', ') + (a.length > n ? ` 외 ${a.length - n}곳` : '');
const formatters = {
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

// ───── ask.mjs ─────
// ask.mjs — 한국어 질문을 간단한 규칙으로 해석해 jeju-bus 함수로 연결합니다 (LLM 없음).


const ASK_EXAMPLES = [
  '202번 노선 정류장',
  '제주시청에서 중문 가는 가장 빠른 길',
  '평일 9시에 제주시청에서 중문 가는 가장 빠른 길',
  '9시에 공항에서 성산 가려면',
  '제주시청에서 중문 직행 버스',
  '제주공항 지나는 버스',
  '202번 첫차 막차 시간',
  '제주시청 근처 정류장',
  '33.4996, 126.5312 근처 정류장',
  '121번 운수사',
  '제주시 문연로 6에서 중문 가는 가장 빠른 길',
];

const NEAR = /(근처|주변|가까운|인근)/;
const KW_STOPS = /(정류장|정류소|경유|경로|노선도|코스|어디어디|어디를|지나는\s*곳)/;
const KW_SCHED = /(첫\s*차|막\s*차|배차|시간표|운행\s*시간|운행\s*횟수|몇\s*시|간격|언제|몇\s*분|몇\s*대|운행)/;
const KW_SCHED_G = new RegExp(KW_SCHED.source + '|시간|출발|도착|차', 'g');
const KW_OPER = /(운수|업체|회사|전화|연락처|버스\s*회사)/;
const PASS = /(지나|경유|정차|서는|들르|다니|도는|통과|오는|가는)/;

// 요일 표현: 앞뒤가 공백·문장 경계이거나 조사가 붙어야 하고, 단어 일부(예: '제주중앙…' 안의 '주중')는 건드리지 않습니다.
const DAY_WORD = /(?:^|(?<=[\s,]))(평일|주중|주말|휴일|공휴일|토요일|일요일|토\s*[\/·,]\s*일|토\s*,?\s*일요일|주말\s*[·,\/]\s*공휴일)(?:에|엔|날|에는|의|은|는|이|가)?(?=$|[\s,]|[^\p{L}\p{N}])/gu;
const REL_WORD = /(?:^|(?<=[\s,]))(오늘|내일|모레)(?:에|엔|날|에는|은|는)?(?=$|[\s,]|[^\p{L}\p{N}])/gu;
const seoulWeekday = (d) => new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Seoul', weekday: 'short' }).format(d);
const isWeekendName = (w) => w === 'Sat' || w === 'Sun';

/** 질문에서 요일·날짜 표현을 찾아 day 를 정하고, 그 표현을 지운 문장을 돌려줍니다. */
function extractDay(q, now = new Date()) {
  let day, s = q;
  const days = [...q.matchAll(DAY_WORD)].map((m) => m[1]);
  if (days.length) day = /^(평일|주중)/.test(days[0]) ? 'weekday' : 'weekend';
  s = s.replace(DAY_WORD, ' ');
  const rel = [...s.matchAll(REL_WORD)].map((m) => m[1]);
  if (rel.length) {
    const offset = rel[0] === '내일' ? 1 : rel[0] === '모레' ? 2 : 0;
    const d = new Date(now.getTime() + offset * 86400000);
    if (!day || offset > 0) day = isWeekendName(seoulWeekday(d)) ? 'weekend' : 'weekday';
  }
  s = s.replace(REL_WORD, ' ');
  return { day, rest: s.replace(/\s+/g, ' ').trim() };
}
function detectTime(q) {
  let m = q.match(/(\d{1,2}):(\d{2})/);
  if (m) return { after: `${+m[1]}:${m[2]}`, rest: q.replace(m[0], ' ') };
  m = q.match(/(오전|오후|아침|저녁|밤|새벽)?\s*(\d{1,2})\s*시\s*(반|(\d{1,2})\s*분)?\s*(이후|부터|쯤|경|이전|에|정각)?/);
  if (m) {
    let h = +m[2]; const pm = m[1] && /(오후|저녁|밤)/.test(m[1]);
    if (pm && h < 12) h += 12;
    const min = m[3] === '반' ? 30 : m[4] ? +m[4] : 0;
    return { after: `${h}:${String(min).padStart(2, '0')}`, rest: q.replace(m[0], ' ') };
  }
  return { after: undefined, rest: q };
}
// 정류장 이름이 아닌 덧말(질문 앞뒤의 군더더기). 앞뒤가 공백·경계일 때만 지웁니다.
const FILLER = /(?:^|(?<=\s))(지금|현재|이번|당장|바로|혹시|제발|좀|제가|저는|나는|그럼|그러면)(?=$|\s)/g;
const stripFillers = (s) => s.replace(FILLER, ' ').replace(/\s+/g, ' ').trim();
const stripJunk = (s) => s
  .replace(/(알려\s*줘요?|알려\s*주세요|알려|가르쳐\s*줘|찾아\s*줘요?|찾아\s*주세요|보여\s*줘|궁금(해요?|합니다)?|있나요|있어요?|뭐야|뭐예요|뭔가요|어떻게|어디|좀|혹시|제발)/g, ' ')
  .replace(/[?？!.~]+/g, ' ').replace(/\s+/g, ' ').trim();
const stripTail = (s) => s.replace(/\s*(정류장|정류소)$/,'').replace(/(을|를|이|가|은|는|에|엔|으로|까지|행)$/,(m) => m).trim();
function cleanPlace(s) {
  s = stripJunk(s).replace(/(\s|^)(버스|노선|번호|정류장|정류소)(\s|$)/g, ' ').trim();
  s = s.replace(/(까지|으로|행)$/, '').trim();
  if (s.length > 2) s = s.replace(/(로|에|을|를)$/, '').trim();
  return s.replace(/^(저|제가|지금|여기서)\s+/, '').trim();
}

async function ask(bus, question) {
  const original = String(question ?? '').trim();
  if (!original) return { intent: 'help', params: {}, text: helpText(), data: null };
  const { day, rest: noDay } = extractDay(original);
  const { after, rest } = detectTime(noDay);
  const q = stripFillers(rest).replace(/\s+/g, ' ').trim();
  const done = async (intent, params, fnName, fn) => {
    const data = await fn(params);
    return { intent, params, data, text: formatters[fnName](data) };
  };

  // 주소 → 좌표
  if (looksLikeAddress(q.replace(/\s*(좌표|위도|경도|위치)\s*$/, '')) && /(좌표|위도|경도|위치)\s*(알려|은|는|이|가)?\s*$/.test(q)) {
    const address = q.replace(/\s*(의)?\s*(좌표|위도|경도|위치)\s*(알려|은|는|이|가)?\s*$/, '').trim();
    return done('geocode_address', { address }, 'geocodeAddress', (p) => bus.geocodeAddress(p));
  }
  if (NEAR.test(q)) {
    const addr = cleanPlace(q.replace(NEAR, ' ').replace(/(있는|가장|제일)/g, ' '));
    if (looksLikeAddress(addr)) {
      const data = await bus.nearestStops({ address: addr, radiusMeters: 500, limit: 6 });
      return { intent: 'nearest_stops', params: { address: addr }, data, text: (data.found ? `'${addr}' 기준\n` : '') + formatters.nearestStops(data) };
    }
  }

  // 좌표 근처 정류장
  const co = q.match(/(3[3-4]\.\d+)\s*[,\s/]\s*(12[5-7]\.\d+)/);
  if (co) return done('nearest_stops', { lat: +co[1], lng: +co[2] }, 'nearestStops', (p) => bus.nearestStops(p));

  const rm = q.match(/(\d{1,4}(?:-\d{1,2})?)\s*번/) || q.match(/^(\d{1,4}(?:-\d{1,2})?)(?:\s*(?:버스|노선))?[\s?]*$/);
  const route = rm?.[1];

  if (route && !/에서|부터|→|->/.test(q.replace(route, ''))) {
    if (KW_OPER.test(q)) return done('get_route', { route }, 'getRoute', (p) => bus.getRoute({ ...p, day }));
    if (KW_SCHED.test(q)) {
      const leftover = cleanPlace(q.replace(rm[0], ' ').replace(KW_SCHED_G, ' ').replace(/(에서|에|의|는|은|이|가)(\s|$)/g, ' '));
      const params = { route, ...(leftover.length >= 2 ? { stop: leftover } : {}), ...(day ? { day } : {}), ...(after ? { after } : {}) };
      return done('get_schedule', params, 'getSchedule', (p) => bus.getSchedule(p));
    }
    if (KW_STOPS.test(q) || PASS.test(q)) return done('list_route_stops', { route }, 'listRouteStops', (p) => bus.listRouteStops(p));
    return done('get_route', { route }, 'getRoute', (p) => bus.getRoute({ ...p, day }));
  }

  // A에서 B
  const od = q.match(/^(.+?)\s*(?:에서|부터|→|->|=>|~)\s*(.+)$/);
  if (od) {
    const A = cleanPlace(od[1]);
    let right = od[2];
    right = right.split(/\s(?:가는|가려|가고|가요|갈|가\s|가$|도착|이동|타|버스|노선|환승|알려|찾아|있|뭐|몇|방법|가장|제일|빠른|빨리|최단|길|경로|직행)/)[0];
    const B = cleanPlace(right);
    if (A.length >= 2 && B.length >= 2) {
      const common = { from: A, to: B, ...(day ? { day } : {}) };
      if (/(직행|환승\s*없이|갈아타지\s*않)/.test(q)) {
        const params = { ...common, ...(after ? { after } : {}) };
        const direct = await bus.findDirect(params);
        return { intent: 'find_direct_routes', params, data: direct, text: formatters.findDirect(direct) };
      }
      const params = { ...common, ...(after ? { depart: after } : {}) };
      const plan = await bus.planTrip(params);
      if (plan.found) return { intent: 'plan_trip', params, data: plan, text: formatters.planTrip(plan) };
      const direct = await bus.findDirect(common), tr = await bus.findTransfer({ from: A, to: B });
      return { intent: 'plan_trip', params, data: { plan, direct, transfer: tr }, text: formatters.planTrip(plan) + '\n\n[참고: 시각과 무관한 노선 조회]\n' + (direct.found && direct.count ? formatters.findDirect(direct) : formatters.findTransfer(tr)) };
    }
  }

  // 근처 정류장 (이름 기준)
  if (NEAR.test(q)) {
    const name = cleanPlace(q.replace(NEAR, ' ').replace(/(있는|가장|제일)/g, ' '));
    const ms = await bus.searchStops({ query: name, limit: 1, includeUnserved: true });
    if (ms.count) {
      const c = ms.stops[0];
      const data = await bus.nearestStops({ lat: c.lat, lng: c.lon, radiusMeters: 500, limit: 6 });
      return { intent: 'nearest_stops', params: { near: c.name }, data, text: `'${c.name}' 기준\n` + formatters.nearestStops(data) };
    }
  }

  // X 지나는 버스
  const pm = q.match(new RegExp('^(.+?)\\s*(?:을|를|에|엔|로|으로)?\\s*' + PASS.source));
  if (pm || /버스|노선/.test(q)) {
    const stop = cleanPlace(pm ? pm[1] : q);
    if (stop.length >= 2) {
      const data = await bus.routesAtStop({ stop });
      if (data.found) return { intent: 'routes_at_stop', params: { stop }, data, text: formatters.routesAtStop(data) };
    }
  }

  // 마지막 시도: 입력 전체를 정류장/노선 이름으로
  const name = cleanPlace(q);
  if (name.length >= 2) {
    const rs = await bus.searchRoutes({ query: name, limit: 10 });
    if (rs.total && rs.how.startsWith('노선번호')) return { intent: 'search_routes', params: { query: name }, data: rs, text: formatters.searchRoutes(rs) };
    const data = await bus.routesAtStop({ stop: name });
    if (data.found) return { intent: 'routes_at_stop', params: { stop: name }, data, text: formatters.routesAtStop(data) };
  }
  return { intent: 'help', params: {}, data: null, text: `질문을 이해하지 못했습니다.\n${helpText()}` };
}

function helpText() {
  return '이렇게 물어보세요:\n' + ASK_EXAMPLES.map((e) => `- ${e}`).join('\n');
}

// ───── tago.mjs ─────
// tago.mjs — 국토교통부(TAGO) 실시간 버스 정보 연동.
//   버스도착정보  https://apis.data.go.kr/1613000/ArvlInfoInqireService
//     getSttnAcctoArvlPrearngeInfoList            정류소별 도착예정정보 (cityCode, nodeId)
//     getSttnAcctoSpcifyRouteBusArvlPrearngeInfoList 정류소별 특정노선 도착예정정보 (cityCode, nodeId, routeId)
//   버스위치정보  https://apis.data.go.kr/1613000/BusLcInfoInqireService
//     getRouteAcctoBusLcList                      노선별 버스 위치 (cityCode, routeId)
//     getRouteAcctoSpcifySttnAccesBusLcInfo       노선별 특정정류소 접근 버스 위치 (cityCode, routeId, nodeId)
//   서비스키는 서버 비밀값 TAGO_SERVICE_KEY 에만 둡니다(코드·저장소에 넣지 않음).

const TAGO_BASE = 'https://apis.data.go.kr/1613000/ArvlInfoInqireService';
const TAGO_LOCATION_BASE = 'https://apis.data.go.kr/1613000/BusLcInfoInqireService';
const TAGO_JEJU_CITY_CODE = '39'; // 도시코드 목록 조회(getCtyCodeList) 실제 응답: 39 = 제주도
const TAGO_NO_KEY_MESSAGE = '실시간 버스 정보(국토교통부 TAGO)가 이 서버에 설정되어 있지 않습니다. 관리자가 Cloudflare Worker 비밀값 TAGO_SERVICE_KEY 를 등록하면 사용할 수 있습니다. 다른 도구(노선·정류장·시간표·길안내)는 그대로 쓸 수 있습니다.';

/** /health 용: TAGO 키가 설정되어 있는지 */
const tagoConfigured = (env = {}) => ['TAGO_SERVICE_KEY', 'TAGO_ARVL_KEY', 'TAGO_BUSLC_KEY', 'TAGO_STTN_KEY'].some((n) => !!normalizeServiceKeySafe(env?.[n]));
const normalizeServiceKeySafe = (v) => (v == null ? '' : String(v).trim());

/**
 * 기존 데이터(제주 BIS 정류장 id, 예: 405002036) → TAGO 정류소ID(nodeId).
 * 실제 호출로 확인: nodeId=JEB405002036 → 도착정보 반환, 405002036(접두어 없음) → 0건.
 * TAGO 제주 정류소ID = 'JEB' + 9자리 BIS 정류장 id. (전국 버스정류장 위치정보 2024-10-28 기준 제주 4,195개 모두 JEB405…/JEB406…)
 */
function toTagoNodeId(stopId) {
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
function parsePortalError(text) {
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
function itemsToArray(items) {
  if (!items || typeof items !== 'object') return [];
  const it = items.item;
  if (it == null || it === '') return [];
  return Array.isArray(it) ? it : [it];
}

const num = (v) => { if (v === undefined || v === null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const str = (v) => (v === undefined || v === null ? null : String(v));

/** TAGO 도착정보 항목 → 정리 */
function normalizeArrival(it) {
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
function normalizeLocation(it) {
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
function normalizeServiceKey(rawKey) {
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
function createTagoClient(env = {}, extra = {}) {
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
const TAGO_STATION_BASE = 'https://apis.data.go.kr/1613000/BusSttnInfoInqireService';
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
function _clearStationCache() { stationMemCache.clear(); }

const normStation = (it) => ({ nodeId: str(it.nodeid), name: it.nodenm ?? null, lat: num(it.gpslati), lon: num(it.gpslong), nodeNo: it.nodeno != null ? String(it.nodeno) : null, cityCode: it.citycode != null ? String(it.citycode) : null });
/** TAGO 정류소ID(JEB405002036) → 숫자 id. 형식이 다르면 null */
function fromTagoNodeId(nodeId) {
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
async function scheduledNextAtStop(bus, stopId, { routes: routeFilter, perRoute = 2, maxRoutes = 15, now = new Date() } = {}) {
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
async function routeDirectionsAtStop(bus, routeNo, stopId, { nextCount = 3 } = {}) {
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
async function resolvePlace(bus, place, { lat, lng } = {}) {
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
async function getRealtimeArrivals(bus, a = {}) {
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

function formatRealtimeArrivals(d) {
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
async function getRouteArrivalsNearPlace(bus, a = {}) {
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

function formatRouteArrivalsNearPlace(d) {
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
async function getBusLocations(bus, a = {}) {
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

function formatBusLocations(d) {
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
async function getRoutesThroughStop(bus, a = {}) {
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

function formatRoutesThroughStop(d) {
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

// ───── mcp-tools.mjs ─────
// mcp-tools.mjs — MCP 도구 정의 + JSON-RPC 처리기. Worker·stdio 서버·브라우저 데모가 함께 씁니다.



const SERVER_INFO = { name: 'jeju-bus-mcp', title: '제주 버스 노선 안내', version: '0.1.0' };
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS = '제주 버스 노선·정류장·시간표 질의 도구입니다. 데이터는 제주 버스 시뮬레이터 HTML에 내장된 값이며 실시간/공식 정보가 아닙니다. 요금 정보는 제공하지 않습니다. 실시간 도착 예정과 운행표가 다르면 TAGO 실시간이 우선입니다. 정류장별 실시간 도착 예정 정보는 get_realtime_arrivals(국토교통부 TAGO)로 조회합니다. 정류장 이름은 부분 일치(예: 제주시청, 중문, 제주공항)로 찾습니다.';

const DAY = { type: 'string', enum: ['weekday', 'weekend', 'all'], description: '요일 유형. weekday=평일, weekend=주말·공휴일(토·일), all=전체. 생략하면 오늘(Asia/Seoul) 기준' };
const S = (description) => ({ type: 'string', description });
const N = (description) => ({ type: 'number', description });

const TOOLS = [
  {
    name: 'ask', title: '한국어 질문으로 묻기',
    description: '한국어 자연어 질문을 해석해 알맞은 조회를 자동으로 실행합니다. 예: "202번 노선 정류장", "제주시청에서 중문 가는 가장 빠른 길", "9시에 공항에서 성산 가려면", "제주공항 지나는 버스", "202번 첫차 막차", "제주시청 근처 정류장". 어떤 도구를 써야 할지 모를 때 먼저 사용하세요.',
    inputSchema: { type: 'object', properties: { question: S('한국어 질문') }, required: ['question'] },
    run: async (bus, a) => { const r = await ask(bus, a.question); return { data: { intent: r.intent, params: r.params, result: r.data }, text: r.text }; },
  },
  {
    name: 'search_routes', title: '노선 검색',
    description: '노선번호(예: 202 → 202, 202-1 …), 노선 표기명, 노선 유형(급행·리무진·일반간선·간선·지선·읍면지선·관광지순환·심야버스·마을버스·자율주행), 또는 정류장 이름으로 노선 목록을 찾습니다. 인자를 모두 생략하면 전체 노선을 나열합니다.',
    inputSchema: { type: 'object', properties: { query: S('노선번호·표기명·정류장 이름 (선택)'), type: S('노선 유형 (선택)'), limit: N('최대 개수(기본 30)') } },
    run: async (bus, a) => { const d = await bus.searchRoutes(a); return { data: d, text: formatters.searchRoutes(d) }; },
  },
  {
    name: 'get_route', title: '노선 상세',
    description: '노선 하나의 유형, 표기명, 운수사(전화번호), 운행 패턴별 기점·종점·정류장 수·하루 운행횟수·첫차·막차를 알려줍니다.',
    inputSchema: { type: 'object', properties: { route: S('노선번호 (예: 202, 202-1, "202번")'), day: DAY }, required: ['route'] },
    run: async (bus, a) => { const d = await bus.getRoute(a); return { data: d, text: formatters.getRoute(d) }; },
  },
  {
    name: 'list_route_stops', title: '노선의 정류장 목록',
    description: '노선이 지나는 정류장을 운행 순서대로 알려줍니다(정류장 id·좌표 포함). 한 노선에 방향·변형 패턴이 여러 개면 pattern 번호로 고를 수 있습니다.',
    inputSchema: { type: 'object', properties: { route: S('노선번호'), pattern: N('패턴 번호(선택, get_route 의 index). 생략하면 모든 패턴') }, required: ['route'] },
    run: async (bus, a) => { const d = await bus.listRouteStops(a); return { data: d, text: formatters.listRouteStops(d) }; },
  },
  {
    name: 'search_stops', title: '정류장 검색',
    description: '정류장 이름(부분 일치, 한글 글자 일부만 맞아도 됨)으로 정류장을 찾고, 각 정류장에 서는 노선을 함께 돌려줍니다. 옵서버스(DRT) 정류장도 포함하려면 include_drt=true.',
    inputSchema: { type: 'object', properties: { query: S('정류장 이름 (예: 제주시청, 중문, 제주공항)'), limit: N('최대 개수(기본 10)'), includeUnserved: { type: 'boolean', description: '노선이 서지 않는 정류장도 포함(기본 false)' }, includeDrt: { type: 'boolean', description: '옵서버스 DRT 정류장도 검색(기본 false)' } }, required: ['query'] },
    run: async (bus, a) => { const d = await bus.searchStops(a); return { data: d, text: formatters.searchStops(d) }; },
  },
  {
    name: 'routes_at_stop', title: '정류장을 지나는 노선',
    description: '어떤 정류장(이름 부분 일치)에 서는 노선 목록과 진행 방향(종점)을 알려줍니다. 예: "제주공항 지나는 버스".',
    inputSchema: { type: 'object', properties: { stop: S('정류장 이름 또는 정류장 id'), limit: N('최대 노선 수(기본 40)') }, required: ['stop'] },
    run: async (bus, a) => { const d = await bus.routesAtStop(a); return { data: d, text: formatters.routesAtStop(d) }; },
  },
  {
    name: 'plan_trip', title: '최단시간 길 안내 (RAPTOR)',
    description: '출발지에서 도착지까지 가장 빨리 도착하는 버스 경로를 RAPTOR 알고리즘으로 계산합니다. 시뮬레이터에 내장된 실제 운행표(정류장별 통과 시각)를 쓰고, 300m 이내 정류장 사이 도보 환승과 환승 여유(기본 2분)를 반영합니다. 도착시각·환승횟수 파레토 최적 경로(탑승·하차 정류장과 시각, 도보, 대기시간)와 이후 출발 편을 돌려줍니다. from/to 는 정류장 이름(부분 일치) 또는 "위도,경도". depart 를 생략하면 지금(Asia/Seoul) 기준입니다. 운행표에 있는 정류장만 경로에 쓰입니다.',
    inputSchema: { type: 'object', properties: { from: S('출발지: 정류장 이름, "위도,경도", 또는 주소(예: 제주시청, "33.4996,126.5312", "제주시 문연로 6")'), to: S('도착지: 정류장 이름, "위도,경도", 또는 주소'), depart: S('출발 시각 HH:MM (생략하면 현재 시각, 한국 시간)'), day: DAY, maxTransfers: N('최대 환승 횟수(기본 3, 최대 6)'), maxWalkMeters: N('환승 도보 허용 거리 m(기본 300)'), accessMeters: N('좌표 입력 시 출발·도착 정류장까지 도보 반경 m(기본 500)'), walkSpeedKmh: N('도보 속도 km/h(기본 4.5)'), transferBufferMin: N('버스 환승 최소 여유 분(기본 2)'), count: N('이후 출발 편 개수(기본 2, 0~8)') }, required: ['from', 'to'] },
    run: async (bus, a) => { const d = await bus.planTrip(a); return { data: d, text: formatters.planTrip(d) }; },
  },
  {
    name: 'geocode_address', title: '주소 → 좌표 변환 (카카오)',
    description: '도로명주소·지번주소(또는 장소 이름)를 위도·경도로 바꾸고, 그 근처 버스 정류장을 알려줍니다. 서버에 카카오 REST API 키가 설정되어 있어야 합니다(사용자 키는 필요 없음). 예: "제주시 문연로 6", "제주시 연동 312-1". 지역명이 없으면 제주특별자치도로 보고 찾습니다.',
    inputSchema: { type: 'object', properties: { address: S('주소 또는 장소 이름 (예: 제주시 문연로 6)'), type: { type: 'string', enum: ['auto', 'road', 'parcel'], description: 'auto(기본): 주소 검색 후 없으면 장소(키워드) 검색, road: 도로명주소 결과 우선, parcel: 지번주소 결과 우선' }, radiusMeters: N('근처 정류장 반경 m(기본 500)'), limit: N('근처 정류장 최대 개수(기본 5)') }, required: ['address'] },
    run: async (bus, a) => { const d = await bus.geocodeAddress(a); return { data: d, text: formatters.geocodeAddress(d) }; },
  },
  {
    name: 'find_direct_routes', title: '직행 노선 찾기 (A → B, 보조)',
    description: '(시각과 무관한 보조 조회. 최단시간 경로는 plan_trip) 출발 정류장에서 도착 정류장까지 갈아타지 않고 가는 노선을 찾습니다(진행 방향 고려). 정거장 수, 예상 소요 분, 하루 운행횟수, 첫차·막차를 보여주고 after 를 주면 그 시각 이후 출발 시각을 알려줍니다.',
    inputSchema: { type: 'object', properties: { from: S('출발 정류장 이름'), to: S('도착 정류장 이름'), day: DAY, after: S('이 시각 이후 출발 편 (HH:MM, 선택)'), limit: N('최대 노선 수(기본 10)') }, required: ['from', 'to'] },
    run: async (bus, a) => { const d = await bus.findDirect(a); return { data: d, text: formatters.findDirect(d) }; },
  },
  {
    name: 'find_transfer_routes', title: '1회 환승 경로 찾기 (A → B, 보조)',
    description: '(보조 조회. 최단시간 경로는 plan_trip) 직행이 없을 때 1회 환승으로 갈 수 있는 노선 조합과 환승 정류장을 찾습니다(같은 정류장 또는 같은 이름·300m 이내 정류장에서 환승). 환승 대기시간은 계산하지 않습니다.',
    inputSchema: { type: 'object', properties: { from: S('출발 정류장 이름'), to: S('도착 정류장 이름'), limit: N('최대 경로 수(기본 8)'), maxWalkMeters: N('환승 시 허용 도보 거리 m(기본 300)') }, required: ['from', 'to'] },
    run: async (bus, a) => { const d = await bus.findTransfer(a); return { data: d, text: formatters.findTransfer(d) }; },
  },
  {
    name: 'nearest_stops', title: '좌표 근처 정류장',
    description: '위도·경도(또는 주소) 근처의 정류장을 가까운 순서로 알려줍니다(제주도 좌표: 위도 33.1~33.6, 경도 126.1~127.0).',
    inputSchema: { type: 'object', properties: { lat: N('위도'), lng: N('경도'), address: S('주소(위도·경도 대신, 서버에 카카오 REST API 키가 설정된 경우)'), radiusMeters: N('반경 m(기본 500)'), limit: N('최대 개수(기본 5)'), includeUnserved: { type: 'boolean' }, includeDrt: { type: 'boolean', description: '옵서버스 DRT 정류장도 포함' } }, required: [] },
    run: async (bus, a) => { const d = await bus.nearestStops(a); return { data: d, text: formatters.nearestStops(d) }; },
  },
  {
    name: 'get_schedule', title: '노선 시간표·첫차·막차·배차간격',
    description: '노선의 요일별 첫차·막차·하루 운행횟수·시간대별 운행횟수·평균 운행 간격(운행 시각에서 계산한 값)과 출발 시각표를 돌려줍니다. stop 을 주면 그 정류장 통과 시각 기준입니다. 공식 배차간격 자료가 아니라 시뮬레이터 운행표 기준입니다.',
    inputSchema: { type: 'object', properties: { route: S('노선번호'), stop: S('정류장 이름(선택, 생략 시 기점 출발 시각)'), pattern: N('패턴 번호(선택)'), day: DAY, after: S('이 시각 이후만 (HH:MM, 선택)'), limit: N('나열할 시각 수(기본 12)') }, required: ['route'] },
    run: async (bus, a) => { const d = await bus.getSchedule(a); return { data: d, text: formatters.getSchedule(d) }; },
  },
  {
    name: 'get_realtime_arrivals', title: '정류장 실시간 버스 도착정보 (TAGO)',
    description: '정류장(이름 부분 일치, 9자리 정류장 id, 또는 TAGO 정류소ID JEB…)에 곧 도착할 버스의 실시간 도착 예정 정보를 국토교통부 TAGO 버스도착정보 API로 조회합니다. 노선번호, 남은 정류장 수, 도착까지 남은 시간(분), 차량 유형(저상버스 등)을 도착이 빠른 순서로 돌려줍니다. 같은 이름의 방향별 정류장이 여러 곳이면 각각 조회합니다(최대 maxStops곳). route 로 특정 노선만 고를 수 있습니다. 실시간 정보가 없거나 도착 예정 버스가 없으면 시뮬레이터 운행표 기준의 다음 통과 예정 시각을 함께 보여 줍니다(실시간 아님). [우선순위] 시뮬레이터 운행표와 TAGO 실시간 도착 예정이 다르면 TAGO 실시간 정보가 우선입니다. 답할 때는 TAGO 도착 예정(source: tago)을 기준으로 하고, 운행표 시각(source: schedule)은 TAGO 실시간 정보가 없는 노선·정류장에 대한 대체 정보로만 안내하세요.',
    inputSchema: { type: 'object', properties: { stop: S('정류장 이름 또는 정류장 id (예: 제주시청(광양방면), 405002036)'), route: S('특정 노선만 보기 (예: 202, 여러 개는 쉼표로, 선택)'), maxStops: N('이름이 여러 정류장에 맞을 때 조회할 최대 정류장 수(기본 3, 최대 6)'), fallbackSchedule: { type: 'boolean', description: '운행표 기준 예정 시각을 참고로 함께 표시. 단 TAGO 실시간 정보가 있는 노선은 표시하지 않음(TAGO 우선). 생략하면 TAGO 정보가 없는 노선만 운행표로 보충' }, includeBusLocation: { type: 'boolean', description: '도착 예정 버스(최대 5개 노선)의 접근 위치(TAGO 버스위치정보)도 조회(기본 false)' } }, required: ['stop'] },
    openWorld: true,
    run: async (bus, a) => { const d = await getRealtimeArrivals(bus, a); return { data: d, text: formatRealtimeArrivals(d) }; },
  },
  {
    name: 'get_route_arrivals_near_place', title: '장소 주변 정류장 + 노선 방향·행선지·실시간 도착 (TAGO)',
    description: '사용자가 말한 장소(정류장 이름, 장소명·주소, 또는 "위도,경도") 주변의 정류장을 거리순으로 찾고, route 를 주면 그 노선이 서는 주변 정류장마다 정류장 위치(좌표·거리·도보 시간), 운행 방향(~방면), 다음 정류장, 행선지(종점), 실시간 도착 예정 시간(분)과 남은 정류장 수, 접근 중인 버스 위치를 알려줍니다. route 를 생략하면 주변 정류장별 도착 예정 버스 전체를 보여 줍니다. 실시간 정보가 없으면 시뮬레이터 운행표 기준 예정 시각을 대신 보여 줍니다. 예: "제주시청 근처에서 312번 언제 와?", "중문에서 600번 공항 방향". [우선순위] 시뮬레이터 운행표와 TAGO 실시간 도착 예정이 다르면 TAGO 실시간 정보가 우선입니다. 답할 때는 TAGO 도착 예정(source: tago)을 기준으로 하고, 운행표 시각(source: schedule)은 TAGO 실시간 정보가 없는 노선·정류장에 대한 대체 정보로만 안내하세요.',
    inputSchema: { type: 'object', properties: { place: S('장소: 정류장 이름, 장소명·주소, 또는 "위도,경도" (예: 제주시청, 제주국제공항, 제주시 문연로 6)'), lat: N('위도 (place 대신)'), lng: N('경도 (place 대신)'), route: S('버스 노선번호 (예: 312, 여러 개는 쉼표로, 선택)'), radiusMeters: N('주변 검색 반경 m (기본 600, 100~3000)'), maxStops: N('보여 줄 정류장 수 (기본 4, 최대 8)'), includeBusLocation: { type: 'boolean', description: '접근 중인 버스 위치 포함 (route 가 있을 때 기본 true)' }, fallbackSchedule: { type: 'boolean', description: '운행표 기준 예정 시각을 참고로 함께 표시. 단 TAGO 실시간 정보가 있는 노선은 표시하지 않음(TAGO 우선)' } } },
    openWorld: true,
    run: async (bus, a) => { const d = await getRouteArrivalsNearPlace(bus, a); return { data: d, text: formatRouteArrivalsNearPlace(d) }; },
  },
  {
    name: 'get_bus_locations', title: '노선 실시간 버스 위치 (TAGO)',
    description: '노선에서 지금 운행 중인 버스들의 실시간 위치(차량번호, 현재 정류소명·순서, 위도·경도)를 국토교통부 TAGO 버스위치정보 API로 조회합니다. stop 을 주면 그 정류장으로 접근 중인 버스의 위치와 정류장까지 직선거리도 알려줍니다. TAGO 노선ID는 그 노선이 서는 정류장의 도착정보에서 자동으로 찾습니다.',
    inputSchema: { type: 'object', properties: { route: S('노선번호 (예: 312)'), stop: S('접근 버스 위치를 볼 정류장 이름 또는 id (선택)'), routeId: S('TAGO 노선ID (선택, 예: JEB405131201. 알고 있을 때만)') }, required: ['route'] },
    openWorld: true,
    run: async (bus, a) => { const d = await getBusLocations(bus, a); return { data: d, text: formatBusLocations(d) }; },
  },
  {
    name: 'get_routes_through_stop', title: '정류장을 지나는 노선 (TAGO 정류소정보)',
    description: '정류장(이름, 9자리 id, 또는 TAGO 정류소ID JEB…)을 지나는 노선 목록을 국토교통부 TAGO 버스정류소정보(정류소별경유노선)로 조회합니다. 노선마다 TAGO 노선ID, 기점, 종점을 보여 주고, 내장 데이터의 경유 노선과 다른 점을 알려줍니다. 내장 데이터에 없는 정류장도 TAGO 에서 찾아봅니다.',
    inputSchema: { type: 'object', properties: { stop: S('정류장 이름 또는 정류장 id (예: 제주시청(광양방면), 405002036)') }, required: ['stop'] },
    openWorld: true,
    run: async (bus, a) => { const d = await getRoutesThroughStop(bus, a); return { data: d, text: formatRoutesThroughStop(d) }; },
  },
  {
    name: 'about_data', title: '데이터 안내',
    description: '이 서버가 담고 있는 데이터의 규모(노선·정류장 수), 원본 파일, 한계(요금·실시간 정보 없음)를 알려줍니다.',
    inputSchema: { type: 'object', properties: {} },
    run: async (bus) => { const d = await bus.info(); return { data: d, text: formatters.info(d) + '\n\n' + helpText() }; },
  },
];

const toolListForMcp = () => TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: !!t.openWorld } }));

function coerce(schema, args) {
  const out = {}; args = args && typeof args === 'object' ? args : {};
  for (const [k, def] of Object.entries(schema.properties || {})) {
    let v = args[k]; if (v === undefined || v === null || v === '') continue;
    if (def.type === 'number') { v = Number(v); if (!Number.isFinite(v)) throw new Error(`'${k}' 는 숫자여야 합니다`); }
    else if (def.type === 'boolean') v = v === true || v === 'true';
    else v = String(v);
    out[k] = v;
  }
  for (const r of schema.required || []) if (out[r] === undefined) throw new Error(`필수 인자 '${r}' 가 없습니다`);
  return out;
}

/** 도구 하나 실행 → MCP tools/call 결과 */
async function callTool(bus, name, args) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { isError: true, content: [{ type: 'text', text: `알 수 없는 도구: ${name}` }] };
  try {
    const { data, text } = await tool.run(bus, coerce(tool.inputSchema, args));
    return { content: [{ type: 'text', text }], structuredContent: data && typeof data === 'object' && !Array.isArray(data) ? data : { result: data } };
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: '오류: ' + (e?.message || e) }] };
  }
}

const rpcErr = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

/** JSON-RPC 메시지 1개 처리. 알림이면 null */
async function handleRpc(bus, msg) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    if (msg && msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) return null; // 클라이언트의 응답
    return rpcErr(msg?.id, -32600, 'Invalid Request');
  }
  const { id, method, params } = msg;
  const isNotification = id === undefined;
  try {
    switch (method) {
      case 'initialize': {
        const want = params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOLS.includes(want) ? want : SUPPORTED_PROTOCOLS[0];
        return { jsonrpc: '2.0', id, result: { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS } };
      }
      case 'ping': return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list': return { jsonrpc: '2.0', id, result: { tools: toolListForMcp() } };
      case 'tools/call': {
        if (!params?.name) return rpcErr(id, -32602, 'name 이 필요합니다');
        return { jsonrpc: '2.0', id, result: await callTool(bus, params.name, params.arguments) };
      }
      case 'resources/list': return { jsonrpc: '2.0', id, result: { resources: [] } };
      case 'resources/templates/list': return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };
      case 'prompts/list': return { jsonrpc: '2.0', id, result: { prompts: [] } };
      default:
        if (isNotification || method.startsWith('notifications/')) return null;
        return rpcErr(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    return isNotification ? null : rpcErr(id, -32603, String(e?.message || e));
  }
}

// ───── mcp-client.mjs ─────
// mcp-client.mjs — 브라우저(file:// 포함)에서 쓰는 최소 MCP Streamable HTTP 클라이언트. 의존성 없음.
class McpHttpClient {
  /** @param {string} url  예: https://jeju-bus-mcp.<계정>.workers.dev/mcp */
  constructor(url, { fetchImpl, clientInfo = { name: 'jeju-bus-demo', version: '0.1.0' } } = {}) {
    this.url = url; this.fetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    this.clientInfo = clientInfo; this.sessionId = null; this.protocolVersion = null; this._id = 0; this._init = null;
  }
  async _post(body) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    if (this.protocolVersion) headers['MCP-Protocol-Version'] = this.protocolVersion;
    const res = await this.fetch(this.url, { method: 'POST', headers, body: JSON.stringify(body) });
    const sid = res.headers.get('Mcp-Session-Id'); if (sid) this.sessionId = sid;
    if (res.status === 202) return null;
    if (!res.ok) throw new Error(`MCP 서버 응답 오류 ${res.status}`);
    const ct = res.headers.get('Content-Type') || '';
    const text = await res.text();
    let msg;
    if (ct.includes('text/event-stream')) {
      const datas = text.split(/\r?\n\r?\n/).map((ev) => ev.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n')).filter(Boolean);
      const parsed = datas.map((d) => JSON.parse(d));
      msg = parsed.find((m) => m.id === body.id) || parsed.at(-1);
    } else msg = JSON.parse(text);
    if (msg?.error) throw new Error(msg.error.message || 'MCP 오류');
    return msg;
  }
  async _rpc(method, params) { return (await this._post({ jsonrpc: '2.0', id: ++this._id, method, params }))?.result; }
  async initialize() {
    if (!this._init) this._init = (async () => {
      const r = await this._rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: this.clientInfo });
      this.protocolVersion = r.protocolVersion;
      await this._post({ jsonrpc: '2.0', method: 'notifications/initialized' });
      return r;
    })();
    return this._init;
  }
  async listTools() { await this.initialize(); return (await this._rpc('tools/list', {})).tools; }
  async callTool(name, args = {}) { await this.initialize(); return this._rpc('tools/call', { name, arguments: args }); }
  /** 도구 결과의 텍스트만 */
  async callToolText(name, args) { const r = await this.callTool(name, args); return r.content.map((c) => c.text).join('\n'); }
}

global.JejuBus = { KAKAO_ADDRESS_URL, KAKAO_KEYWORD_URL, kakaoErrorKo, createKakaoGeocoder, DEFAULT_DOMAIN, GEOCODE_URL, SEARCH_URL, JEJU_BBOX, JEJU_SEARCH_BBOX_STR, inJeju, NO_KEY_MESSAGE, OFFLINE_MESSAGE, looksLikeAddress, withJejuPrefix, createGeocoder, selectGeocoder, geocoderProvider, buildRaptorIndex, raptor, bundleLoader, urlLoader, haversine, fmtTime, parseTime, todayDayType, nowSeoul, createBus, STOP_NOTE, formatters, ASK_EXAMPLES, ask, helpText, TAGO_BASE, TAGO_LOCATION_BASE, TAGO_JEJU_CITY_CODE, TAGO_NO_KEY_MESSAGE, tagoConfigured, toTagoNodeId, parsePortalError, itemsToArray, normalizeArrival, normalizeLocation, normalizeServiceKey, createTagoClient, TAGO_STATION_BASE, _clearStationCache, fromTagoNodeId, scheduledNextAtStop, routeDirectionsAtStop, resolvePlace, getRealtimeArrivals, formatRealtimeArrivals, getRouteArrivalsNearPlace, formatRouteArrivalsNearPlace, getBusLocations, formatBusLocations, getRoutesThroughStop, formatRoutesThroughStop, SERVER_INFO, SUPPORTED_PROTOCOLS, INSTRUCTIONS, TOOLS, toolListForMcp, callTool, handleRpc, McpHttpClient };
})(typeof globalThis !== 'undefined' ? globalThis : window);
