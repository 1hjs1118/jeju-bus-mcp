#!/usr/bin/env node
// JEJU_BUS_simulation HTML → docs/data/*.json 추출 스크립트
//
// 사용법:  node scripts/extract.mjs <시뮬레이션.html> [--out docs/data] [--source-name 표시용이름]
// 승차 인원(노선·정류장별 일평균 승차)은 공개 저장소에서 제외하기로 해서 추출하지 않습니다.
//
// HTML 안에 내장된 JS 전역 객체(BUS_DATA, TRIP_DATA, DRT_DATA,
// ROUTE_OPERATOR_LIST, ROUTE_DRT_LIST)를 줄 번호가 아니라 "이름"으로 찾아 JSON으로 파싱합니다.
// 새 버전의 HTML이 나오면 이 스크립트를 다시 실행하면 됩니다.
// HTML에 없는 값은 만들어 내지 않습니다(요금·배차간격 원자료 등은 HTML에 없음).
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const input = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--out' && args[i - 1] !== '--source-name');
if (!input) { console.error('사용법: node scripts/extract.mjs <JEJU_BUS_simulation.html> [--out docs/data] [--source-name 표시용이름]'); process.exit(1); }
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.resolve(opt('--out', path.join(root, 'docs/data')));
const sourceName = opt('--source-name', path.basename(input));

const buf = fs.readFileSync(input);
const html = buf.toString('utf8');
const sha256 = crypto.createHash('sha256').update(buf).digest('hex');

/** `name =` 뒤의 JSON 값(객체/배열)을 괄호 매칭으로 잘라낸다(문자열 안의 괄호는 무시). */
function extractJSON(name) {
  const re = new RegExp('(?:window\\.|const\\s+|var\\s+|let\\s+)' + name + '\\s*=\\s*');
  const m = re.exec(html);
  if (!m) throw new Error(`HTML에서 ${name} 를 찾지 못했습니다`);
  let i = m.index + m[0].length;
  const open = html[i], close = open === '{' ? '}' : ']';
  if (open !== '{' && open !== '[') throw new Error(`${name}: 객체/배열이 아닙니다`);
  let depth = 0, inStr = false, esc = false;
  const start = i;
  for (; i < html.length; i++) {
    const c = html[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) { i++; break; } }
  }
  return JSON.parse(html.slice(start, i));
}

const BUS = extractJSON('BUS_DATA');
const TRIP = extractJSON('TRIP_DATA');
let DRT = null; try { DRT = extractJSON('DRT_DATA'); } catch (e) { console.warn('경고:', e.message); }
let OPER = {}; try { OPER = extractJSON('ROUTE_OPERATOR_LIST'); } catch (e) { console.warn('경고:', e.message); }
let DRTLIST = {}; try { DRTLIST = extractJSON('ROUTE_DRT_LIST'); } catch (e) { console.warn('경고:', e.message); }

const r6 = (x) => Math.round(x * 1e6) / 1e6;
const r3 = (x) => Math.round(x * 1e3) / 1e3;

// ── 정류장 ────────────────────────────────────────────────
const stopsById = new Map();
for (const s of BUS.stops) stopsById.set(s.id, s);
const used = new Set();
for (const t of TRIP.trips) for (const p of t.p) used.add(p[1]);
for (const id of used) if (!stopsById.has(id)) throw new Error('운행표에 있는 정류장이 BUS_DATA.stops 에 없음: ' + id);

// ── 노선/패턴/운행 ─────────────────────────────────────────
// 같은 (노선, 표기명, 정류장 순서)인 운행을 하나의 "패턴"으로 묶는다. 방향 정보는 HTML에 따로 없고, 정류장 순서가 곧 방향이다.
const routes = new Map(); // id → {id,type,labels:Set,patterns:Map}
for (const t of TRIP.trips) {
  let r = routes.get(t.r);
  if (!r) { r = { id: String(t.r), k: t.k, patterns: new Map() }; routes.set(t.r, r); }
  const seq = t.p.map((x) => x[1]);
  const key = t.l + '|' + seq.join(',');
  let pat = r.patterns.get(key);
  if (!pat) { pat = { label: t.l, stops: seq, sources: new Set(), trips: [] }; r.patterns.set(key, pat); }
  if (t.ps) pat.sources.add(t.ps);
  pat.trips.push({ d: t.d == null ? 2 : t.d, t: t.p.map((x) => r3(x[0])) });
}

const natKey = (id) => id.split('-').map((x) => x.padStart(5, '0')).join('-');
const routeList = [...routes.values()].sort((a, b) => natKey(a.id).localeCompare(natKey(b.id)));

const routesOut = [];
const timetables = {};
for (const r of routeList) {
  const pats = [...r.patterns.values()];
  // 정류장 수가 많고 운행이 많은 패턴을 앞으로
  pats.sort((a, b) => b.trips.length - a.trips.length || b.stops.length - a.stops.length);
  const op = OPER[r.id] || (() => { const m = String(pats[0].label).match(/(\d{2,4}(?:-\d)?)/); return m && OPER[m[1]] ? OPER[m[1]] : null; })();
  const route = {
    id: r.id,
    type: TRIP.types[r.k] ?? null,
    labels: [...new Set(pats.map((p) => p.label))],
    operators: op ? op.map((o) => ({ name: o[0], phone: o[1] || null })) : [],
    drt: !!DRTLIST[r.id],
    patterns: pats.map((p, i) => ({ i, label: p.label, stops: p.stops, sources: [...p.sources], trips: p.trips.length })),
  };
  if (r.id === '1100' || r.id === '1100-1' || route.labels.some((l) => l.includes('한라눈꽃버스')))
    route.note = '시뮬레이터는 한라눈꽃버스를 12월(중순 개시)~2월에만 운행하는 것으로 가정합니다.';
  routesOut.push(route);
  timetables[r.id] = pats.map((p) => p.trips.sort((a, b) => a.t[0] - b.t[0] || a.d - b.d));
}

const stopsOut = BUS.stops.map((s) => ({ id: s.id, name: s.name, lat: r6(s.lat), lon: r6(s.lon), city: s.city, dong: s.dong, served: used.has(s.id) ? 1 : 0 }));

// 소스 버전 힌트: meta 문자열 안의 vX-Y 중 가장 큰 것
const vers = [...JSON.stringify(BUS.meta).matchAll(/v(\d+)-(\d+)/g)].map((m) => [+m[1], +m[2]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
const simVersionHint = vers.length ? `v${vers.at(-1)[0]}-${vers.at(-1)[1]}` : null;

const meta = {
  generatedFrom: sourceName,
  sourceSha256: sha256,
  simVersionHint,
  simTitle: BUS.meta.title,
  stopSource: BUS.meta.stopSource,
  routeCount: routesOut.length,
  patternCount: routesOut.reduce((n, r) => n + r.patterns.length, 0),
  tripCount: TRIP.trips.length,
  stopCount: stopsOut.length,
  servedStopCount: used.size,
  routeTypes: TRIP.types,
  dayTypes: { 0: '평일만 운행', 1: '주말·공휴일만 운행', 2: '매일 운행' },
  timeUnit: '분(자정 0시부터의 분, 1440 이상은 익일 새벽). 소수점이 있는 값은 시뮬레이터가 시간점 사이를 보간한 값',
  notice: '이 데이터는 제주 버스 시뮬레이터 HTML에 내장된 값을 그대로 옮긴 것입니다. 실제 BIS 실시간 정보나 공식 시간표가 아닙니다.',
};

fs.mkdirSync(path.join(outDir, 'timetable'), { recursive: true });
const w = (name, obj) => { const p = path.join(outDir, name); fs.writeFileSync(p, JSON.stringify(obj)); return fs.statSync(p).size; };
const sizes = {};
sizes['meta.json'] = w('meta.json', meta);
sizes['stops.json'] = w('stops.json', stopsOut);
sizes['routes.json'] = w('routes.json', routesOut);
for (const f of fs.readdirSync(path.join(outDir, 'timetable'))) fs.unlinkSync(path.join(outDir, 'timetable', f));
let ttSize = 0;
for (const [id, v] of Object.entries(timetables)) ttSize += w(`timetable/${id}.json`, v);
sizes['timetable/*.json'] = ttSize;
sizes['timetables.json'] = w('timetables.json', timetables); // 경로탐색(RAPTOR)용 전체 시간표 한 파일

if (DRT) {
  const drt = DRT.name.map((n, i) => ({ name: n, lat: r6(DRT.lat[i]), lon: r6(DRT.lon[i]) }));
  sizes['drt_stops.json'] = w('drt_stops.json', drt);
  meta.drtStopCount = drt.length;
}
// 예전 버전이 만들어 둔 승차 인원 파일이 남아 있으면 지웁니다.
if (fs.existsSync(path.join(outDir, 'ridership.json'))) fs.unlinkSync(path.join(outDir, 'ridership.json'));
w('meta.json', meta);

// 오프라인(file://)용 번들: <script src> 로 불러오면 전역 JEJU_BUS_DATA 가 생긴다.
const bundle = { meta, stops: stopsOut, routes: routesOut, timetables };
if (DRT) bundle.drt = JSON.parse(fs.readFileSync(path.join(outDir, 'drt_stops.json'), 'utf8'));
sizes['jeju-bus-data.js'] = (() => {
  const p = path.join(outDir, 'jeju-bus-data.js');
  fs.writeFileSync(p, '/* 자동 생성: scripts/extract.mjs — 직접 수정하지 마세요 */\n(function(g){g.JEJU_BUS_DATA=' + JSON.stringify(bundle) + ';})(typeof globalThis!=="undefined"?globalThis:window);\n');
  return fs.statSync(p).size;
})();

console.log('추출 완료 →', outDir);
console.log(JSON.stringify(meta, null, 2));
for (const [k, v] of Object.entries(sizes)) console.log(k.padEnd(20), (v / 1024).toFixed(0).padStart(7), 'KB');
