import { fileURLToPath } from 'node:url'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createPilotMcp } from '../src/mcp.ts'
const { server, db } = createPilotMcp({
  folder: process.env.PILOT_SCENARIOS_DIR ?? fileURLToPath(new URL('../data/', import.meta.url)),
  apiPort: Number(process.env.PILOT_API_PORT ?? 3000),
  editTargets: process.env.PILOT_ENABLE_TARGET_EDITS === 'true',
  paperOrders: process.env.PILOT_ENABLE_PAPER_ORDERS === 'true',
})
server.server.onclose = () => db.close()
await server.connect(new StdioServerTransport())
