// geocode.mjs — 브이월드(VWorld) 지오코더/검색 API로 주소·장소 이름을 위도·경도로 바꿉니다.
// 키(VWORLD_KEY)는 서버(Worker 비밀값 또는 stdio 환경변수)에만 둡니다.
// 브이월드 이용 조건(결과는 실시간으로만 사용, 별도 저장장치·DB 저장 금지)에 따라 결과를 저장·캐시하지 않습니다.
// 참고 문서:
//   Geocoder API 2.0: https://www.vworld.kr/dev/v4dv_geocoderguide2_s001.do
//   검색 API 2.0:     https://www.vworld.kr/dev/v4dv_search2_s001.do

export const DEFAULT_DOMAIN = 'https://jeju-bus-mcp.hjs1118.workers.dev';
export const GEOCODE_URL = 'https://api.vworld.kr/req/address';
export const SEARCH_URL = 'https://api.vworld.kr/req/search';
// 제주 범위(본섬 + 추자도·우도·마라도 포함하도록 여유를 둔 상자)
export const JEJU_BBOX = { minLat: 33.1, maxLat: 34.05, minLng: 126.08, maxLng: 127.0 };
// 장소 검색(bbox)용: 본섬 범위
export const JEJU_SEARCH_BBOX_STR = '126.1,33.1,127.0,33.6';
export const inJeju = (lat, lng) => lat >= JEJU_BBOX.minLat && lat <= JEJU_BBOX.maxLat && lng >= JEJU_BBOX.minLng && lng <= JEJU_BBOX.maxLng;

export const NO_KEY_MESSAGE = '주소→좌표 변환(카카오 로컬 API)이 이 서버에 설정되어 있지 않습니다. 관리자가 Cloudflare Worker 비밀값 KAKAO_REST_KEY 를 등록하면 사용할 수 있습니다. 다른 도구(노선·정류장·시간표·길안내)는 그대로 쓸 수 있고, 길안내의 출발지·도착지는 정류장 이름이나 "위도,경도"로 입력하세요.';
export const OFFLINE_MESSAGE = '주소→좌표 변환은 서버(Cloudflare Worker 또는 키가 설정된 stdio 서버)에서만 됩니다. 브라우저 오프라인 데이터로는 주소를 좌표로 바꿀 수 없습니다. 정류장 이름이나 "위도,경도"로 입력하세요.';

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
export function looksLikeAddress(s) {
  const t = String(s ?? '').trim();
  if (!t || /^\s*-?\d{1,3}\.\d+\s*[,\s]\s*-?\d{1,3}\.\d+\s*$/.test(t)) return false;
  // 도로명 + 건물번호: 문연로 6, 중앙로 100, 한림중앙로 12-3, 1100로 2897, 문연로6
  if (/[가-힣0-9]+(로|길)\s*\d+(-\d+)?(?!\d)/.test(t)) return true;
  // 지번: 연동 312-1, 애월읍 광령리 123, 이도2동 1176-1, 산 12 (동/리/가 + 번지, 끝에 '번지' 허용)
  if (/(^|\s)[가-힣]+\d*(동|리|가)\s*(산\s*)?\d+(-\d+)?\s*(번지)?\s*$/.test(t)) return true;
  return false;
}

/** 지역명이 없으면 '제주특별자치도'를 앞에 붙입니다(제주로 한정). */
export function withJejuPrefix(address) {
  const t = String(address ?? '').trim().replace(/\s+/g, ' ');
  if (/^(제주|서귀포)/.test(t) || /(^|\s)(제주시|서귀포시)(\s|$)/.test(t)) return { address: t, prefixed: false };
  if (/^(서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충청|충북|충남|전라|전북|전남|경상|경북|경남)/.test(t)) return { address: t, prefixed: false, otherRegion: true };
  return { address: '제주특별자치도 ' + t, prefixed: true };
}

import { createKakaoGeocoder } from './kakao-geocode.mjs';

const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * @param {{key?:string, domain?:string, fetchImpl?:Function, timeoutMs?:number, }} opts
 */
export function createGeocoder(opts = {}) {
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
export function selectGeocoder(env = {}, extra = {}) {
  const kakao = env?.KAKAO_REST_KEY ? String(env.KAKAO_REST_KEY).trim() : '';
  const vworld = env?.VWORLD_KEY ? String(env.VWORLD_KEY).trim() : '';
  if (!kakao && vworld) { const g = createGeocoder({ key: vworld, domain: env?.VWORLD_DOMAIN, ...extra }); g.provider = 'vworld'; return g; }
  const g = createKakaoGeocoder({ key: kakao, ...extra });
  if (!kakao) g.available = false;
  return g;
}
/** /health 표시용: "kakao" | "vworld" | false */
export function geocoderProvider(env = {}) {
  if (env?.KAKAO_REST_KEY && String(env.KAKAO_REST_KEY).trim()) return 'kakao';
  if (env?.VWORLD_KEY && String(env.VWORLD_KEY).trim()) return 'vworld';
  return false;
}
