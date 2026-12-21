#!/usr/bin/env node
import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { writeStderr } from "./env.js";
import { createRamenMcpServer } from "./server.js";

export {
  ALL_BUNDLE_IDS,
  ALL_VERTICAL_IDS,
  BUNDLE_CATALOG,
  TRIAL_SUPPORTED_BUNDLE_IDS,
  VERTICAL_CATALOG,
  getBundleEntry,
  getVerticalEntry,
  listVerticalEntries,
} from "./catalog.js";
export type {
  AccessTier,
  BundleCatalogEntry,
  VerticalCatalogEntry,
  VerticalId,
} from "./catalog.js";
export {
  DEFAULT_BASE_URL,
  buildRuntimeClients,
  loadEnvConfig,
} from "./env.js";
export type {
  AuthMode,
  ClientOverrides,
  EnvConfig,
  RuntimeClients,
} from "./env.js";
export { runPrivacyPrecheck } from "./privacy.js";
export type {
  PrivacyDetector,
  PrivacyFinding,
  PrivacyPrecheckResult,
} from "./privacy.js";
export { generateScaffold } from "./scaffold.js";
export type { ScaffoldLanguage, ScaffoldOutput } from "./scaffold.js";
export {
  SERVER_NAME,
  SERVER_VERSION,
  createRamenMcpServer,
} from "./server.js";
export type { CreateServerOptions, ServerBundle } from "./server.js";

function isMainModule(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(entry) === fileURLToPath(import.meta.url);
  }
}

async function runStdioServer(): Promise<void> {
  const { server } = createRamenMcpServer();
  const transport = new StdioServerTransport();

  const shutdown = async (): Promise<void> => {
    try {
      await server.close();
    } catch {
      // Ignore close errors during signal shutdown.
    }
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown();
  });
  process.on("SIGTERM", () => {
    void shutdown();
  });

  await server.connect(transport);
}

if (isMainModule()) {
  runStdioServer().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : "Fatal server startup error.";
    writeStderr(message);
    process.exit(1);
  });
}
