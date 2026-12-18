#!/usr/bin/env node
// docs/lib/*.mjs → docs/lib/jeju-bus.js (file:// 에서 <script src> 로 쓸 수 있는 클래식 스크립트, 전역 JejuBus)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/lib');
const files = ['kakao-geocode.mjs', 'geocode.mjs', 'raptor.mjs', 'jeju-bus.mjs', 'ask.mjs', 'tago.mjs', 'mcp-tools.mjs', 'mcp-client.mjs'];
const names = [];
let body = '';
for (const f of files) {
  let src = fs.readFileSync(path.join(dir, f), 'utf8');
  src = src.replace(/^import\s[^;]*?from\s+['"][^'"]+['"];?\s*$/gm, '');
  src = src.replace(/^export\s+(async\s+function|function|const|class)\s+([A-Za-z0-9_$]+)/gm, (_, kw, n) => { names.push(n); return `${kw} ${n}`; });
  body += `\n// ───── ${f} ─────\n` + src;
}
// import.meta 는 클래식 스크립트에서 쓸 수 없으므로 대체
body = body.replace(/import\.meta\.url/g, '__SCRIPT_URL');
const out = `/* 자동 생성: scripts/build-global.mjs — 직접 수정하지 마세요. (원본: docs/lib/*.mjs) */\n(function (global) {\n'use strict';\nconst __SCRIPT_URL = (typeof document !== 'undefined' && document.currentScript && document.currentScript.src) || (typeof location !== 'undefined' ? location.href : 'file:///');${body}\nglobal.JejuBus = { ${names.join(', ')} };\n})(typeof globalThis !== 'undefined' ? globalThis : window);\n`;
fs.writeFileSync(path.join(dir, 'jeju-bus.js'), out);
console.log('생성: docs/lib/jeju-bus.js', (out.length / 1024).toFixed(0) + 'KB', '내보내기:', names.join(', '));
