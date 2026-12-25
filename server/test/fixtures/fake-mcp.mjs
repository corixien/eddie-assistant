// Ein winziger MCP-Server für den Wächter-Test.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

const server = new McpServer({ name: 'fake', version: '1.0.0' });
server.registerTool('fristen', { description: 'Fristen', inputSchema: { tage: z.number() } }, async ({ tage }) => ({
  content: [{ type: 'text', text: `Physik: Protokoll\nbis in ${tage} Tagen\n\nLatein: Vokabeln\nmorgen\n\nGruß von ${process.env.FAKE_NAME}` }],
}));
server.registerTool('kaputt', { description: 'Fehler' }, async () => ({ content: [{ type: 'text', text: 'Anmeldung abgelaufen' }], isError: true }));
await server.connect(new StdioServerTransport());
