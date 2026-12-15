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
      return { 노선수: m.routeCount, 운행패턴수: m.patternCount, 운행횟수: m.tripCount, 정류장수: m.stopCount, 노선이_정차하는_정류장수: m.servedStopCount, 노선유형: m.routeTypes, 요일구분: m.dayTypes, 시간단위: m.timeUnit, 원본: m.generatedFrom, 시뮬레이터버전: m.simVersionHint, 안내: m.notice };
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

// ───── mcp-tools.mjs ─────
// mcp-tools.mjs — MCP 도구 정의 + JSON-RPC 처리기. Worker·stdio 서버·브라우저 데모가 함께 씁니다.


const SERVER_INFO = { name: 'jeju-bus-mcp', title: '제주 버스 노선 안내', version: '0.1.0' };
const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS = '제주 버스 노선·정류장·시간표 질의 도구입니다. 데이터는 제주 버스 시뮬레이터 HTML에 내장된 값이며 실시간/공식 정보가 아닙니다. 요금·실시간 도착 정보는 제공하지 않습니다. 정류장 이름은 부분 일치(예: 제주시청, 중문, 제주공항)로 찾습니다.';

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
    name: 'about_data', title: '데이터 안내',
    description: '이 서버가 담고 있는 데이터의 규모(노선·정류장 수), 원본 파일, 한계(요금·실시간 정보 없음)를 알려줍니다.',
    inputSchema: { type: 'object', properties: {} },
    run: async (bus) => { const d = await bus.info(); return { data: d, text: formatters.info(d) + '\n\n' + helpText() }; },
  },
];

const toolListForMcp = () => TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } }));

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

global.JejuBus = { KAKAO_ADDRESS_URL, KAKAO_KEYWORD_URL, kakaoErrorKo, createKakaoGeocoder, DEFAULT_DOMAIN, GEOCODE_URL, SEARCH_URL, JEJU_BBOX, JEJU_SEARCH_BBOX_STR, inJeju, NO_KEY_MESSAGE, OFFLINE_MESSAGE, looksLikeAddress, withJejuPrefix, createGeocoder, selectGeocoder, geocoderProvider, buildRaptorIndex, raptor, bundleLoader, urlLoader, haversine, fmtTime, parseTime, todayDayType, nowSeoul, createBus, STOP_NOTE, formatters, ASK_EXAMPLES, ask, helpText, SERVER_INFO, SUPPORTED_PROTOCOLS, INSTRUCTIONS, TOOLS, toolListForMcp, callTool, handleRpc, McpHttpClient };
})(typeof globalThis !== 'undefined' ? globalThis : window);
