// TAGO 실시간 도착·위치 도구: 모의 fetch 로 응답 해석·키 인코딩·오류 처리 검증
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/src/index.js';
import { normalizeServiceKey, toTagoNodeId, itemsToArray, parsePortalError } from '../docs/lib/tago.mjs';

const DEC = 'abc+def/ghi==';
const ENC = 'abc%2Bdef%2Fghi%3D%3D';
const urls = [];
function mockFetch(handler) {
  return async (url) => { urls.push(String(url)); const body = handler(new URL(String(url))); return typeof body === 'string' ? new Response(body, { status: body.includes('OpenAPI_ServiceResponse') && body.startsWith('<') ? 403 : 200 }) : Response.json(body); };
}
const ok = (items, total) => ({ response: { header: { resultCode: '00', resultMsg: 'NORMAL SERVICE.' }, body: { items, numOfRows: 100, pageNo: 1, totalCount: total } } });
const A = (routeno, routeid, sec, cnt, node = 'JEB405002036') => ({ arrprevstationcnt: cnt, arrtime: sec, nodeid: node, nodenm: '제주시청(광양방면)', routeid, routeno, routetp: '급행버스', vehicletp: '저상버스' });

async function call(name, args, env) {
  const r = await worker.fetch(new Request('http://x/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }), env);
  return (await r.json()).result;
}

test('키 정리와 정류소ID 변환', () => {
  assert.equal(normalizeServiceKey(ENC), DEC);
  assert.equal(normalizeServiceKey(' ' + DEC + ' '), DEC);
  assert.equal(toTagoNodeId(405002036), 'JEB405002036');
  assert.equal(toTagoNodeId('jeb405002036'), 'JEB405002036');
  assert.equal(toTagoNodeId('12345'), null);
  assert.deepEqual(itemsToArray(''), []);
  assert.deepEqual(itemsToArray({}), []);
  assert.equal(itemsToArray({ item: { a: 1 } }).length, 1);
  assert.equal(itemsToArray({ item: [{}, {}] }).length, 2);
  assert.equal(parsePortalError('<OpenAPI_ServiceResponse><cmmMsgHeader><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg><returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>').code, '30');
  assert.equal(parsePortalError(JSON.stringify({ OpenAPI_ServiceResponse: { cmmMsgHeader: { returnAuthMsg: '등록되지 않은 서비스키', returnReasonCode: '30' } } })).code, '30');
});

test('get_realtime_arrivals: 여러 건, 키는 한 번만 인코딩, 초→분, 방향·행선지', async () => {
  urls.length = 0;
  const real = globalThis.fetch;
  globalThis.fetch = mockFetch((u) => {
    assert.equal(u.searchParams.get('serviceKey'), DEC);
    assert.ok(u.search.includes('serviceKey=abc%2Bdef%2Fghi%3D%3D'), u.search);
    assert.equal(u.searchParams.get('cityCode'), '39');
    assert.equal(u.searchParams.get('nodeId'), 'JEB405002036');
    return ok({ item: [A(312, 'JEB405131201', 840, 9), A(281, 'JEB405328102', 60, 1)] }, 2);
  });
  try {
    for (const k of [DEC, ENC]) {
      const r = await call('get_realtime_arrivals', { stop: '405002036' }, { TAGO_SERVICE_KEY: k });
      const s = r.structuredContent.stops[0];
      assert.equal(s.realtime.available, true);
      assert.equal(s.realtime.count, 2);
      assert.equal(s.realtime.arrivals[0].routeNo, '281'); // 도착이 빠른 순
      assert.equal(s.realtime.arrivals[1].etaMinutes, 14);
      assert.equal(s.realtime.arrivals[0].etaMinutes, 1);
      assert.ok(s.realtime.arrivals[1].directions?.length, JSON.stringify(s.realtime.arrivals[1]));
      const tagoRoutes = new Set(s.realtime.arrivals.map((x) => String(x.routeNo)));
      assert.ok(!s.scheduledFallback || !s.scheduledFallback.routes.some((x) => tagoRoutes.has(String(x.route))), '운행표 보충에는 TAGO 정보가 있는 노선이 없어야 함');
      assert.ok(!JSON.stringify(r).includes(DEC));
    }
  } finally { globalThis.fetch = real; }
});

test('단일 항목(객체)·0건·인증 오류·키 없음', async () => {
  const real = globalThis.fetch;
  try {
    globalThis.fetch = mockFetch(() => ok({ item: A(312, 'JEB405131201', 125, 2) }, 1));
    let r = await call('get_realtime_arrivals', { stop: '405002036', route: '312' }, { TAGO_SERVICE_KEY: DEC });
    assert.equal(r.structuredContent.stops[0].realtime.count, 1);
    assert.equal(r.structuredContent.stops[0].realtime.arrivals[0].etaMinutes, 3);

    globalThis.fetch = mockFetch(() => ok('', 0));
    r = await call('get_realtime_arrivals', { stop: '405002036' }, { TAGO_SERVICE_KEY: DEC });
    assert.equal(r.structuredContent.stops[0].realtime.count, 0);
    assert.ok(r.structuredContent.stops[0].scheduledFallback.routes.length > 0);

    globalThis.fetch = mockFetch(() => '<OpenAPI_ServiceResponse><cmmMsgHeader><errMsg>SERVICE ERROR</errMsg><returnAuthMsg>SERVICE_KEY_IS_NOT_REGISTERED_ERROR</returnAuthMsg><returnReasonCode>30</returnReasonCode></cmmMsgHeader></OpenAPI_ServiceResponse>');
    r = await call('get_realtime_arrivals', { stop: '405002036' }, { TAGO_SERVICE_KEY: DEC });
    assert.equal(r.structuredContent.stops[0].realtime.available, false);
    assert.equal(r.structuredContent.stops[0].realtime.code, '30');
    assert.ok(r.structuredContent.stops[0].scheduledFallback);

    r = await call('get_realtime_arrivals', { stop: '405002036' }, {});
    assert.equal(r.structuredContent.stops[0].realtime.reason, 'nokey');
    assert.ok(r.content[0].text.includes('TAGO_SERVICE_KEY'));
  } finally { globalThis.fetch = real; }
});

test('get_route_arrivals_near_place: 장소+노선 → 주변 정류장, 방향, 행선지, 실시간', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = mockFetch((u) => {
    if (u.pathname.includes('BusLcInfoInqireService')) return ok({ item: { nodenm: '광양/시민회관방면[동]', gpslati: 33.5023, gpslong: 126.528, routenm: 312, routetp: '급행버스' } }, 1);
    const node = u.searchParams.get('nodeId');
    return ok({ item: [A(312, 'JEB405131201', 600, 5, node), A(300, 'JEB405130001', 300, 3, node)] }, 2);
  });
  try {
    const r = await call('get_route_arrivals_near_place', { place: '제주시청', route: '312' }, { TAGO_SERVICE_KEY: DEC });
    const d = r.structuredContent;
    assert.equal(d.found, true, r.content[0].text);
    assert.ok(d.stops.length >= 2);
    for (let i = 1; i < d.stops.length; i++) assert.ok(d.stops[i - 1].distanceMeters <= d.stops[i].distanceMeters);
    const st = d.stops.find((s) => s.id === 405002036);
    assert.ok(st, JSON.stringify(d.stops.map((s) => s.name)));
    const rt = st.routes[0];
    assert.equal(rt.route, '312');
    assert.ok(rt.directions.length >= 1);
    assert.ok(rt.directions[0].destination);
    assert.equal(rt.realtime.count, 1);
    assert.equal(rt.realtime.arrivals[0].routeNo, '312');
    assert.equal(rt.realtime.arrivals[0].etaMinutes, 10);
    assert.equal(rt.approachingBus.buses[0].nodeName, '광양/시민회관방면[동]');
    assert.ok(r.content[0].text.includes('행선지'));
  } finally { globalThis.fetch = real; }
});

test('get_bus_locations: 도착정보에서 routeId 찾고 위치·접근 버스 조회, 별도 키 우선', async () => {
  urls.length = 0;
  const real = globalThis.fetch;
  globalThis.fetch = mockFetch((u) => {
    if (u.pathname.endsWith('getRouteAcctoBusLcList')) {
      assert.equal(u.searchParams.get('serviceKey'), 'loc+key==');
      assert.equal(u.searchParams.get('routeId'), 'JEB405131201');
      return ok({ item: [{ gpslati: 33.49, gpslong: 126.5, nodeid: 'JEB405000088', nodenm: '세기아파트[남]', nodeord: 16, routenm: 312, routetp: '급행버스', vehicleno: '제주79아3629' }] }, 1);
    }
    if (u.pathname.endsWith('getRouteAcctoSpcifySttnAccesBusLcInfo')) return ok('', 0);
    assert.equal(u.searchParams.get('serviceKey'), 'arv+key==');
    return ok({ item: [A(312, 'JEB405131201', 600, 5)] }, 1);
  });
  try {
    const r = await call('get_bus_locations', { route: '312', stop: '제주시청(광양방면)' }, { TAGO_SERVICE_KEY: DEC, TAGO_ARVL_KEY: 'arv+key==', TAGO_BUSLC_KEY: 'loc%2Bkey%3D%3D' });
    const e = r.structuredContent.routes[0].routeIds[0];
    assert.equal(e.routeId, 'JEB405131201');
    assert.equal(e.buses[0].vehicleNo, '제주79아3629');
    assert.equal(e.buses[0].nodeOrder, 16);
    assert.equal(e.approachingStop.available, true);
    assert.ok(r.content[0].text.includes('세기아파트[남]'));
  } finally { globalThis.fetch = real; }
});

test('/health 에 tago 설정 여부', async () => {
  let r = await worker.fetch(new Request('http://x/health'), {});
  assert.equal((await r.json()).tago, false);
  r = await worker.fetch(new Request('http://x/health'), { TAGO_SERVICE_KEY: DEC });
  assert.equal((await r.json()).tago, true);
});

// ── 버스정류소정보(BusSttnInfoInqireService) + TAGO 우선 규칙 ──
import { _clearStationCache } from '../docs/lib/tago.mjs';

const sttn = (items) => ok({ item: items }, items.length);

test('TAGO 우선: 실시간 정보가 있는 노선은 운행표를 보여 주지 않고 source=tago', async () => {
  const real = globalThis.fetch;
  globalThis.fetch = mockFetch((u) => {
    if (u.pathname.includes('BusSttnInfoInqireService')) return sttn([]);
    const node = u.searchParams.get('nodeId');
    return ok({ item: [A(312, 'JEB405131201', 600, 5, node)] }, 1);
  });
  try {
    let r = await call('get_realtime_arrivals', { stop: '405002036', fallbackSchedule: true }, { TAGO_SERVICE_KEY: DEC });
    let s = r.structuredContent.stops[0];
    assert.equal(s.primarySource, 'tago');
    assert.equal(s.realtime.arrivals[0].source, 'tago');
    assert.ok(!s.scheduledFallback || !s.scheduledFallback.routes.some((x) => String(x.route) === '312'), JSON.stringify(s.scheduledFallback));
    assert.ok(r.content[0].text.includes('TAGO 실시간 정보가 우선'));

    r = await call('get_route_arrivals_near_place', { place: '제주시청', route: '312', fallbackSchedule: true }, { TAGO_SERVICE_KEY: DEC });
    const st = r.structuredContent.stops.find((x) => x.id === 405002036);
    assert.equal(st.routes[0].source, 'tago');
    assert.equal(st.routes[0].scheduledFallback, undefined);
    assert.equal(st.primarySource, 'tago');

    // TAGO 가 0건이면 운행표로 대체(source=schedule)
    globalThis.fetch = mockFetch(() => ok('', 0));
    r = await call('get_realtime_arrivals', { stop: '405002036' }, { TAGO_SERVICE_KEY: DEC });
    s = r.structuredContent.stops[0];
    assert.equal(s.primarySource, 'schedule');
    assert.equal(s.scheduledFallback.source, 'schedule');
  } finally { globalThis.fetch = real; }
});

test('버스 위치: 도착정보가 없으면 정류소별경유노선에서 routeId 를 찾고 캐시한다', async () => {
  _clearStationCache();
  let thrghCalls = 0;
  const real = globalThis.fetch;
  globalThis.fetch = mockFetch((u) => {
    if (u.pathname.endsWith('getSttnThrghRouteList')) {
      thrghCalls++;
      assert.equal(u.searchParams.get('nodeid'), u.searchParams.get('nodeid')?.toUpperCase());
      assert.ok(u.search.includes('nodeid=JEB'), u.search);
      return sttn([{ routeid: 'JEB405131201', routeno: 312, routetp: '급행버스', startnodenm: '한라수목원', endnodenm: '함덕환승정류장(함덕해수욕장)' }]);
    }
    if (u.pathname.endsWith('getRouteAcctoBusLcList')) {
      assert.equal(u.searchParams.get('routeId'), 'JEB405131201');
      return ok({ item: [{ nodenm: '세기아파트[남]', nodeord: 16, routenm: 312, vehicleno: '제주79아3629', gpslati: 33.49, gpslong: 126.5 }] }, 1);
    }
    if (u.pathname.includes('BusLcInfoInqireService')) return ok('', 0);
    return ok('', 0); // 도착정보 0건
  });
  try {
    for (let i = 0; i < 2; i++) {
      const r = await call('get_bus_locations', { route: '312', stop: '제주시청(광양방면)' }, { TAGO_SERVICE_KEY: DEC });
      const e = r.structuredContent.routes[0];
      assert.equal(e.routeIds[0]?.routeId, 'JEB405131201', r.content[0].text);
      assert.match(e.routeIdSource, /getSttnThrghRouteList/);
      assert.equal(e.routeIds[0].buses[0].vehicleNo, '제주79아3629');
    }
    assert.equal(thrghCalls, 1); // 두 번째 호출은 캐시
  } finally { globalThis.fetch = real; }
});

test('내장 데이터에 없는 정류장 이름은 TAGO 정류소번호 조회로 찾고, 주변 조회에 TAGO 전용 정류장을 합친다', async () => {
  _clearStationCache();
  const real = globalThis.fetch;
  globalThis.fetch = mockFetch((u) => {
    if (u.pathname.endsWith('getSttnNoList')) return sttn([{ nodeid: 'JEB405009999', nodenm: '새빛가상정류장', gpslati: 33.4995, gpslong: 126.5303 }]);
    if (u.pathname.endsWith('getCrdntPrxmtSttnList')) return sttn([
      { nodeid: 'JEB405002036', nodenm: '제주시청(광양방면)', gpslati: 33.498925, gpslong: 126.530351, citycode: 39 },
      { nodeid: 'JEB405009999', nodenm: '새빛가상정류장', gpslati: 33.4995, gpslong: 126.5303, citycode: 39 },
    ]);
    if (u.pathname.endsWith('getSttnThrghRouteList')) return sttn([{ routeid: 'JEB405131201', routeno: 312, startnodenm: '한라수목원', endnodenm: '함덕환승정류장(함덕해수욕장)' }]);
    if (u.pathname.includes('BusLcInfoInqireService')) return ok('', 0);
    const node = u.searchParams.get('nodeId');
    return ok({ item: [A(312, 'JEB405131201', 300, 2, node)] }, 1);
  });
  try {
    let r = await call('get_realtime_arrivals', { stop: '새빛가상정류장' }, { TAGO_SERVICE_KEY: DEC });
    const s = r.structuredContent.stops?.[0];
    assert.ok(s, r.content[0].text);
    assert.equal(s.tagoNodeId, 'JEB405009999');
    assert.equal(s.tagoOnly, true);
    assert.equal(s.realtime.count, 1);
    assert.equal(s.scheduledFallback, undefined);

    r = await call('get_route_arrivals_near_place', { place: '제주시청', route: '312' }, { TAGO_SERVICE_KEY: DEC });
    const extra = r.structuredContent.stops.find((x) => x.tagoNodeId === 'JEB405009999');
    assert.ok(extra, JSON.stringify(r.structuredContent.stops.map((x) => x.name)));
    assert.equal(extra.stopSource, 'tago-station');
    assert.equal(extra.routes[0].directions[0].destination, '함덕환승정류장(함덕해수욕장)');
    assert.equal(extra.routes[0].source, 'tago');
  } finally { globalThis.fetch = real; }
});

test('get_routes_through_stop: 경유 노선과 기점·종점', async () => {
  _clearStationCache();
  const real = globalThis.fetch;
  globalThis.fetch = mockFetch((u) => {
    assert.ok(u.pathname.endsWith('getSttnThrghRouteList'));
    assert.equal(u.searchParams.get('nodeid'), 'JEB405002036');
    return sttn([{ routeid: 'JEB405131201', routeno: 312, routetp: '급행버스', startnodenm: '한라수목원', endnodenm: '함덕환승정류장(함덕해수욕장)' }]);
  });
  try {
    const r = await call('get_routes_through_stop', { stop: '405002036' }, { TAGO_SERVICE_KEY: DEC });
    const s = r.structuredContent.stops[0];
    assert.deepEqual(s.routeNumbers, ['312']);
    assert.equal(s.routes[0].routeId, 'JEB405131201');
    assert.ok(r.content[0].text.includes('함덕환승정류장'));
  } finally { globalThis.fetch = real; }
});
