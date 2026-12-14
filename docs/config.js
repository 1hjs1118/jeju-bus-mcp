// 데모 페이지 설정. MCP 서버(Cloudflare Worker) 주소입니다.
// 페이지 주소 뒤에 ?mcp=https://.../mcp 를 붙이면 그 주소를 대신 씁니다.
// 비워 두면: Worker 와 같은 주소에서 열었을 때는 그 주소의 /mcp 를, 아니면 오프라인 데이터를 씁니다.
window.JEJU_BUS_CONFIG = {
  mcpUrl: 'https://jeju-bus-mcp.hjs1118.workers.dev/mcp',
};
