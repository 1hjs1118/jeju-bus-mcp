import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { root } from './helpers.mjs';
test('docs/lib/jeju-bus.js 가 최신 .mjs 와 일치', () => {
  const f = path.join(root, 'docs/lib/jeju-bus.js');
  const before = fs.readFileSync(f, 'utf8');
  execFileSync(process.execPath, [path.join(root, 'scripts/build-global.mjs')], { stdio: 'ignore' });
  assert.equal(fs.readFileSync(f, 'utf8'), before, 'npm run build:global 을 실행하세요');
});
