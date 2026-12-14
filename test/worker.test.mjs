// Worker 를 Node 안에서 직접 호출(wrangler 없이): CORS·JSON-RPC 검증
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/src/index.js';

const call = (method, url, body, headers = {}) => worker.fetch(new Request('http://x' + url, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) }), {});

test('CORS 사전요청(Origin: null)', async () => {
  const r = await call('OPTIONS', '/mcp', undefined, { Origin: 'null', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,mcp-session-id' });
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.match(r.headers.get('access-control-allow-headers').toLowerCase(), /mcp-session-id/);
  assert.match(r.headers.get('access-control-expose-headers').toLowerCase(), /mcp-session-id/);
});
test('initialize / tools/list / tools/call / 알림', async () => {
  let r = await call('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }, { Origin: 'null' });
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.equal((await r.json()).result.serverInfo.name, 'jeju-bus-mcp');
  r = await call('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' });
  assert.equal(r.status, 202);
  r = await call('POST', '/mcp', { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal((await r.json()).result.tools.length, 12);
  r = await call('POST', '/mcp', { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'routes_at_stop', arguments: { stop: '제주공항' } } });
  const j = await r.json();
  assert.ok(j.result.content[0].text.includes('노선'));
  assert.ok(j.result.structuredContent.routeCount > 10);
});
test('배치·오류', async () => {
  let r = await call('POST', '/mcp', [{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_route', arguments: {} } }]);
  const arr = await r.json();
  assert.equal(arr.length, 2);
  assert.equal(arr[1].result.isError, true); // 필수 인자 누락
  r = await call('POST', '/mcp', 'not json'); assert.equal(r.status, 400);
  r = await call('POST', '/mcp', { jsonrpc: '2.0', id: 5, method: 'nope' }); assert.equal((await r.json()).error.code, -32601);
  r = await call('GET', '/mcp'); assert.equal(r.status, 405);
  r = await call('GET', '/health'); assert.equal((await r.json()).ok, true);
});
