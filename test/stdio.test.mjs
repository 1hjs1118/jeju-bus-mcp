// 실제 MCP 클라이언트(SDK)로 stdio 서버에 연결해 모든 도구를 호출
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { root } from './helpers.mjs';

const CALLS = {
  ask: { question: '제주시청에서 중문 가는 가장 빠른 길' },
  plan_trip: { from: '제주시청', to: '중문', depart: '09:00', day: 'weekday' },
  search_routes: { query: '202' },
  get_route: { route: '202' },
  list_route_stops: { route: '202', pattern: 0 },
  search_stops: { query: '제주시청' },
  routes_at_stop: { stop: '제주공항' },
  find_direct_routes: { from: '제주공항', to: '서귀포버스터미널', after: '08:00' },
  find_transfer_routes: { from: '성산일출봉', to: '한라병원' },
  nearest_stops: { lat: 33.4996, lng: 126.5312 },
  get_schedule: { route: '202', day: 'weekday' },
  about_data: {},
  geocode_address: { address: '제주시 문연로 6' },
  get_realtime_arrivals: { stop: '405002036' },
  get_route_arrivals_near_place: { place: '제주시청', route: '312' },
  get_bus_locations: { route: '312' },
  get_routes_through_stop: { stop: '405002036' },
};

test('stdio: 도구 목록과 전체 호출', async () => {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'server/stdio.mjs')] }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), Object.keys(CALLS).sort());
  for (const t of tools) assert.ok(t.description && /[가-힣]/.test(t.description), t.name + ' 설명(한국어)');
  for (const [name, args] of Object.entries(CALLS)) {
    const r = await client.callTool({ name, arguments: args });
    if (['get_realtime_arrivals', 'get_route_arrivals_near_place', 'get_bus_locations', 'get_routes_through_stop'].includes(name) && !process.env.TAGO_SERVICE_KEY) {
      assert.ok(r.content[0].text.includes('TAGO_SERVICE_KEY'), name);
      continue;
    }
    if (name === 'geocode_address' && !process.env.VWORLD_KEY && !process.env.KAKAO_REST_KEY) {
      // 키가 없으면 안내 메시지와 함께 오류를 돌려줘야 한다 (다른 도구는 영향 없음)
      assert.ok(r.content[0].text.includes('KAKAO_REST_KEY'));
      continue;
    }
    assert.ok(!r.isError, `${name}: ${JSON.stringify(r.content)}`);
    assert.ok(r.content[0].text.length > 5, name);
  }
  const bad = await client.callTool({ name: 'get_route', arguments: {} });
  assert.equal(bad.isError, true);
  await client.close();
});
