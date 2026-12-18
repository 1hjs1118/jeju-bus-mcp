# 제주 버스 MCP (jeju-bus-mcp)

제주 버스 시뮬레이터(`JEJU_BUS_simulation*.html`)에 내장된 **노선·정류장·운행표**로 버스 질문에 답하는 MCP 서버입니다.
**인증키가 필요 없고**, `file://` 로 연 HTML 페이지에서도 호출할 수 있습니다.

| 쓰는 방법 | 설명 |
|---|---|
| **Cloudflare Worker (원격 MCP)** | `https://jeju-bus-mcp.hjs1118.workers.dev/mcp` — Streamable HTTP, CORS 전체 허용(`Origin: null` 포함). 주 사용 방식 |
| 로컬 stdio MCP | `npx github:1hjs1118/jeju-bus-mcp` — Claude Desktop / Cursor 에 연결 |
| 브라우저 라이브러리 | `docs/lib/jeju-bus.js` (`<script src>`, file:// 가능) 또는 `jeju-bus.mjs` (ES 모듈) |
| 데모 페이지 | `docs/index.html` — 질문 상자. Worker 주소가 있으면 MCP로, 없으면 오프라인 데이터로 답함 |

> ⚠️ 노선·정류장·시간표 데이터는 시뮬레이터에 들어 있는 값 그대로이며 공식 시간표가 아닙니다. 실시간 도착·버스 위치는 국토교통부 TAGO API 로 조회합니다(아래 TAGO 설정). 요금 정보는 없습니다.

## 도구 (17개)

| 도구 | 용도 |
|---|---|
| `plan_trip` | **최단시간 길 안내 (RAPTOR)**. 출발·도착(이름, "위도,경도" 또는 주소), 출발 시각(기본: 지금, 한국시간), 요일, 최대 환승(기본 3). 도착시각·환승횟수 파레토 경로, 탑승/하차 정류장·시각, 도보, 대기, 이후 출발 편 |
| `ask` | 한국어 질문을 해석해 알맞은 조회를 실행 ("제주시청에서 중문 가는 가장 빠른 길", "202번 첫차 막차" …) |
| `search_routes` / `get_route` | 노선번호·표기명·유형·정류장으로 노선 찾기 / 노선 상세(운수사, 패턴별 기·종점, 첫차·막차) |
| `list_route_stops` | 노선의 정류장 목록(운행 순서) |
| `search_stops` / `routes_at_stop` | 정류장 이름 퍼지 검색 / 그 정류장을 지나는 노선 |
| `geocode_address` | **주소 → 좌표 변환(카카오 로컬 API)**. 도로명주소·지번주소·장소 이름을 위도·경도로 바꾸고 근처 정류장을 알려줌. 서버에 `KAKAO_REST_KEY` 비밀값이 있어야 하며, 사용자는 키가 필요 없음 |
| `nearest_stops` | 좌표 근처 정류장(`address` 로 주소도 가능) |
| `get_schedule` | 요일별 첫차·막차·운행횟수·시간대별 횟수·평균 간격(운행 시각에서 계산)·시각표 |
| `find_direct_routes`, `find_transfer_routes` | (보조) 시각과 무관한 직행 / 1회 환승 노선 조회 |
| `get_realtime_arrivals` | **정류장 실시간 도착정보 (TAGO)**. 정류장 이름/id → 도착 예정 버스의 노선번호, 도착까지 분(초), 남은 정류장 수, 차량 유형(저상 등), 방향·행선지. 실시간이 없으면 운행표 기준 예정 시각. 내장 데이터에 없는 정류장 이름은 TAGO 정류소정보로 찾음. TAGO 실시간이 운행표보다 우선 |
| `get_route_arrivals_near_place` | **장소 + 노선 → 주변 정류장·방향·행선지·실시간 도착**. 장소(정류장 이름, 장소명·주소, 좌표) 주변 정류장을 거리순으로 찾고, 그 노선이 서는 정류장마다 좌표·거리, ~방면, 다음 정류장, 종점, 실시간 도착, 접근 중 버스 위치. TAGO 정류소정보의 주변 정류장 중 내장 데이터에 없는 곳도 합쳐서 조회. TAGO 실시간이 운행표보다 우선 |
| `get_bus_locations` | **노선 실시간 버스 위치 (TAGO 버스위치정보)**. 운행 중 버스의 차량번호, 현재 정류소·순서, 좌표. stop 을 주면 그 정류장 접근 버스 위치 |
| `get_routes_through_stop` | **정류장을 지나는 노선 (TAGO 정류소정보)**. 노선마다 TAGO 노선ID, 기점·종점, 내장 데이터의 경유 노선과 다른 점 |
| `about_data` | 데이터 규모와 한계 |

### 길 안내(RAPTOR) 동작 방식
- 알고리즘: RAPTOR (Delling·Pajor·Werneck 2012). 라운드 k = 버스를 k번 탄 경로. 실제 **운행(trip)별 정류장 통과 시각**을 그대로 사용합니다(5,750개 운행, 840개 패턴).
- 결과: 환승횟수별로 더 빨리 도착하는 경우만 남긴 **파레토 최적 경로**(예: 환승 1회 76분 vs 직행 149분), 그리고 `count`(기본 2)개의 "이후 출발 편"(가장 빠른 경로의 첫 승차 뒤로 다시 탐색).
- **환승 도보**: 정류장 간 직선거리 ≤ 300m(`maxWalkMeters`), 도보 4.5km/h(`walkSpeedKmh`). 버스→버스 환승에는 최소 2분 여유(`transferBufferMin`). 연속 도보는 하지 않음.
- **주소 입력**: "제주시 문연로 6", "연동 312-1" 처럼 주소로 보이는데 정류장 이름과 맞지 않으면 카카오 로컬 API로 좌표를 구한 뒤 그 좌표에서 걸어가는 것으로 계산합니다(서버에 `KAKAO_REST_KEY` 가 설정된 경우). 예: `ask("평일 9시에 제주시 문연로 6에서 중문 가는 가장 빠른 길")`.
- **좌표 입력**: `"33.4996,126.5312"` 처럼 주면 반경 `accessMeters`(기본 500m) 안 정류장까지 걸어가는 것으로 계산.
- 요일은 `weekday`/`weekend`(생략하면 오늘, Asia/Seoul). 공휴일 정보가 없어 토·일만 주말로 봅니다. 자정을 넘긴 전날 막차는 고려하지 않습니다.
- **한계**: 운행표에 있는 정류장만 경로에 쓰입니다. 노선에 따라 전 정류장이 들어 있기도 하고(예: 201번 187개) 주요 정류장(시간점)만 들어 있기도 해서(전체 패턴 중앙값 16개), 실제로는 더 가까운 정류장/노선이 있어도 찾지 못할 수 있습니다. 정류장 이름 입력은 이름이 같거나 앞부분이 같은 정류장 중 노선이 많은 상위 6개 이름 묶음을 씁니다(“중문”, “성산” 같은 짧은 이름은 여러 정류장에 걸침).
- 검증: `test/raptor.test.mjs` 가 무작위 정류장 쌍에서 RAPTOR 도착시각을 **라운드 제한 없는 시간 의존 최단경로(다익스트라) 기준 구현**과 비교하고(수백 쌍 일치 확인), 반환된 모든 버스 구간이 원본 시간표에 존재하는지 확인합니다.

## 데이터

`scripts/extract.mjs` 가 시뮬레이터 HTML 안의 전역 객체(`BUS_DATA`, `TRIP_DATA`, `DRT_DATA`, `ROUTE_DEMAND`, `ROUTE_OPERATOR_LIST`, `ROUTE_DRT_LIST`)를 이름으로 찾아 JSON 으로 옮깁니다. 새 버전 HTML이 나오면 다시 실행하세요.

```bash
npm install
node scripts/extract.mjs /경로/JEJU_BUS_simulation.html --source-name JEJU_BUS_simulation.html   # docs/data/* 생성
npm run build:global                                                                             # docs/lib/jeju-bus.js 재생성
```

| 파일(`docs/data/`) | 내용 |
|---|---|
| `meta.json` | 규모, 원본 SHA-256, 시뮬레이터 버전 힌트 |
| `stops.json` | 정류장 4,313곳: id·이름·위도·경도·시/동 (`served`=노선이 서는 곳 3,111) |
| `routes.json` | 노선 244개: 유형, 표기명, 운수사·전화, 패턴(정류장 id 순서) 840개 |
| `timetable/<노선>.json`, `timetables.json` | 패턴별 운행(trip) 5,750개: 요일구분 `d`(0 평일, 1 주말·공휴일, 2 매일) + 정류장별 통과 시각(분, 1440↑ = 익일) |
| `drt_stops.json` | 옵서버스(DRT) 정류장 1,249곳 (이름·좌표) |
| `jeju-bus-data.js` | 위 전부를 `globalThis.JEJU_BUS_DATA` 로 정의하는 스크립트 (file:// 오프라인용, Worker 번들에도 사용) |

HTML에 **없는** 것(요금, 실시간 도착, 공식 배차간격, 노선 방향 명칭)은 만들지 않았습니다. 배차간격은 운행 시각에서 계산한 값이며 그렇게 표시됩니다. 노선 번호에 딸린 방향은 정류장 순서(기점→종점)로 보여 줍니다.

## 구조

```
docs/                 정적 파일(GitHub Pages 또는 Worker 자산으로 서빙)
  index.html          데모 (file:// 가능)
  config.js           Worker 주소 설정
  lib/raptor.mjs      RAPTOR 길찾기
  lib/jeju-bus.mjs    질의 라이브러리(정류장 퍼지 매칭, 노선·시간표·직행·환승·근처 정류장, plan_trip)
  lib/geocode.mjs     주소→좌표 변환 선택(카카오 우선, 브이월드 예비) + 브이월드
  lib/kakao-geocode.mjs 주소→좌표 변환(카카오 로컬 API)
  lib/ask.mjs         한국어 질문 해석
  lib/mcp-tools.mjs   MCP 도구 정의 + JSON-RPC 처리 (Worker·stdio·브라우저 공용)
  lib/mcp-client.mjs  브라우저용 최소 MCP(HTTP) 클라이언트
  lib/jeju-bus.js     위 4개를 합친 클래식 스크립트(자동 생성, file://용)
  data/               추출된 JSON
worker/src/index.js   Cloudflare Worker (POST /mcp)
wrangler.jsonc        Worker 설정
server/stdio.mjs      stdio MCP 서버 (@modelcontextprotocol/sdk)
scripts/              extract.mjs, build-global.mjs
test/                 node:test (라이브러리·RAPTOR 오라클·Worker·stdio·HTTP·Chrome file://)
```

## 1) Cloudflare Worker 배포 (인증키 불필요, 무료 플랜 가능)

번들: 스크립트 약 3.1MB(**gzip 약 650KB**, 무료 플랜 한도 3MB 압축 이내) + 정적 자산(`docs/`, 데모 페이지·JSON). RAPTOR 색인은 Worker 시작 시 메모리에서 만들어 따로 올릴 파일이 없습니다.

**방법 A — 내 PC에서 직접 (가장 간단)**
```bash
git clone https://github.com/1hjs1118/jeju-bus-mcp && cd jeju-bus-mcp
npm install
npx wrangler login          # 브라우저로 Cloudflare 로그인 (무료 계정)
npx wrangler deploy         # → https://jeju-bus-mcp.hjs1118.workers.dev
```

**방법 B — GitHub 연결(push 하면 자동 배포)**: Cloudflare 대시보드 → Workers & Pages → Create → *Import a repository* → `jeju-bus-mcp` 선택. Root directory `/`(기본), Build command 비움, Deploy command `npx wrangler deploy`.

배포 확인:
```bash
curl https://jeju-bus-mcp.hjs1118.workers.dev/health
curl -X POST https://jeju-bus-mcp.hjs1118.workers.dev/mcp -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"plan_trip","arguments":{"from":"제주공항","to":"성산","depart":"09:00"}}}'
```
배포한 주소로 데모를 열면(같은 주소 `/`) 자동으로 `/mcp` 에 연결됩니다. 로컬 HTML 에서는 `docs/config.js` 의 `mcpUrl` 에 주소를 넣거나 `index.html?mcp=https://…/mcp` 로 엽니다.

> **무료 플랜 CPU 한도**: Workers 무료 플랜은 요청당 CPU 10ms 입니다. `plan_trip` 1회 탐색은 약 3~5ms이고 "이후 출발 편"(`count`)이 늘수록 탐색을 더 하므로 `count` 2~3 에서 한도를 넘으면(오류 1102) `count: 0` 으로 부르거나 유료 플랜($5/월)을 쓰세요.

### file:// 페이지에서 직접 호출하는 법
Worker 는 `Access-Control-Allow-Origin: *`, `OPTIONS` 사전요청 응답, `Mcp-Session-Id` 노출 헤더를 제공하므로 `Origin: null` 인 file:// 페이지도 `fetch` 할 수 있습니다. 가장 작은 예: `examples/minimal-file-client.html`. 라이브러리를 쓰면:
```html
<script src="docs/lib/jeju-bus.js"></script>
<script>
  const c = new JejuBus.McpHttpClient('https://jeju-bus-mcp.hjs1118.workers.dev/mcp');
  c.callToolText('plan_trip', { from: '제주시청', to: '중문', depart: '09:00' }).then(console.log);
</script>
```

## 주소 → 좌표 변환 (카카오 로컬 API) 설정

`geocode_address` 와 주소로 하는 길안내는 서버가 **카카오 로컬(Local) API** 를 대신 호출합니다. REST API 키는 Cloudflare Worker 비밀값 `KAKAO_REST_KEY` 에만 두므로 MCP 를 쓰는 사람은 여전히 키가 필요 없습니다. 키가 없으면 이 기능만 "설정되어 있지 않습니다" 안내를 돌려주고 다른 도구는 그대로 동작합니다.

> 처음에는 브이월드 지오코더를 썼지만, 배포된 Cloudflare Worker 에서 브이월드(`api.vworld.kr`)를 부르면 매번 HTTP 520 이 돌아와 카카오로 바꿨습니다. 브이월드 코드는 `KAKAO_REST_KEY` 가 없고 `VWORLD_KEY` 만 있을 때 쓰는 예비로 남겨 두었습니다.

- 동작: **주소로 좌표 변환** `GET https://dapi.kakao.com/v2/local/search/address.json?query=…&analyze_type=similar` (도로명·지번 주소 모두 지원) → 결과가 없으면 **키워드로 장소 검색** `GET https://dapi.kakao.com/v2/local/search/keyword.json?query=…&rect=126.1,33.1,127.0,33.6` (제주 범위). 키는 헤더 `Authorization: KakaoAK <REST API 키>` 로 보냅니다. 지역명이 없으면 `제주특별자치도` 를 붙이고, 결과가 제주 밖이면 경고합니다.
- 변환 결과는 저장하거나 캐시하지 않습니다.
- `/health` 의 `geocoder` 값: `"kakao"`(카카오 키 있음), `"vworld"`(카카오 키 없이 브이월드 키만 있음), `false`(키 없음).
- 브라우저 오프라인 라이브러리(`docs/lib/jeju-bus.js` 를 file:// 로 직접 쓰는 경우)에서는 키가 없으므로 주소 변환을 쓸 수 없고 안내 메시지가 나옵니다. 데모 페이지가 Worker 에 연결돼 있으면 Worker 가 변환합니다.

### 1. REST API 키 받기
1. [카카오 디벨로퍼스](https://developers.kakao.com) 로그인 → **내 애플리케이션** → 애플리케이션 추가(예: `제주버스MCP`).
2. 앱 → **앱 키** 에서 **REST API 키** 를 확인합니다(JavaScript 키·Admin 키 아님).
3. 앱 → **카카오맵** → **사용 설정** 을 **ON** 으로 켭니다. 꺼져 있으면 키가 맞아도 403(`disabled OPEN_MAP_AND_LOCAL service`)이 납니다. 카카오 정책상 개발자 계정마다 처음 카카오맵을 켠 앱에만 무료 쿼터가 주어지고, 그 뒤 앱은 권한 신청이나 비즈월렛 연결이 필요할 수 있습니다.
4. REST API 키에 **호출 허용 IP** 를 설정했다면 비워 두세요(Worker 의 IP 는 고정되어 있지 않습니다).
5. 키는 **저장소(공개)나 코드, 채팅에 넣지 말고** 아래 비밀값으로만 등록합니다.

### 2. Cloudflare Worker 비밀값으로 등록 (둘 중 하나)
- **대시보드**: Workers & Pages → `jeju-bus-mcp` → Settings → **Variables and Secrets** → Add → Type **Secret**, 이름 `KAKAO_REST_KEY`, 값에 REST API 키 → Deploy.
- **명령어** (저장소 폴더에서):
  ```bash
  npx wrangler secret put KAKAO_REST_KEY
  # 프롬프트에 REST API 키를 붙여 넣고 Enter
  ```
- 비밀값은 코드를 다시 배포해도 유지됩니다. 기존 `VWORLD_KEY` 는 지우지 않아도 됩니다(카카오 키가 있으면 쓰지 않음).

### 3. 로컬 개발
- `npx wrangler dev` 로 시험할 때는 저장소 폴더에 `.dev.vars` 파일을 만들고 `KAKAO_REST_KEY=REST_API_키` 한 줄을 넣습니다. `.dev.vars` 는 `.gitignore` 에 있어 커밋되지 않습니다.
- 로컬 stdio 서버(`server/stdio.mjs`)는 환경변수 `KAKAO_REST_KEY` (없으면 `VWORLD_KEY`) 가 있을 때만 주소 변환을 합니다.

### 4. 확인
```bash
curl https://jeju-bus-mcp.hjs1118.workers.dev/health      # "geocoder": "kakao" 이면 키 등록됨
curl -X POST https://jeju-bus-mcp.hjs1118.workers.dev/mcp -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"ask","arguments":{"question":"평일 9시에 제주시 연사길 89-7에서 중문 가는 가장 빠른 길"}}}'
```
오류가 나면: **401** REST API 키 오류(키 종류·값 확인), **403** 카카오맵 사용 설정이 꺼져 있음(또는 호출 허용 IP 제한), **429** 사용량 한도(쿼터) 초과, 시간 초과는 잠시 후 다시 시도.

## 실시간 버스 정보 (국토교통부 TAGO) 설정

- 사용 API: 버스도착정보 `https://apis.data.go.kr/1613000/ArvlInfoInqireService` (`getSttnAcctoArvlPrearngeInfoList`, `getSttnAcctoSpcifyRouteBusArvlPrearngeInfoList`), 버스위치정보 `https://apis.data.go.kr/1613000/BusLcInfoInqireService` (`getRouteAcctoBusLcList`, `getRouteAcctoSpcifySttnAccesBusLcInfo`), 버스정류소정보 `https://apis.data.go.kr/1613000/BusSttnInfoInqireService` (`getSttnNoList` 정류소명 검색, `getCrdntPrxmtSttnList` 좌표 주변 정류소, `getSttnThrghRouteList` 정류소별 경유노선).
- 제주 도시코드 `cityCode=39`, 정류소ID `nodeId` = `JEB` + 기존 데이터의 9자리 정류장 id (예: 405002036 → `JEB405002036`). 접두어 없이 보내면 0건이 옵니다.
- TAGO 노선ID(`routeId`, 예: `JEB405131201`)는 도착정보 응답의 `routeid` 에서 얻고, 도착정보가 없으면 정류소별 경유노선(`getSttnThrghRouteList`, 파라미터는 소문자 `nodeid`)에서 노선번호로 찾습니다.
- 버스정류소정보 활용: 내장 데이터에서 정류장 이름을 못 찾으면 `getSttnNoList` 로 찾고, 장소·좌표 주변 조회에서는 `getCrdntPrxmtSttnList` 로 찾은 정류장 중 내장 데이터에 없는 곳을 TAGO 전용 정류장으로 합쳐 도착정보를 조회합니다. 정류소·경유노선 조회 결과는 약 12시간 캐시합니다.
- **우선순위**: 시뮬레이터 운행표와 TAGO 실시간 도착 예정이 다르면 TAGO 실시간이 우선입니다. TAGO 실시간 정보가 있는 노선은 그 도착 예정(`source: "tago"`)만 기준으로 보여 주고, 운행표 시각(`source: "schedule"`)은 TAGO 정보가 없는 노선·정류장에만 대체로 보여 줍니다.
- 비밀값: **`TAGO_SERVICE_KEY`** 하나에 공공데이터포털 **Decoding 키**(끝이 `==`)를 저장합니다. 도착정보·버스위치정보·버스정류소정보가 함께 씁니다. Encoding 키(`%3D%3D` 포함)를 넣어도 `%` 가 있으면 먼저 풀어서 씁니다. 필요하면 `TAGO_ARVL_KEY`(도착정보), `TAGO_BUSLC_KEY`(버스위치), `TAGO_STTN_KEY`(버스정류소정보)로 각각 다른 키를 줄 수 있습니다.

  ```bash
  npx wrangler secret put TAGO_SERVICE_KEY
  ```

  또는 대시보드 → Workers & Pages → `jeju-bus-mcp` → Settings → Variables and Secrets → Secret `TAGO_SERVICE_KEY` (코드를 대시보드 편집기에 붙여 넣는 경우에도 비밀값은 따로 등록).
- 키가 없으면 실시간 도구는 안내 메시지를 돌려주고, 운행표 기준 예정 시각과 기존 도구는 그대로 동작합니다. `/health` 의 `tago` 가 `true` 면 키가 등록된 것입니다.
- 로컬: `wrangler dev` 는 `.dev.vars` 에 `TAGO_SERVICE_KEY=...`, stdio 서버는 환경변수 `TAGO_SERVICE_KEY`.

## 2) Claude Desktop / Cursor 설정
`examples/claude_desktop_config.json`, `examples/cursor_mcp.json` 참고.

```jsonc
// Claude Desktop (claude_desktop_config.json) — 로컬 stdio
{ "mcpServers": { "jeju-bus": { "command": "npx", "args": ["-y", "github:1hjs1118/jeju-bus-mcp"] } } }
// Claude Desktop — 원격(Worker)을 mcp-remote 로
{ "mcpServers": { "jeju-bus-remote": { "command": "npx", "args": ["-y", "mcp-remote", "https://jeju-bus-mcp.hjs1118.workers.dev/mcp"] } } }
// Cursor (.cursor/mcp.json) — 원격 URL 직접
{ "mcpServers": { "jeju-bus": { "url": "https://jeju-bus-mcp.hjs1118.workers.dev/mcp" } } }
```

## 3) (선택) GitHub Pages
Worker 없이 정적 데모만 올리려면 저장소 Settings → Pages → Source 를 **GitHub Actions** 로 하고 `.github/workflows/pages.yml` 을 사용하세요(`docs/` 게시). Pages 는 `Access-Control-Allow-Origin: *` 로 응답하므로 `createBus({ baseUrl: 'https://1hjs1118.github.io/jeju-bus-mcp/data/' })` 로 JSON 을 불러다 쓸 수도 있습니다. 이 경우 MCP 는 아니고 라이브러리 방식입니다.

## 개발·테스트
```bash
npm install
npm test                                   # 라이브러리, RAPTOR(오라클 비교), Worker(in-process), stdio(MCP SDK 클라이언트), 헤드리스 Chrome file://
npx wrangler dev                           # 로컬 Worker (http://127.0.0.1:8787/mcp)
WORKER_URL=http://127.0.0.1:8787/mcp npm test   # 위 Worker 에 대해 SDK HTTP 클라이언트·file:// 브라우저 테스트까지
```

## 라이선스·데이터 주의
라이선스는 아직 지정하지 않았습니다. 승차 인원(노선·정류장별 일평균 승차)은 공개 저장소에 올리지 않기로 해서 데이터와 도구에서 모두 뺐습니다. 운수사 전화번호는 포함되어 있습니다.
