// mcp-tools.mjs — MCP 도구 정의 + JSON-RPC 처리기. Worker·stdio 서버·브라우저 데모가 함께 씁니다.
import { createBus, formatters } from './jeju-bus.mjs';
import { ask, helpText } from './ask.mjs';
import { getRealtimeArrivals, formatRealtimeArrivals, getRouteArrivalsNearPlace, formatRouteArrivalsNearPlace, getBusLocations, formatBusLocations, getRoutesThroughStop, formatRoutesThroughStop } from './tago.mjs';

export const SERVER_INFO = { name: 'jeju-bus-mcp', title: '제주 버스 노선 안내', version: '0.1.0' };
export const SUPPORTED_PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const INSTRUCTIONS = '제주 버스 노선·정류장·시간표 질의 도구입니다. 데이터는 제주 버스 시뮬레이터 HTML에 내장된 값이며 실시간/공식 정보가 아닙니다. 요금 정보는 제공하지 않습니다. 실시간 도착 예정과 운행표가 다르면 TAGO 실시간이 우선입니다. 정류장별 실시간 도착 예정 정보는 get_realtime_arrivals(국토교통부 TAGO)로 조회합니다. 정류장 이름은 부분 일치(예: 제주시청, 중문, 제주공항)로 찾습니다.';

const DAY = { type: 'string', enum: ['weekday', 'weekend', 'all'], description: '요일 유형. weekday=평일, weekend=주말·공휴일(토·일), all=전체. 생략하면 오늘(Asia/Seoul) 기준' };
const S = (description) => ({ type: 'string', description });
const N = (description) => ({ type: 'number', description });

export const TOOLS = [
  {
    name: 'ask', title: '한국어 질문으로 묻기',
    description: '한국어 자연어 질문을 해석해 알맞은 조회를 자동으로 실행합니다. 예: "202번 노선 정류장", "제주시청에서 중문 가는 가장 빠른 길", "9시에 공항에서 성산 가려면", "제주공항 지나는 버스", "202번 첫차 막차", "제주시청 근처 정류장". 어떤 도구를 써야 할지 모를 때 먼저 사용하세요.',
    inputSchema: { type: 'object', properties: { question: S('한국어 질문') }, required: ['question'] },
    run: async (bus, a) => { const r = await ask(bus, a.question); return { data: { intent: r.intent, params: r.params, result: r.data }, text: r.text }; },
  },
  {
    name: 'search_routes', title: '노선 검색',
    description: '노선번호(예: 202 → 202, 202-1 …), 노선 표기명, 노선 유형(급행·리무진·일반간선·간선·지선·읍면지선·관광지순환·심야버스·마을버스·자율주행), 또는 정류장 이름으로 노선 목록을 찾습니다. 인자를 모두 생략하면 전체 노선을 나열합니다.',
    inputSchema: { type: 'object', properties: { query: S('노선번호·표기명·정류장 이름 (선택)'), type: S('노선 유형 (선택)'), limit: N('최대 개수(기본 30)') } },
    run: async (bus, a) => { const d = await bus.searchRoutes(a); return { data: d, text: formatters.searchRoutes(d) }; },
  },
  {
    name: 'get_route', title: '노선 상세',
    description: '노선 하나의 유형, 표기명, 운수사(전화번호), 운행 패턴별 기점·종점·정류장 수·하루 운행횟수·첫차·막차를 알려줍니다.',
    inputSchema: { type: 'object', properties: { route: S('노선번호 (예: 202, 202-1, "202번")'), day: DAY }, required: ['route'] },
    run: async (bus, a) => { const d = await bus.getRoute(a); return { data: d, text: formatters.getRoute(d) }; },
  },
  {
    name: 'list_route_stops', title: '노선의 정류장 목록',
    description: '노선이 지나는 정류장을 운행 순서대로 알려줍니다(정류장 id·좌표 포함). 한 노선에 방향·변형 패턴이 여러 개면 pattern 번호로 고를 수 있습니다.',
    inputSchema: { type: 'object', properties: { route: S('노선번호'), pattern: N('패턴 번호(선택, get_route 의 index). 생략하면 모든 패턴') }, required: ['route'] },
    run: async (bus, a) => { const d = await bus.listRouteStops(a); return { data: d, text: formatters.listRouteStops(d) }; },
  },
  {
    name: 'search_stops', title: '정류장 검색',
    description: '정류장 이름(부분 일치, 한글 글자 일부만 맞아도 됨)으로 정류장을 찾고, 각 정류장에 서는 노선을 함께 돌려줍니다. 옵서버스(DRT) 정류장도 포함하려면 include_drt=true.',
    inputSchema: { type: 'object', properties: { query: S('정류장 이름 (예: 제주시청, 중문, 제주공항)'), limit: N('최대 개수(기본 10)'), includeUnserved: { type: 'boolean', description: '노선이 서지 않는 정류장도 포함(기본 false)' }, includeDrt: { type: 'boolean', description: '옵서버스 DRT 정류장도 검색(기본 false)' } }, required: ['query'] },
    run: async (bus, a) => { const d = await bus.searchStops(a); return { data: d, text: formatters.searchStops(d) }; },
  },
  {
    name: 'routes_at_stop', title: '정류장을 지나는 노선',
    description: '어떤 정류장(이름 부분 일치)에 서는 노선 목록과 진행 방향(종점)을 알려줍니다. 예: "제주공항 지나는 버스".',
    inputSchema: { type: 'object', properties: { stop: S('정류장 이름 또는 정류장 id'), limit: N('최대 노선 수(기본 40)') }, required: ['stop'] },
    run: async (bus, a) => { const d = await bus.routesAtStop(a); return { data: d, text: formatters.routesAtStop(d) }; },
  },
  {
    name: 'plan_trip', title: '최단시간 길 안내 (RAPTOR)',
    description: '출발지에서 도착지까지 가장 빨리 도착하는 버스 경로를 RAPTOR 알고리즘으로 계산합니다. 시뮬레이터에 내장된 실제 운행표(정류장별 통과 시각)를 쓰고, 300m 이내 정류장 사이 도보 환승과 환승 여유(기본 2분)를 반영합니다. 도착시각·환승횟수 파레토 최적 경로(탑승·하차 정류장과 시각, 도보, 대기시간)와 이후 출발 편을 돌려줍니다. from/to 는 정류장 이름(부분 일치) 또는 "위도,경도". depart 를 생략하면 지금(Asia/Seoul) 기준입니다. 운행표에 있는 정류장만 경로에 쓰입니다.',
    inputSchema: { type: 'object', properties: { from: S('출발지: 정류장 이름, "위도,경도", 또는 주소(예: 제주시청, "33.4996,126.5312", "제주시 문연로 6")'), to: S('도착지: 정류장 이름, "위도,경도", 또는 주소'), depart: S('출발 시각 HH:MM (생략하면 현재 시각, 한국 시간)'), day: DAY, maxTransfers: N('최대 환승 횟수(기본 3, 최대 6)'), maxWalkMeters: N('환승 도보 허용 거리 m(기본 300)'), accessMeters: N('좌표 입력 시 출발·도착 정류장까지 도보 반경 m(기본 500)'), walkSpeedKmh: N('도보 속도 km/h(기본 4.5)'), transferBufferMin: N('버스 환승 최소 여유 분(기본 2)'), count: N('이후 출발 편 개수(기본 2, 0~8)') }, required: ['from', 'to'] },
    run: async (bus, a) => { const d = await bus.planTrip(a); return { data: d, text: formatters.planTrip(d) }; },
  },
  {
    name: 'geocode_address', title: '주소 → 좌표 변환 (카카오)',
    description: '도로명주소·지번주소(또는 장소 이름)를 위도·경도로 바꾸고, 그 근처 버스 정류장을 알려줍니다. 서버에 카카오 REST API 키가 설정되어 있어야 합니다(사용자 키는 필요 없음). 예: "제주시 문연로 6", "제주시 연동 312-1". 지역명이 없으면 제주특별자치도로 보고 찾습니다.',
    inputSchema: { type: 'object', properties: { address: S('주소 또는 장소 이름 (예: 제주시 문연로 6)'), type: { type: 'string', enum: ['auto', 'road', 'parcel'], description: 'auto(기본): 주소 검색 후 없으면 장소(키워드) 검색, road: 도로명주소 결과 우선, parcel: 지번주소 결과 우선' }, radiusMeters: N('근처 정류장 반경 m(기본 500)'), limit: N('근처 정류장 최대 개수(기본 5)') }, required: ['address'] },
    run: async (bus, a) => { const d = await bus.geocodeAddress(a); return { data: d, text: formatters.geocodeAddress(d) }; },
  },
  {
    name: 'find_direct_routes', title: '직행 노선 찾기 (A → B, 보조)',
    description: '(시각과 무관한 보조 조회. 최단시간 경로는 plan_trip) 출발 정류장에서 도착 정류장까지 갈아타지 않고 가는 노선을 찾습니다(진행 방향 고려). 정거장 수, 예상 소요 분, 하루 운행횟수, 첫차·막차를 보여주고 after 를 주면 그 시각 이후 출발 시각을 알려줍니다.',
    inputSchema: { type: 'object', properties: { from: S('출발 정류장 이름'), to: S('도착 정류장 이름'), day: DAY, after: S('이 시각 이후 출발 편 (HH:MM, 선택)'), limit: N('최대 노선 수(기본 10)') }, required: ['from', 'to'] },
    run: async (bus, a) => { const d = await bus.findDirect(a); return { data: d, text: formatters.findDirect(d) }; },
  },
  {
    name: 'find_transfer_routes', title: '1회 환승 경로 찾기 (A → B, 보조)',
    description: '(보조 조회. 최단시간 경로는 plan_trip) 직행이 없을 때 1회 환승으로 갈 수 있는 노선 조합과 환승 정류장을 찾습니다(같은 정류장 또는 같은 이름·300m 이내 정류장에서 환승). 환승 대기시간은 계산하지 않습니다.',
    inputSchema: { type: 'object', properties: { from: S('출발 정류장 이름'), to: S('도착 정류장 이름'), limit: N('최대 경로 수(기본 8)'), maxWalkMeters: N('환승 시 허용 도보 거리 m(기본 300)') }, required: ['from', 'to'] },
    run: async (bus, a) => { const d = await bus.findTransfer(a); return { data: d, text: formatters.findTransfer(d) }; },
  },
  {
    name: 'nearest_stops', title: '좌표 근처 정류장',
    description: '위도·경도(또는 주소) 근처의 정류장을 가까운 순서로 알려줍니다(제주도 좌표: 위도 33.1~33.6, 경도 126.1~127.0).',
    inputSchema: { type: 'object', properties: { lat: N('위도'), lng: N('경도'), address: S('주소(위도·경도 대신, 서버에 카카오 REST API 키가 설정된 경우)'), radiusMeters: N('반경 m(기본 500)'), limit: N('최대 개수(기본 5)'), includeUnserved: { type: 'boolean' }, includeDrt: { type: 'boolean', description: '옵서버스 DRT 정류장도 포함' } }, required: [] },
    run: async (bus, a) => { const d = await bus.nearestStops(a); return { data: d, text: formatters.nearestStops(d) }; },
  },
  {
    name: 'get_schedule', title: '노선 시간표·첫차·막차·배차간격',
    description: '노선의 요일별 첫차·막차·하루 운행횟수·시간대별 운행횟수·평균 운행 간격(운행 시각에서 계산한 값)과 출발 시각표를 돌려줍니다. stop 을 주면 그 정류장 통과 시각 기준입니다. 공식 배차간격 자료가 아니라 시뮬레이터 운행표 기준입니다.',
    inputSchema: { type: 'object', properties: { route: S('노선번호'), stop: S('정류장 이름(선택, 생략 시 기점 출발 시각)'), pattern: N('패턴 번호(선택)'), day: DAY, after: S('이 시각 이후만 (HH:MM, 선택)'), limit: N('나열할 시각 수(기본 12)') }, required: ['route'] },
    run: async (bus, a) => { const d = await bus.getSchedule(a); return { data: d, text: formatters.getSchedule(d) }; },
  },
  {
    name: 'get_realtime_arrivals', title: '정류장 실시간 버스 도착정보 (TAGO)',
    description: '정류장(이름 부분 일치, 9자리 정류장 id, 또는 TAGO 정류소ID JEB…)에 곧 도착할 버스의 실시간 도착 예정 정보를 국토교통부 TAGO 버스도착정보 API로 조회합니다. 노선번호, 남은 정류장 수, 도착까지 남은 시간(분), 차량 유형(저상버스 등)을 도착이 빠른 순서로 돌려줍니다. 같은 이름의 방향별 정류장이 여러 곳이면 각각 조회합니다(최대 maxStops곳). route 로 특정 노선만 고를 수 있습니다. 실시간 정보가 없거나 도착 예정 버스가 없으면 시뮬레이터 운행표 기준의 다음 통과 예정 시각을 함께 보여 줍니다(실시간 아님). [우선순위] 시뮬레이터 운행표와 TAGO 실시간 도착 예정이 다르면 TAGO 실시간 정보가 우선입니다. 답할 때는 TAGO 도착 예정(source: tago)을 기준으로 하고, 운행표 시각(source: schedule)은 TAGO 실시간 정보가 없는 노선·정류장에 대한 대체 정보로만 안내하세요.',
    inputSchema: { type: 'object', properties: { stop: S('정류장 이름 또는 정류장 id (예: 제주시청(광양방면), 405002036)'), route: S('특정 노선만 보기 (예: 202, 여러 개는 쉼표로, 선택)'), maxStops: N('이름이 여러 정류장에 맞을 때 조회할 최대 정류장 수(기본 3, 최대 6)'), fallbackSchedule: { type: 'boolean', description: '운행표 기준 예정 시각을 참고로 함께 표시. 단 TAGO 실시간 정보가 있는 노선은 표시하지 않음(TAGO 우선). 생략하면 TAGO 정보가 없는 노선만 운행표로 보충' }, includeBusLocation: { type: 'boolean', description: '도착 예정 버스(최대 5개 노선)의 접근 위치(TAGO 버스위치정보)도 조회(기본 false)' } }, required: ['stop'] },
    openWorld: true,
    run: async (bus, a) => { const d = await getRealtimeArrivals(bus, a); return { data: d, text: formatRealtimeArrivals(d) }; },
  },
  {
    name: 'get_route_arrivals_near_place', title: '장소 주변 정류장 + 노선 방향·행선지·실시간 도착 (TAGO)',
    description: '사용자가 말한 장소(정류장 이름, 장소명·주소, 또는 "위도,경도") 주변의 정류장을 거리순으로 찾고, route 를 주면 그 노선이 서는 주변 정류장마다 정류장 위치(좌표·거리·도보 시간), 운행 방향(~방면), 다음 정류장, 행선지(종점), 실시간 도착 예정 시간(분)과 남은 정류장 수, 접근 중인 버스 위치를 알려줍니다. route 를 생략하면 주변 정류장별 도착 예정 버스 전체를 보여 줍니다. 실시간 정보가 없으면 시뮬레이터 운행표 기준 예정 시각을 대신 보여 줍니다. 예: "제주시청 근처에서 312번 언제 와?", "중문에서 600번 공항 방향". [우선순위] 시뮬레이터 운행표와 TAGO 실시간 도착 예정이 다르면 TAGO 실시간 정보가 우선입니다. 답할 때는 TAGO 도착 예정(source: tago)을 기준으로 하고, 운행표 시각(source: schedule)은 TAGO 실시간 정보가 없는 노선·정류장에 대한 대체 정보로만 안내하세요.',
    inputSchema: { type: 'object', properties: { place: S('장소: 정류장 이름, 장소명·주소, 또는 "위도,경도" (예: 제주시청, 제주국제공항, 제주시 문연로 6)'), lat: N('위도 (place 대신)'), lng: N('경도 (place 대신)'), route: S('버스 노선번호 (예: 312, 여러 개는 쉼표로, 선택)'), radiusMeters: N('주변 검색 반경 m (기본 600, 100~3000)'), maxStops: N('보여 줄 정류장 수 (기본 4, 최대 8)'), includeBusLocation: { type: 'boolean', description: '접근 중인 버스 위치 포함 (route 가 있을 때 기본 true)' }, fallbackSchedule: { type: 'boolean', description: '운행표 기준 예정 시각을 참고로 함께 표시. 단 TAGO 실시간 정보가 있는 노선은 표시하지 않음(TAGO 우선)' } } },
    openWorld: true,
    run: async (bus, a) => { const d = await getRouteArrivalsNearPlace(bus, a); return { data: d, text: formatRouteArrivalsNearPlace(d) }; },
  },
  {
    name: 'get_bus_locations', title: '노선 실시간 버스 위치 (TAGO)',
    description: '노선에서 지금 운행 중인 버스들의 실시간 위치(차량번호, 현재 정류소명·순서, 위도·경도)를 국토교통부 TAGO 버스위치정보 API로 조회합니다. stop 을 주면 그 정류장으로 접근 중인 버스의 위치와 정류장까지 직선거리도 알려줍니다. TAGO 노선ID는 그 노선이 서는 정류장의 도착정보에서 자동으로 찾습니다.',
    inputSchema: { type: 'object', properties: { route: S('노선번호 (예: 312)'), stop: S('접근 버스 위치를 볼 정류장 이름 또는 id (선택)'), routeId: S('TAGO 노선ID (선택, 예: JEB405131201. 알고 있을 때만)') }, required: ['route'] },
    openWorld: true,
    run: async (bus, a) => { const d = await getBusLocations(bus, a); return { data: d, text: formatBusLocations(d) }; },
  },
  {
    name: 'get_routes_through_stop', title: '정류장을 지나는 노선 (TAGO 정류소정보)',
    description: '정류장(이름, 9자리 id, 또는 TAGO 정류소ID JEB…)을 지나는 노선 목록을 국토교통부 TAGO 버스정류소정보(정류소별경유노선)로 조회합니다. 노선마다 TAGO 노선ID, 기점, 종점을 보여 주고, 내장 데이터의 경유 노선과 다른 점을 알려줍니다. 내장 데이터에 없는 정류장도 TAGO 에서 찾아봅니다.',
    inputSchema: { type: 'object', properties: { stop: S('정류장 이름 또는 정류장 id (예: 제주시청(광양방면), 405002036)') }, required: ['stop'] },
    openWorld: true,
    run: async (bus, a) => { const d = await getRoutesThroughStop(bus, a); return { data: d, text: formatRoutesThroughStop(d) }; },
  },
  {
    name: 'about_data', title: '데이터 안내',
    description: '이 서버가 담고 있는 데이터의 규모(노선·정류장 수), 원본 파일, 한계(요금·실시간 정보 없음)를 알려줍니다.',
    inputSchema: { type: 'object', properties: {} },
    run: async (bus) => { const d = await bus.info(); return { data: d, text: formatters.info(d) + '\n\n' + helpText() }; },
  },
];

export const toolListForMcp = () => TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: !!t.openWorld } }));

function coerce(schema, args) {
  const out = {}; args = args && typeof args === 'object' ? args : {};
  for (const [k, def] of Object.entries(schema.properties || {})) {
    let v = args[k]; if (v === undefined || v === null || v === '') continue;
    if (def.type === 'number') { v = Number(v); if (!Number.isFinite(v)) throw new Error(`'${k}' 는 숫자여야 합니다`); }
    else if (def.type === 'boolean') v = v === true || v === 'true';
    else v = String(v);
    out[k] = v;
  }
  for (const r of schema.required || []) if (out[r] === undefined) throw new Error(`필수 인자 '${r}' 가 없습니다`);
  return out;
}

/** 도구 하나 실행 → MCP tools/call 결과 */
export async function callTool(bus, name, args) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { isError: true, content: [{ type: 'text', text: `알 수 없는 도구: ${name}` }] };
  try {
    const { data, text } = await tool.run(bus, coerce(tool.inputSchema, args));
    return { content: [{ type: 'text', text }], structuredContent: data && typeof data === 'object' && !Array.isArray(data) ? data : { result: data } };
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: '오류: ' + (e?.message || e) }] };
  }
}

const rpcErr = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

/** JSON-RPC 메시지 1개 처리. 알림이면 null */
export async function handleRpc(bus, msg) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    if (msg && msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined)) return null; // 클라이언트의 응답
    return rpcErr(msg?.id, -32600, 'Invalid Request');
  }
  const { id, method, params } = msg;
  const isNotification = id === undefined;
  try {
    switch (method) {
      case 'initialize': {
        const want = params?.protocolVersion;
        const protocolVersion = SUPPORTED_PROTOCOLS.includes(want) ? want : SUPPORTED_PROTOCOLS[0];
        return { jsonrpc: '2.0', id, result: { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS } };
      }
      case 'ping': return { jsonrpc: '2.0', id, result: {} };
      case 'tools/list': return { jsonrpc: '2.0', id, result: { tools: toolListForMcp() } };
      case 'tools/call': {
        if (!params?.name) return rpcErr(id, -32602, 'name 이 필요합니다');
        return { jsonrpc: '2.0', id, result: await callTool(bus, params.name, params.arguments) };
      }
      case 'resources/list': return { jsonrpc: '2.0', id, result: { resources: [] } };
      case 'resources/templates/list': return { jsonrpc: '2.0', id, result: { resourceTemplates: [] } };
      case 'prompts/list': return { jsonrpc: '2.0', id, result: { prompts: [] } };
      default:
        if (isNotification || method.startsWith('notifications/')) return null;
        return rpcErr(id, -32601, `Method not found: ${method}`);
    }
  } catch (e) {
    return isNotification ? null : rpcErr(id, -32603, String(e?.message || e));
  }
}
