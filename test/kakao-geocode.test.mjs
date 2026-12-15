// 주소→좌표 변환(카카오 로컬 API) — 문서에 나온 응답 형태로 만든 가짜(mock) 응답으로 검사합니다. 실제 카카오는 호출하지 않습니다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBus } from './helpers.mjs';
import { createKakaoGeocoder, kakaoErrorKo } from '../docs/lib/kakao-geocode.mjs';
import { selectGeocoder, geocoderProvider } from '../docs/lib/geocode.mjs';
import { callTool } from '../docs/lib/mcp-tools.mjs';
import { ask } from '../docs/lib/ask.mjs';
import worker from '../worker/src/index.js';

// 문서(주소로 좌표 변환) 응답 형태
const addrDoc = (x, y, road, jibun, type = 'ROAD_ADDR', building = '') => ({
  address_name: type === 'REGION_ADDR' ? jibun : road, address_type: type, x: String(x), y: String(y),
  address: jibun ? { address_name: jibun, region_1depth_name: '제주특별자치도' } : null,
  road_address: road ? { address_name: road, building_name: building, zone_no: '63122' } : null,
});
const addrOk = (docs) => ({ meta: { total_count: docs.length, pageable_count: docs.length, is_end: true }, documents: docs });
// 문서(키워드로 장소 검색) 응답 형태
const kwDoc = (name, x, y, road, parcel) => ({ id: '1', place_name: name, category_name: '여행 > 관광,명소', address_name: parcel, road_address_name: road, x: String(x), y: String(y), place_url: 'http://place.map.kakao.com/1', distance: '' });
const kwOk = (docs) => ({ meta: { total_count: docs.length, pageable_count: docs.length, is_end: true, same_name: null }, documents: docs });

const CITY_HALL = { lng: 126.5312, lat: 33.4996 };

function mockFetch(handler) {
  const calls = [];
  const f = async (url, init = {}) => {
    const u = new URL(url); calls.push({ u, init });
    const r = handler(u, init);
    if (r instanceof Error) throw r;
    if (r && r.__status) return new Response(JSON.stringify(r.body), { status: r.__status, headers: { 'Content-Type': 'application/json' } });
    return new Response(JSON.stringify(r), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  f.calls = calls;
  return f;
}
const httpErr = (status, body) => ({ __status: status, body });
const isKeyword = (u) => u.pathname.includes('/keyword');

test('카카오: 도로명주소 → 좌표, 요청 URL·헤더·파라미터', async () => {
  const f = mockFetch(() => addrOk([addrDoc(CITY_HALL.lng, CITY_HALL.lat, '제주특별자치도 제주시 문연로 6', '제주특별자치도 제주시 연동 312-1', 'ROAD_ADDR', '제주특별자치도청')]));
  const g = createKakaoGeocoder({ key: 'TESTKEY', fetchImpl: f });
  const r = await g.geocode('제주시 문연로 6');
  assert.ok(r.found && r.matchType === 'road' && r.inJeju && r.provider === 'kakao');
  assert.equal(r.lat, CITY_HALL.lat); assert.equal(r.lng, CITY_HALL.lng);
  assert.equal(r.address, '제주특별자치도 제주시 문연로 6');
  const { u, init } = f.calls[0];
  assert.equal(u.origin + u.pathname, 'https://dapi.kakao.com/v2/local/search/address.json');
  assert.equal(u.searchParams.get('query'), '제주시 문연로 6');
  assert.equal(u.searchParams.get('analyze_type'), 'similar');
  assert.equal(init.headers.Authorization, 'KakaoAK TESTKEY');
  assert.equal(u.searchParams.get('key'), null); // 키는 URL 이 아니라 헤더로
});

test('카카오: 지번주소, 지역명 없으면 제주특별자치도 접두어, type=parcel 우선', async () => {
  const f = mockFetch(() => addrOk([
    addrDoc(126.53, 33.5, '제주특별자치도 제주시 연동7길 1', '', 'ROAD_ADDR'),
    addrDoc(CITY_HALL.lng, CITY_HALL.lat, '', '제주특별자치도 제주시 연동 312-1', 'REGION_ADDR'),
  ]));
  const g = createKakaoGeocoder({ key: 'K', fetchImpl: f });
  const r = await g.geocode('연동 312-1', { type: 'parcel' });
  assert.ok(r.found && r.matchType === 'parcel');
  assert.equal(r.address, '제주특별자치도 제주시 연동 312-1');
  assert.equal(f.calls[0].u.searchParams.get('query'), '제주특별자치도 연동 312-1');
});

test('카카오: 주소 결과 없음 → 키워드(장소) 검색, rect 로 제주 한정', async () => {
  const f = mockFetch((u) => (isKeyword(u) ? kwOk([kwDoc('동문재래시장', 126.5275, 33.5119, '제주특별자치도 제주시 관덕로14길 20', '제주특별자치도 제주시 일도일동 1156')]) : addrOk([])));
  const r = await createKakaoGeocoder({ key: 'K', fetchImpl: f }).geocode('동문재래시장');
  assert.ok(r.found && r.matchType === 'place' && r.name === '동문재래시장');
  const s = f.calls.at(-1).u;
  assert.equal(s.origin + s.pathname, 'https://dapi.kakao.com/v2/local/search/keyword.json');
  assert.equal(s.searchParams.get('rect'), '126.1,33.1,127.0,33.6');
  assert.deepEqual(r.tried, ['ADDRESS', 'KEYWORD']);
});

test('카카오: 둘 다 결과 없음', async () => {
  const f = mockFetch((u) => (isKeyword(u) ? kwOk([]) : addrOk([])));
  const r = await createKakaoGeocoder({ key: 'K', fetchImpl: f }).geocode('제주시 없는로 9999');
  assert.ok(!r.found && /찾지 못했습니다/.test(r.message));
});

test('카카오: 오류 401·403(카카오맵 꺼짐)·429·시간초과', async () => {
  const mk = (status, body) => createKakaoGeocoder({ key: 'BAD', fetchImpl: mockFetch(() => httpErr(status, body)) });
  let r = await mk(401, { errorType: 'AccessDeniedError', message: 'wrong appKey(x) format' }).geocode('제주시 문연로 6');
  assert.ok(!r.found && /REST API 키/.test(r.message));
  r = await mk(403, { errorType: 'NotAuthorizedError', message: 'App(제주버스MCP) disabled OPEN_MAP_AND_LOCAL service.' }).geocode('제주시 문연로 6');
  assert.ok(!r.found && r.message.includes('카카오 디벨로퍼스 앱 설정에서 카카오맵 사용 설정을 켜야 합니다'));
  r = await mk(429, {}).geocode('제주시 문연로 6');
  assert.ok(!r.found && /한도/.test(r.message));
  const slow = createKakaoGeocoder({ key: 'K', timeoutMs: 30, fetchImpl: (url, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))) });
  r = await slow.geocode('제주시 문연로 6');
  assert.ok(!r.found && /초 안에/.test(r.message));
  assert.match(kakaoErrorKo(500, null), /HTTP 500/);
});

test('카카오: 제주 밖 결과는 inJeju=false 와 경고', async () => {
  const f = mockFetch((u) => (isKeyword(u) ? kwOk([]) : addrOk([addrDoc(126.978, 37.5665, '서울특별시 중구 세종대로 110', '서울특별시 중구 태평로1가 31')])));
  const r = await createKakaoGeocoder({ key: 'K', fetchImpl: f }).geocode('서울특별시 중구 세종대로 110');
  assert.ok(r.found && r.inJeju === false && r.warning);
});

test('변환기 선택: 카카오 우선, 카카오 없고 브이월드만 있으면 브이월드', () => {
  assert.equal(geocoderProvider({}), false);
  assert.equal(geocoderProvider({ KAKAO_REST_KEY: 'a' }), 'kakao');
  assert.equal(geocoderProvider({ VWORLD_KEY: 'b' }), 'vworld');
  assert.equal(geocoderProvider({ KAKAO_REST_KEY: 'a', VWORLD_KEY: 'b' }), 'kakao');
  assert.equal(selectGeocoder({ VWORLD_KEY: 'b' }).provider, 'vworld');
  assert.equal(selectGeocoder({ KAKAO_REST_KEY: 'a', VWORLD_KEY: 'b' }).provider, 'kakao');
  assert.equal(selectGeocoder({}).available, false);
});

test('도구: 카카오 변환기로 geocode_address·plan_trip·ask 가 주소를 받음', async () => {
  const bus = makeBus();
  const f = mockFetch((u) => (isKeyword(u) ? kwOk([]) : addrOk([addrDoc(CITY_HALL.lng, CITY_HALL.lat, '제주특별자치도 제주시 문연로 6', '제주특별자치도 제주시 연동 312-1')])));
  bus.geocoder = createKakaoGeocoder({ key: 'K', fetchImpl: f });
  let r = await callTool(bus, 'geocode_address', { address: '제주시 문연로 6' });
  assert.ok(!r.isError && r.structuredContent.found && r.structuredContent.nearestStops.length > 0);
  const a = await ask(bus, '평일 9시에 제주시 문연로 6에서 중문 가는 가장 빠른 길');
  assert.match(a.text, /최단시간 경로/);
});

test('Worker: KAKAO_REST_KEY 로 지오코딩, /health 에 제공자 표시, 키 노출 없음', async () => {
  const realFetch = globalThis.fetch;
  const f = mockFetch((u) => (isKeyword(u) ? kwOk([]) : addrOk([addrDoc(CITY_HALL.lng, CITY_HALL.lat, '제주특별자치도 제주시 연사길 89-7', '')])));
  globalThis.fetch = f;
  try {
    const rpc = (env, name, args) => worker.fetch(new Request('http://x/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }), env).then((r) => r.json());
    const health = (env) => worker.fetch(new Request('http://x/health'), env).then((r) => r.json());
    assert.equal((await health({})).geocoder, false);
    let j = await rpc({}, 'geocode_address', { address: '제주시 연사길 89-7' });
    assert.match(j.result.content[0].text, /KAKAO_REST_KEY/);
    assert.equal(f.calls.length, 0);

    const env = { KAKAO_REST_KEY: 'KAKAOSECRET', VWORLD_KEY: 'VWSECRET' };
    assert.equal((await health(env)).geocoder, 'kakao');
    j = await rpc(env, 'geocode_address', { address: '제주시 연사길 89-7' });
    assert.ok(j.result.structuredContent.found, j.result.content[0].text);
    assert.equal(f.calls[0].u.hostname, 'dapi.kakao.com');
    assert.equal(f.calls[0].init.headers.Authorization, 'KakaoAK KAKAOSECRET');
    j = await rpc(env, 'ask', { question: '평일 9시에 제주시 연사길 89-7에서 중문 가는 가장 빠른 길' });
    assert.match(j.result.content[0].text, /최단시간 경로/);
    assert.ok(!JSON.stringify(j).includes('KAKAOSECRET') && !JSON.stringify(j).includes('VWSECRET'));
    assert.equal((await health({ VWORLD_KEY: 'VWSECRET' })).geocoder, 'vworld');
  } finally { globalThis.fetch = realFetch; }
});
