// mcp-client.mjs — 브라우저(file:// 포함)에서 쓰는 최소 MCP Streamable HTTP 클라이언트. 의존성 없음.
export class McpHttpClient {
  /** @param {string} url  예: https://jeju-bus-mcp.<계정>.workers.dev/mcp */
  constructor(url, { fetchImpl, clientInfo = { name: 'jeju-bus-demo', version: '0.1.0' } } = {}) {
    this.url = url; this.fetch = fetchImpl || ((...a) => globalThis.fetch(...a));
    this.clientInfo = clientInfo; this.sessionId = null; this.protocolVersion = null; this._id = 0; this._init = null;
  }
  async _post(body) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (this.sessionId) headers['Mcp-Session-Id'] = this.sessionId;
    if (this.protocolVersion) headers['MCP-Protocol-Version'] = this.protocolVersion;
    const res = await this.fetch(this.url, { method: 'POST', headers, body: JSON.stringify(body) });
    const sid = res.headers.get('Mcp-Session-Id'); if (sid) this.sessionId = sid;
    if (res.status === 202) return null;
    if (!res.ok) throw new Error(`MCP 서버 응답 오류 ${res.status}`);
    const ct = res.headers.get('Content-Type') || '';
    const text = await res.text();
    let msg;
    if (ct.includes('text/event-stream')) {
      const datas = text.split(/\r?\n\r?\n/).map((ev) => ev.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n')).filter(Boolean);
      const parsed = datas.map((d) => JSON.parse(d));
      msg = parsed.find((m) => m.id === body.id) || parsed.at(-1);
    } else msg = JSON.parse(text);
    if (msg?.error) throw new Error(msg.error.message || 'MCP 오류');
    return msg;
  }
  async _rpc(method, params) { return (await this._post({ jsonrpc: '2.0', id: ++this._id, method, params }))?.result; }
  async initialize() {
    if (!this._init) this._init = (async () => {
      const r = await this._rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: this.clientInfo });
      this.protocolVersion = r.protocolVersion;
      await this._post({ jsonrpc: '2.0', method: 'notifications/initialized' });
      return r;
    })();
    return this._init;
  }
  async listTools() { await this.initialize(); return (await this._rpc('tools/list', {})).tools; }
  async callTool(name, args = {}) { await this.initialize(); return this._rpc('tools/call', { name, arguments: args }); }
  /** 도구 결과의 텍스트만 */
  async callToolText(name, args) { const r = await this.callTool(name, args); return r.content.map((c) => c.text).join('\n'); }
}
