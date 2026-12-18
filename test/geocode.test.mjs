// 주소→좌표 변환(브이월드) — 문서에 나온 응답 형태로 만든 가짜(mock) 응답으로 검사합니다. 실제 브이월드는 호출하지 않습니다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBus } from './helpers.mjs';
import { createGeocoder, looksLikeAddress, withJejuPrefix } from '../docs/lib/geocode.mjs';
import { callTool, TOOLS } from '../docs/lib/mcp-tools.mjs';
import { ask } from '../docs/lib/ask.mjs';
import worker from '../worker/src/index.js';

// 문서(Geocoder API 2.0) 응답 형태
const geoOk = (x, y, text) => ({ response: { service: { name: 'address', version: '2.0', operation: 'getcoord' }, status: 'OK', input: { type: 'road', address: text }, refined: { text, structure: { level1: '제주특별자치도' } }, result: { crs: 'EPSG:4326', point: { x: String(x), y: String(y) } } } });
const notFound = { response: { service: { name: 'address', version: '2.0', operation: 'getcoord' }, status: 'NOT_FOUND' } };
const errResp = (code, text) => ({ response: { status: 'ERROR', error: { level: '2', code, text } } });
// 문서(검색 API 2.0) 장소 응답 형태
const placeOk = (items) => ({ response: { service: { name: 'search', version: '2.0', operation: 'search' }, status: 'OK', record: { total: String(items.length), current: String(items.length) }, page: { total: '1', current: '1', size: '10' }, result: { crs: 'EPSG:4326', type: 'place', items } } });

// 제주도청: 문연로 6 근처(가상 좌표가 아니라 실제 위치 근처 값)
const CITY_HALL = { lng: 126.5312, lat: 33.4996 };

function mockFetch(handler) {
  const calls = [];
  const f = async (url) => {
    const u = new URL(url); calls.push(u);
    const body = handler(u);
    if (body instanceof Error) throw body;
    return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  f.calls = calls;
  return f;
}
const typeOf = (u) => u.searchParams.get('type');

test('주소 판별과 제주 접두어', () => {
  for (const s of ['제주시 문연로 6', '문연로 6', '이도2동 1176-1', '연동 312-1번지', '서귀포시 중문관광로 72번길 35']) assert.ok(looksLikeAddress(s), s);
  for (const s of ['제주시청', '중문', '제주공항', '성산일출봉', '33.4996,126.5312']) assert.ok(!looksLikeAddress(s), s);
  assert.equal(withJejuPrefix('문연로 6').address, '제주특별자치도 문연로 6');
  assert.equal(withJejuPrefix('제주시 문연로 6').address, '제주시 문연로 6');
});

test('도로명주소 → 좌표, 요청 파라미터, 결과 저장 안 함', async () => {
  const f = mockFetch((u) => geoOk(CITY_HALL.lng, CITY_HALL.lat, '제주특별자치도 제주시 문연로 6'));
  const g = createGeocoder({ key: 'TESTKEY', fetchImpl: f });
  const r = await g.geocode('제주시 문연로 6');
  assert.ok(r.found && r.matchType === 'road' && r.inJeju);
  assert.equal(r.lat, CITY_HALL.lat); assert.equal(r.lng, CITY_HALL.lng);
  const u = f.calls[0];
  assert.equal(u.origin + u.pathname, 'https://api.vworld.kr/req/address');
  for (const [k, v] of Object.entries({ service: 'address', request: 'getcoord', version: '2.0', crs: 'epsg:4326', type: 'ROAD', format: 'json', key: 'TESTKEY' })) assert.equal(u.searchParams.get(k), v, k);
  assert.equal(u.searchParams.get('domain'), 'https://jeju-bus-mcp.hjs1118.workers.dev'); // 기본 서비스URL
  const again = await g.geocode('제주시 문연로 6');
  assert.ok(again.found && !again.cached && f.calls.length === 2); // 이용 조건상 결과를 캐시하지 않음
});

test('도로명 NOT_FOUND → 지번주소로 재시도, 지역명 없으면 제주 접두어', async () => {
  const f = mockFetch((u) => (typeOf(u) === 'PARCEL' ? geoOk(126.53, 33.5, '제주특별자치도 제주시 연동 312-1') : notFound));
  const r = await createGeocoder({ key: 'K', fetchImpl: f }).geocode('연동 312-1');
  assert.ok(r.found && r.matchType === 'parcel');
  assert.deepEqual(r.tried, ['ROAD', 'PARCEL']);
  assert.equal(f.calls[0].searchParams.get('address'), '제주특별자치도 연동 312-1');
});

test('주소 실패 → 장소(검색 API) 대체, bbox 로 제주 한정', async () => {
  const f = mockFetch((u) => (u.pathname.endsWith('/search') ? placeOk([{ id: '1', title: '제주국제공항', category: '교통', address: { road: '제주특별자치도 제주시 공항로 2', parcel: '' }, point: { x: '126.4930', y: '33.5070' } }]) : notFound));
  const r = await createGeocoder({ key: 'K', fetchImpl: f }).geocode('제주국제공항');
  assert.ok(r.found && r.matchType === 'place' && r.name === '제주국제공항');
  const s = f.calls.at(-1);
  assert.equal(s.searchParams.get('type'), 'PLACE'); assert.equal(s.searchParams.get('bbox'), '126.1,33.1,127.0,33.6');
});

test('브이월드 오류 코드·시간초과·키 없음', async () => {
  const bad = createGeocoder({ key: 'BAD', fetchImpl: mockFetch(() => errResp('INCORRECT_KEY', '인증키 정보가 올바르지 않습니다.')) });
  const r = await bad.geocode('제주시 문연로 6');
  assert.ok(!r.found && r.error.code === 'INCORRECT_KEY' && /도메인/.test(r.message));
  const nokey = await createGeocoder({}).geocode('제주시 문연로 6');
  assert.ok(!nokey.found && nokey.unavailable && /KAKAO_REST_KEY/.test(nokey.message));
  const slow = createGeocoder({ key: 'K', timeoutMs: 30, fetchImpl: (url, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))) });
  const t = await slow.geocode('제주시 문연로 6');
  assert.ok(!t.found && /초 안에/.test(t.message));
  const dom = mockFetch(() => geoOk(126.53, 33.5, 'x'));
  await createGeocoder({ key: 'K', domain: 'jeju-bus-mcp.hjs1118.workers.dev', fetchImpl: dom }).geocode('제주시 문연로 6');
  assert.equal(dom.calls[0].searchParams.get('domain'), 'jeju-bus-mcp.hjs1118.workers.dev');
});

test('제주 밖 결과는 inJeju=false 와 경고', async () => {
  const f = mockFetch(() => geoOk(126.978, 37.5665, '서울특별시 중구 세종대로 110'));
  const r = await createGeocoder({ key: 'K', fetchImpl: f }).geocode('서울특별시 중구 세종대로 110');
  assert.ok(r.found && r.inJeju === false && r.warning);
});

test('도구: 키 없으면 안내, 있으면 근처 정류장까지 / plan_trip·nearest_stops·ask 가 주소를 받음', async () => {
  assert.equal(TOOLS.length, 17);
  const bus = makeBus();
  let r = await callTool(bus, 'geocode_address', { address: '제주시 문연로 6' });
  assert.match(r.content[0].text, /서버\(Cloudflare Worker/); // 오프라인(브라우저) 환경
  r = await callTool(bus, 'plan_trip', { from: '제주시 문연로 6', to: '중문', depart: '09:00', day: 'weekday' });
  assert.match(r.content[0].text, /주소로 보이지만/);

  const f = mockFetch((u) => (u.pathname.endsWith('/search') ? notFound : geoOk(CITY_HALL.lng, CITY_HALL.lat, '제주특별자치도 제주시 문연로 6')));
  bus.geocoder = createGeocoder({ key: 'K', fetchImpl: f });
  r = await callTool(bus, 'geocode_address', { address: '제주시 문연로 6' });
  assert.ok(!r.isError && r.structuredContent.found);
  assert.ok(r.structuredContent.nearestStops.length > 0 && r.structuredContent.nearestStops[0].name.startsWith('제주시청'));
  r = await callTool(bus, 'plan_trip', { from: '제주시 문연로 6', to: '중문', depart: '09:00', day: 'weekday' });
  assert.ok(r.structuredContent.found, r.content[0].text);
  assert.equal(r.structuredContent.from.geocoded.address, '제주특별자치도 제주시 문연로 6');
  assert.equal(r.structuredContent.journeys[0].legs[0].kind, 'access'); // 좌표에서 정류장까지 도보로 시작
  r = await callTool(bus, 'nearest_stops', { address: '제주시 문연로 6' });
  assert.ok(r.structuredContent.stops.length > 0 && r.structuredContent.geocoded);
  const a = await ask(bus, '제주시 문연로 6에서 중문 가는 가장 빠른 길');
  assert.equal(a.intent, 'plan_trip'); assert.equal(a.params.from, '제주시 문연로 6'); assert.match(a.text, /최단시간 경로/);
  const b = await ask(bus, '제주시 문연로 6 근처 정류장');
  assert.equal(b.intent, 'nearest_stops'); assert.match(b.text, /정류장/);
  const c = await ask(bus, '제주시 문연로 6 좌표');
  assert.equal(c.intent, 'geocode_address'); assert.match(c.text, /좌표: 위도/);
  // 정류장 이름은 지오코더를 부르지 않는다
  const before = f.calls.length;
  await bus.planTrip({ from: '제주시청', to: '중문', depart: '09:00' });
  assert.equal(f.calls.length, before);
});

test('Worker: 비밀값 VWORLD_KEY 로 지오코딩, 없으면 안내하고 다른 도구는 정상', async () => {
  const realFetch = globalThis.fetch;
  const f = mockFetch((u) => (u.pathname.endsWith('/search') ? notFound : geoOk(CITY_HALL.lng, CITY_HALL.lat, '제주특별자치도 제주시 문연로 6')));
  globalThis.fetch = f;
  try {
    const rpc = (env, name, args) => worker.fetch(new Request('http://x/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }), env).then((r) => r.json());
    let j = await rpc({}, 'geocode_address', { address: '제주시 문연로 6' });
    assert.match(j.result.content[0].text, /KAKAO_REST_KEY/);
    assert.equal(f.calls.length, 0);
    j = await rpc({}, 'ask', { question: '제주공항 지나는 버스' });
    assert.match(j.result.content[0].text, /노선/);
    const env = { VWORLD_KEY: 'SECRET' };
    j = await rpc(env, 'geocode_address', { address: '제주시 문연로 6' });
    assert.ok(j.result.structuredContent.found, j.result.content[0].text);
    assert.equal(f.calls[0].searchParams.get('key'), 'SECRET');
    j = await rpc(env, 'ask', { question: '평일 9시에 제주시 문연로 6에서 중문 가는 가장 빠른 길' });
    assert.match(j.result.content[0].text, /최단시간 경로/);
    assert.ok(!JSON.stringify(j).includes('SECRET'), '응답에 키가 노출되면 안 됨');
    const h = await worker.fetch(new Request('http://x/health'), env).then((r) => r.json());
    assert.equal(h.geocoder, 'vworld'); assert.equal(h.tools.length, 17);
  } finally { globalThis.fetch = realFetch; }
});
