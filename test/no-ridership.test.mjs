// 승차 인원 자료가 저장소 어디에도 들어 있지 않은지 확인
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { root, makeBus } from './helpers.mjs';
import { TOOLS } from '../docs/lib/mcp-tools.mjs';

const RIDER = /ridership|weekdayByMonth|"wd"\s*:|"we"\s*:/i;

test('데이터 파일·오프라인 번들에 승차 인원이 없다', () => {
  const files = execFileSync('git', ['ls-files', '--', 'docs/data'], { cwd: root, encoding: 'utf8' }).trim().split('\n');
  assert.ok(files.length > 0);
  for (const f of files) assert.ok(!RIDER.test(f) && !RIDER.test(fs.readFileSync(path.join(root, f), 'utf8')), f);
  assert.ok(!fs.existsSync(path.join(root, 'docs/data/ridership.json')));
  const meta = JSON.parse(fs.readFileSync(path.join(root, 'docs/data/meta.json'), 'utf8'));
  assert.ok(!('hasRidership' in meta) && !('ridershipMonths' in meta));
});
test('도구 목록에 승차 인원 도구가 없고 지오코딩 포함 13개 + TAGO 4개 = 17개다', async () => {
  assert.equal(TOOLS.length, 17);
  assert.ok(!TOOLS.some((t) => /ridership/i.test(t.name)));
  const bus = makeBus();
  const { callTool } = await import('../docs/lib/mcp-tools.mjs');
  const r = await callTool(bus, 'get_ridership', { route: '202' });
  assert.equal(r.isError, true);
});
