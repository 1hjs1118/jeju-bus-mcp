import test from 'node:test';
import assert from 'node:assert/strict';
import { fsLoader, makeBus } from './helpers.mjs';
import { buildRaptorIndex, raptor } from '../docs/lib/raptor.mjs';
import { fmtTime } from '../docs/lib/jeju-bus.mjs';

const [stops, routes, timetables] = await Promise.all([fsLoader('stops'), fsLoader('routes'), fsLoader('timetables')]);
const idx = buildRaptorIndex({ stops, routes, timetables }, 'weekday');

// 기준 구현: 라운드 제한 없는 시간 의존 최단경로(다익스트라, 환승 여유 0, 도보는 버스 하차 직후 1회만)
function earliestArrival(src, dstSet, t0, maxWalk = 300, speed = 75) {
  const n = idx.n, INF = 1e18;
  const A = new Float64Array(n).fill(INF);   // 임의 방법으로 도착
  const B = new Float64Array(n).fill(INF);   // 버스로 도착(도보 환승 출발 가능)
  const walkFrom = (u, t) => { const to = idx.wTo[u], d = idx.wDist[u]; for (let j = 0; j < to.length && d[j] <= maxWalk; j++) { const m = to[j], arr = t + d[j] / speed; if (arr < A[m]) { A[m] = arr; done[m] = 0; } } };
  A[src] = t0; B[src] = t0;
  const done = new Uint8Array(n);
  walkFrom(src, t0);
  for (;;) {
    let u = -1, best = INF;
    for (let i = 0; i < n; i++) if (!done[i] && A[i] < best) { best = A[i]; u = i; }
    if (u < 0) break; done[u] = 1;
    const a = idx.atStop[u];
    for (let j = 0; j < a.length; j += 2) {
      const pat = idx.patterns[a[j]], pos = a[j + 1];
      let ct = INF, ci = -1;
      pat.trips.forEach((t, m) => { if (t.t[pos] >= A[u] && t.t[pos] < ct) { ct = t.t[pos]; ci = m; } });
      if (ci < 0) continue;
      for (let i = pos + 1; i < pat.stops.length; i++) {
        const s = pat.stops[i], arr = pat.trips[ci].t[i];
        if (arr < A[s]) { A[s] = arr; done[s] = 0; }
        if (arr < B[s]) { B[s] = arr; walkFrom(s, arr); } // 버스로 도착한 시각에서 도보 1회만 허용
      }
    }
  }
  let r = INF; for (const d of dstSet) r = Math.min(r, A[d]); return r;
}

test('RAPTOR 도착시각 = 기준 다익스트라 (무작위 출발·도착 쌍)', () => {
  let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  const served = [...Array(idx.n).keys()];
  let compared = 0, reachable = 0;
  for (let q = 0; q < 60; q++) {
    const s = served[Math.floor(rnd() * served.length)], d = served[Math.floor(rnd() * served.length)];
    if (s === d) continue;
    const t0 = 420 + Math.floor(rnd() * 600);
    const js = raptor(idx, { sources: [{ stop: s, time: t0 }], targets: [{ stop: d, egress: 0 }], maxTransfers: 8, buffer: 0 });
    const ref = earliestArrival(s, [d], t0);
    compared++;
    if (ref >= 1e17) { assert.equal(js.length, 0, 'RAPTOR 만 도달하면 안 됨'); continue; }
    reachable++;
    const best = Math.min(...js.map((j) => j.arrival));
    assert.ok(Math.abs(best - ref) < 1e-6, `s=${s} d=${d} t0=${t0}: RAPTOR ${best} vs 기준 ${ref}`);
  }
  console.log(`  [오라클 비교] 무작위 쌍 ${compared}개 중 도달 가능 ${reachable}개 모두 일치`);
  assert.ok(reachable >= 5, `도달 가능한 쌍이 너무 적음(${reachable}/${compared})`);
});

test('경로의 모든 버스 구간이 실제 시간표와 일치하고 시간이 앞뒤로 모순되지 않는다', async () => {
  const bus = makeBus();
  const pairs = [['제주시청', '중문'], ['제주공항', '성산'], ['서귀포버스터미널', '제주대학교'], ['한라병원', '표선'], ['모슬포', '구좌']];
  const toMin = (s) => { const m = s.match(/^(익일 )?(\d\d):(\d\d)$/); return +m[2] * 60 + +m[3] + (m[1] ? 1440 : 0); };
  for (const [a, b] of pairs) {
    const r = await bus.planTrip({ from: a, to: b, depart: '09:00', day: 'weekday', count: 2 });
    assert.ok(r.found, `${a}→${b}`);
    for (const j of [...r.journeys, ...r.later]) {
      let prevEnd = -1;
      for (const l of j.legs.filter((x) => x.type === 'trip')) {
        const tt = timetables[l.route];
        const ok = tt.some((pat) => pat.some((trip) => trip.d !== 1 && trip.t.some((x, i) => Math.abs(Math.round(x) - toMin(l.boardTime)) < 1) && trip.t.some((x) => Math.abs(Math.round(x) - toMin(l.alightTime)) < 1)));
        assert.ok(ok, `${l.route} ${l.boardTime}→${l.alightTime} 가 시간표에 없음`);
        assert.ok(toMin(l.alightTime) > toMin(l.boardTime));
        assert.ok(toMin(l.boardTime) >= prevEnd, '이전 구간 도착 전에 승차');
        prevEnd = toMin(l.alightTime);
      }
      assert.ok(j.waitMinutes >= 0 && j.durationMinutes > 0);
    }
    // 파레토: 환승이 많을수록 더 빨라야 한다(느리고 환승 많은 경로는 없어야 함)
    for (let i = 1; i < r.journeys.length; i++) assert.ok(r.journeys[i].transfers < r.journeys[0].transfers || r.journeys[i].durationMinutes >= r.journeys[0].durationMinutes);
  }
});

test('plan_trip: 좌표 입력·최대 환승·운행 종료', async () => {
  const bus = makeBus();
  const c = await bus.planTrip({ from: '33.4996,126.5312', to: '성산일출봉', depart: '08:00', day: 'weekend' });
  assert.ok(c.found && c.journeys[0].legs[0].kind === 'access');
  const direct = await bus.planTrip({ from: '제주공항', to: '성산', depart: '09:00', day: 'weekday', maxTransfers: 0 });
  assert.ok(direct.journeys.every((j) => j.transfers === 0));
  const late = await bus.planTrip({ from: '한라병원', to: '애월', depart: '23:55', day: 'weekday' });
  assert.equal(late.found, false);
  assert.equal((await bus.planTrip({ from: '없는곳xyz', to: '성산' })).found, false);
  assert.equal(fmtTime(1485), '익일 00:45');
});
