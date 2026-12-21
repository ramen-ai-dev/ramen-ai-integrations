import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  buildRuntimeClients,
  loadEnvConfig,
  type ClientOverrides,
  type RuntimeClients,
} from "./env.js";
import { registerEvaluationTools } from "./tools/evaluate.js";
import { registerScaffoldTool } from "./tools/scaffold.js";
import { registerVerifyReceiptTool } from "./tools/verify.js";
import { registerVerticalsTool } from "./tools/verticals.js";

export const SERVER_NAME = "@ramen-ai/mcp-server";
export const SERVER_VERSION = "0.1.0";

export interface CreateServerOptions extends ClientOverrides {
  env?: Record<string, string | undefined>;
}

export interface ServerBundle {
  server: McpServer;
  clients: RuntimeClients;
}

export function createRamenMcpServer(
  options: CreateServerOptions = {},
): ServerBundle {
  const config = loadEnvConfig(options.env ?? process.env);
  const clients = buildRuntimeClients(config, {
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.publicKeys ? { publicKeys: options.publicKeys } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  });

  const server = new McpServer({
    name: SERVER_NAME,
    version: SERVER_VERSION,
  });

  registerVerticalsTool(server, clients);
  registerScaffoldTool(server);
  registerVerifyReceiptTool(server, clients);
  registerEvaluationTools(server, clients);

  return { server, clients };
}
