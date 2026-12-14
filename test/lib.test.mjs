import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBus } from './helpers.mjs';
import { ask } from '../docs/lib/ask.mjs';
import { fmtTime, haversine } from '../docs/lib/jeju-bus.mjs';

const bus = makeBus();

test('데이터 규모', async () => {
  const i = await bus.info();
  assert.equal(i.노선수, 244); assert.equal(i.정류장수, 4313);
});
test('노선 검색: 번호 계열·유형·정류장', async () => {
  const r = await bus.searchRoutes({ query: '202' });
  assert.ok(r.routes.map((x) => x.id).includes('202') && r.routes.map((x) => x.id).includes('202-1'));
  assert.ok((await bus.searchRoutes({ type: '급행', limit: 100 })).routes.every((x) => x.type === '급행'));
  assert.ok((await bus.searchRoutes({ query: '제주공항' })).total > 10);
  assert.equal((await bus.searchRoutes({ query: '7' })).total, 0); // 숫자는 부분 일치하지 않음
});
test('노선 정류장 순서', async () => {
  const r = await bus.listRouteStops({ route: '202번', pattern: 0 });
  assert.equal(r.route, '202'); assert.ok(r.patterns[0].stops.length > 5);
  assert.equal(r.patterns[0].stops[0].seq, 1);
});
test('정류장 퍼지 검색', async () => {
  assert.ok((await bus.searchStops({ query: '제주시청' })).stops[0].name.startsWith('제주시청'));
  assert.ok((await bus.searchStops({ query: '제주공항' })).stops[0].name.includes('제주국제공항')); // 글자 일부만 맞아도
  assert.equal((await bus.searchStops({ query: '없는정류장xyz' })).count, 0);
});
test('직행: 방향·시각', async () => {
  const r = await bus.findDirect({ from: '제주공항', to: '서귀포버스터미널', day: 'weekday', after: '08:00' });
  assert.ok(r.count > 0);
  for (const x of r.routes) { assert.ok(x.stopsBetween > 0); assert.ok(x.nextDepartures.every((t) => t >= '08:00')); }
  const rev = await bus.findDirect({ from: '서귀포버스터미널', to: '제주공항' });
  assert.ok(rev.count > 0);
});
test('1회 환승', async () => {
  const r = await bus.findTransfer({ from: '성산일출봉', to: '한라병원' });
  assert.ok(r.count > 0);
  for (const t of r.transfers) assert.notEqual(t.first.route, t.second.route);
});
test('가까운 정류장', async () => {
  const r = await bus.nearestStops({ lat: 33.4996, lng: 126.5312, limit: 3 });
  assert.ok(r.stops[0].name.startsWith('제주시청') && r.stops[0].distanceMeters < 200);
  assert.ok(Math.abs(haversine(33.5, 126.5, 33.5, 126.6) - 9300) < 300);
});
test('시간표·배차간격', async () => {
  const r = await bus.getSchedule({ route: '202', day: 'weekday' });
  const p = r.patterns[0];
  assert.ok(p.tripsPerDay > 10 && p.firstDeparture < p.lastDeparture && p.headway.avgGapMin > 10);
  assert.equal(fmtTime(1485), '익일 00:45');
});
test('ask(): 한국어 질문 패턴', async () => {
  const cases = [
    ['202번 노선 정류장', 'list_route_stops'],
    ['제주시청에서 중문 가는 가장 빠른 길', 'plan_trip'],
    ['9시에 공항에서 성산 가려면', 'plan_trip'],
    ['제주시청에서 중문 직행 버스', 'find_direct_routes'],
    ['제주공항 지나는 버스', 'routes_at_stop'],
    ['202번 첫차 막차', 'get_schedule'],
    ['제주시청 근처 정류장', 'nearest_stops'],
    ['33.4996, 126.5312 근처 정류장', 'nearest_stops'],
    ['121번 운수사', 'get_route'],
    ['성산일출봉에서 한라병원까지 가는 버스', 'plan_trip'],
    ['202번 승차 인원', 'get_route'],
  ];
  for (const [q, intent] of cases) { const r = await ask(bus, q); assert.equal(r.intent, intent, q); assert.ok(r.text.length > 10, q); }
  assert.equal((await ask(bus, '안녕하세요 ㅋㅋ')).intent, 'help');
});
test('원본에 없는 값은 만들지 않는다(요금 등)', async () => {
  const r = await bus.getRoute({ route: '202' });
  assert.ok(!JSON.stringify(r).includes('요금'));
});
