// Cloudflare Worker — 제주 버스 MCP (Streamable HTTP, 인증 없음, stateless)
//   POST /mcp   JSON-RPC (initialize / tools/list / tools/call …)  → application/json
//   GET  /mcp   안내(405). 이 서버는 서버→클라이언트 SSE 스트림을 쓰지 않습니다.
//   GET  /health, /  → 상태/안내 (정적 자산이 있으면 / 는 데모 페이지)
//   OPTIONS *   CORS 사전요청 (file:// 페이지의 Origin: null 포함 모두 허용)
import '../../docs/data/jeju-bus-data.js'; // 부작용: globalThis.JEJU_BUS_DATA 설정 (번들에 포함됨)
import { createBus } from '../../docs/lib/jeju-bus.mjs';
import { handleRpc, SERVER_INFO, TOOLS } from '../../docs/lib/mcp-tools.mjs';
import { selectGeocoder, geocoderProvider } from '../../docs/lib/geocode.mjs';
import { createTagoClient, tagoConfigured } from '../../docs/lib/tago.mjs';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID',
  'Access-Control-Expose-Headers': 'Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Max-Age': '86400',
};
const json = (body, status = 200, extra = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, ...extra } });

const bus = createBus({ data: globalThis.JEJU_BUS_DATA });
const getBus = () => bus;
// 경로탐색(RAPTOR) 색인을 모듈 로드(시작) 시점에 미리 만들어 요청 CPU 시간을 아낍니다.
await bus.warm();
// 주소→좌표 변환기. 기본은 카카오 로컬 API(비밀값 KAKAO_REST_KEY), 카카오 키가 없고 VWORLD_KEY 만 있으면 브이월드. env 객체가 바뀔 때만 다시 만듭니다.
let geoEnv = null;
function attachGeocoder(env) {
  if (geoEnv === env) return;
  geoEnv = env;
  bus.geocoder = selectGeocoder(env);
  bus.tago = createTagoClient(env); // 실시간 도착정보(TAGO). 비밀값 TAGO_SERVICE_KEY 가 없으면 해당 도구가 안내 메시지를 돌려줌 // 키가 없으면 '설정되지 않음' 안내를 돌려줌 // 키가 없으면 '설정되지 않음' 안내를 돌려줌
}

export default {
  async fetch(request, env) {
    attachGeocoder(env);
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

    if (url.pathname === '/mcp' || url.pathname === '/mcp/') {
      if (request.method === 'POST') {
        let body;
        try { body = await request.json(); } catch { return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400); }
        const b = getBus();
        if (Array.isArray(body)) {
          const out = (await Promise.all(body.map((m) => handleRpc(b, m)))).filter(Boolean);
          return out.length ? json(out) : new Response(null, { status: 202, headers: CORS });
        }
        const res = await handleRpc(b, body);
        return res ? json(res) : new Response(null, { status: 202, headers: CORS });
      }
      if (request.method === 'DELETE') return new Response(null, { status: 405, headers: { ...CORS, Allow: 'POST, OPTIONS' } }); // 세션 없음
      // GET: Streamable HTTP 의 선택 기능(SSE)은 지원하지 않음
      return json({ error: 'POST 로 JSON-RPC 요청을 보내세요. 이 서버는 stateless 이며 SSE 스트림을 제공하지 않습니다.' }, 405, { Allow: 'POST, OPTIONS' });
    }

    if (url.pathname === '/health') {
      const info = await getBus().info();
      return json({ ok: true, server: SERVER_INFO, tools: TOOLS.map((t) => t.name), geocoder: geocoderProvider(env), tago: tagoConfigured(env), data: info });
    }

    if (env?.ASSETS) { // 정적 자산(docs/ 데모 페이지)이 연결된 경우
      const r = await env.ASSETS.fetch(request);
      if (r.status !== 404) return r;
    }
    if (url.pathname === '/') {
      return new Response(`제주 버스 MCP 서버\nMCP 주소: ${url.origin}/mcp (인증키 불필요, Streamable HTTP)\n상태: ${url.origin}/health\n`, { headers: { 'Content-Type': 'text/plain; charset=utf-8', ...CORS } });
    }
    return json({ error: 'not found' }, 404);
  },
};
