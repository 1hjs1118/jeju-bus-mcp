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

test('ask(): 요일 표현(평일/주말/토요일/오늘/내일)을 day 로 해석하고 정류장 이름에서 지운다', async () => {
  const cases = [
    ['평일 9시에 제주시청에서 중문 가는 가장 빠른 길', { from: '제주시청', to: '중문', day: 'weekday', depart: '9:00' }],
    ['주말에 제주시청에서 중문 가는 가장 빠른 길', { from: '제주시청', to: '중문', day: 'weekend' }],
    ['토요일 오전 10시에 공항에서 성산 가려면', { from: '공항', to: '성산', day: 'weekend', depart: '10:00' }],
    ['일요일 제주시청에서 중문 가는 버스', { from: '제주시청', to: '중문', day: 'weekend' }],
    ['공휴일에 제주시청에서 중문 가려면', { from: '제주시청', to: '중문', day: 'weekend' }],
    ['토/일 제주시청에서 중문 가는 법', { from: '제주시청', to: '중문', day: 'weekend' }],
    ['주중 제주시청에서 중문 가는 가장 빠른 길', { from: '제주시청', to: '중문', day: 'weekday' }],
    ['제주시청에서 주말에 중문 가는 가장 빠른 길', { from: '제주시청', to: '중문', day: 'weekend' }],
    ['제주시청에서 중문 가는 가장 빠른 길 평일', { from: '제주시청', to: '중문', day: 'weekday' }],
    ['제주공항에서 성산 가는 버스 일요일', { from: '제주공항', to: '성산', day: 'weekend' }],
    ['혹시 평일 아침 8시에 제주시청에서 중문 가는 버스 좀 알려줘', { from: '제주시청', to: '중문', day: 'weekday', depart: '8:00' }],
    ['지금 제주시청에서 중문 가는 가장 빠른 길', { from: '제주시청', to: '중문' }],
    ['오늘 제주시청에서 중문 가는 가장 빠른 길', null],
    ['내일 제주시청에서 중문 가는 버스', null],
  ];
  for (const [q, want] of cases) {
    const r = await ask(bus, q);
    assert.equal(r.intent, 'plan_trip', q);
    assert.equal(r.params.from, want ? want.from : '제주시청', q);
    assert.equal(r.params.to, want ? want.to : '중문', q);
    if (want) {
      assert.equal(r.params.day, want.day, q);
      if (want.depart) assert.equal(r.params.depart, want.depart, q);
    } else {
      assert.ok(['weekday', 'weekend'].includes(r.params.day), q); // 오늘/내일의 요일 유형
    }
    assert.ok(r.data.found !== false && !/찾지 못했습니다/.test(r.text), q + '\n' + r.text);
  }
  // 단어 일부는 요일로 보지 않는다 ('제주중앙…' 안의 '주중', '모레기도' 안의 '모레')
  const a = await ask(bus, '제주중앙여자고등학교 지나는 버스');
  assert.equal(a.intent, 'routes_at_stop'); assert.equal(a.params.stop, '제주중앙여자고등학교'); assert.ok(a.data.found);
  const b = await ask(bus, '모레기도 지나는 버스');
  assert.equal(b.params.stop, '모레기도'); assert.ok(b.data.found);
  // 시간표 질문의 요일도 유지
  const c = await ask(bus, '202번 주말 첫차');
  assert.equal(c.intent, 'get_schedule'); assert.equal(c.params.day, 'weekend');
});
