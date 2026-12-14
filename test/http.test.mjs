// 실제 MCP 클라이언트(SDK)로 Streamable HTTP(Worker)에 연결. WORKER_URL 이 있어야 실행됩니다.
//   터미널 1: npx wrangler dev     터미널 2: WORKER_URL=http://127.0.0.1:8787/mcp npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const URL_ = process.env.WORKER_URL;
test('Streamable HTTP: SDK 클라이언트로 목록·호출', { skip: !URL_ && 'WORKER_URL 없음' }, async () => {
  const client = new Client({ name: 'http-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(URL_)));
  const { tools } = await client.listTools();
  assert.equal(tools.length, 12);
  const r = await client.callTool({ name: 'ask', arguments: { question: '제주공항 지나는 버스' } });
  assert.ok(!r.isError && r.content[0].text.includes('노선'));
  const s = await client.callTool({ name: 'get_schedule', arguments: { route: '202' } });
  assert.ok(s.structuredContent.patterns.length > 0);
  await client.close();
});
test('실서버 CORS 사전요청(Origin: null)', { skip: !URL_ && 'WORKER_URL 없음' }, async () => {
  const r = await fetch(URL_, { method: 'OPTIONS', headers: { Origin: 'null', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' } });
  assert.ok(r.status === 204 || r.status === 200);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
});
