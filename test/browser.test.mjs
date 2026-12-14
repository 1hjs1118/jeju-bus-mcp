// 헤드리스 Chrome 으로 데모 페이지를 file:// 로 열어 확인. Chrome 이 없으면 건너뜁니다.
//   file:// → 오프라인 데이터(항상),  file:// → Worker(WORKER_URL 이 있을 때)
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { root } from './helpers.mjs';

const chrome = ['google-chrome', 'chromium', 'chromium-browser'].find((c) => { try { execFileSync('which', [c], { stdio: 'ignore' }); return true; } catch { return false; } });
const dom = (qs) => execFileSync(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--virtual-time-budget=20000', '--dump-dom', 'file://' + path.join(root, 'docs/index.html') + qs], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 });
const field = (html, id) => (html.match(new RegExp(`id="${id}"[^>]*>([\\s\\S]*?)</`)) || [])[1] || '';
const dec = (s) => s.replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

test('file:// 로 열어도 답한다 (config.js 의 MCP 주소로 연결, 안 되면 오프라인 데이터)', { skip: !chrome && 'Chrome 없음' }, () => {
  const html = dom('?ask=' + encodeURIComponent('제주시청에서 중문 가는 버스'));
  assert.match(field(html, 'meta'), /MCP 서버|오프라인 데이터/);
  assert.match(dec(field(html, 'out')), /최단시간 경로/);
});
test('MCP 주소에 접속할 수 없으면 file:// 에서 오프라인 데이터로 대신 답한다', { skip: !chrome && 'Chrome 없음' }, () => {
  const html = dom('?mcp=' + encodeURIComponent('http://127.0.0.1:9/mcp') + '&ask=' + encodeURIComponent('제주시청에서 중문 가는 버스'));
  assert.match(field(html, 'meta'), /오프라인 데이터/);
  assert.match(dec(field(html, 'out')), /최단시간 경로/);
});
test('file:// 에서 Worker(MCP)로 질문한다', { skip: (!chrome && 'Chrome 없음') || (!process.env.WORKER_URL && 'WORKER_URL 없음') }, () => {
  const html = dom('?mcp=' + encodeURIComponent(process.env.WORKER_URL) + '&ask=' + encodeURIComponent('제주공항 지나는 버스'));
  assert.match(field(html, 'mode'), /MCP 서버 연결됨/);
  assert.match(field(html, 'meta'), /MCP 서버/);
  assert.match(dec(field(html, 'out')), /노선/);
});
test('Worker 주소가 틀리면 오프라인으로 대신 답한다', { skip: !chrome && 'Chrome 없음' }, () => {
  const html = dom('?mcp=' + encodeURIComponent('http://127.0.0.1:9/mcp') + '&ask=' + encodeURIComponent('202번 노선 정류장'));
  assert.match(field(html, 'mode'), /오프라인/);
  assert.match(dec(field(html, 'out')), /202번/);
});
