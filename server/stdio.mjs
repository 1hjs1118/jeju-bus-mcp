#!/usr/bin/env node
// 로컬 stdio MCP 서버 (Claude Desktop / Cursor 용). 같은 docs/lib 코드와 docs/data JSON 을 씁니다.
// 환경변수 JEJU_BUS_DATA_URL 을 주면(예: https://<계정>.github.io/jeju-bus-mcp/data/) 원격 JSON을 쓰고,
// 없으면 저장소에 들어 있는 docs/data 를 읽습니다.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createBus, urlLoader } from '../docs/lib/jeju-bus.mjs';
import { SERVER_INFO, INSTRUCTIONS, toolListForMcp, callTool } from '../docs/lib/mcp-tools.mjs';
import { selectGeocoder } from '../docs/lib/geocode.mjs';
import { createTagoClient } from '../docs/lib/tago.mjs';

const dataDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/data');
const loader = process.env.JEJU_BUS_DATA_URL
  ? urlLoader(process.env.JEJU_BUS_DATA_URL)
  : async (name) => JSON.parse(fs.readFileSync(path.join(dataDir, name + '.json'), 'utf8'));
const bus = createBus({ loader });
bus.warm().catch(() => {});
// 주소→좌표 변환: 환경변수 KAKAO_REST_KEY (없으면 VWORLD_KEY) 가 있을 때만 사용(없으면 해당 도구가 안내 메시지를 돌려줍니다)
bus.geocoder = selectGeocoder(process.env);
// 실시간 도착정보(TAGO): 환경변수 TAGO_SERVICE_KEY 가 있을 때만 사용
bus.tago = createTagoClient(process.env);

const server = new Server(SERVER_INFO, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: toolListForMcp() }));
server.setRequestHandler(CallToolRequestSchema, async (req) => callTool(bus, req.params.name, req.params.arguments));
await server.connect(new StdioServerTransport());
console.error('[jeju-bus-mcp] stdio 서버 시작');
