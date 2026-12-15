// kakao-geocode.mjs — 카카오 로컬(Local) API로 주소·장소 이름을 위도·경도로 바꿉니다.
// 키(KAKAO_REST_KEY, REST API 키)는 서버(Worker 비밀값 또는 stdio 환경변수)에만 두고, 요청 헤더 Authorization: KakaoAK <키> 로 보냅니다.
// 변환 결과는 저장·캐시하지 않습니다.
// 참고 문서:
//   로컬 API: https://developers.kakao.com/docs/latest/ko/local/dev-guide
//   카카오맵 사용 설정/쿼터: https://developers.kakao.com/docs/ko/kakaomap/common

import { inJeju, withJejuPrefix, JEJU_SEARCH_BBOX_STR, NO_KEY_MESSAGE } from './geocode.mjs';

export const KAKAO_ADDRESS_URL = 'https://dapi.kakao.com/v2/local/search/address.json';
export const KAKAO_KEYWORD_URL = 'https://dapi.kakao.com/v2/local/search/keyword.json';

const kclean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** 카카오 오류 응답(HTTP 상태 + {errorType, message})을 한국어로 */
export function kakaoErrorKo(status, body) {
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
export function createKakaoGeocoder(opts = {}) {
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
