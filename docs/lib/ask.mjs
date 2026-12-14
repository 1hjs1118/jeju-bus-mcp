// ask.mjs — 한국어 질문을 간단한 규칙으로 해석해 jeju-bus 함수로 연결합니다 (LLM 없음).
import { formatters, parseTime } from './jeju-bus.mjs';
import { looksLikeAddress } from './geocode.mjs';

export const ASK_EXAMPLES = [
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

export async function ask(bus, question) {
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

export function helpText() {
  return '이렇게 물어보세요:\n' + ASK_EXAMPLES.map((e) => `- ${e}`).join('\n');
}
