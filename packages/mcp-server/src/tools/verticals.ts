import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  ALL_VERTICAL_IDS,
  listVerticalEntries,
  type VerticalId,
} from "../catalog.js";
import type { RuntimeClients } from "../env.js";
import { jsonToolResult } from "./response.js";

const VERTICAL_ENUM = [
  ALL_VERTICAL_IDS[0]!,
  ...ALL_VERTICAL_IDS.slice(1),
] as [VerticalId, ...VerticalId[]];

export function registerVerticalsTool(
  server: McpServer,
  clients: RuntimeClients,
): void {
  server.registerTool(
    "ramen_list_verticals",
    {
      title: "List ramen ai Verticals",
      description:
        "Lists live ramen ai vertical bundles, keyless trial eligibility, exact tool names, and matching ramen-foundry==0.7.0 / ramen robotics modules across Robotics, FinTech, Insurance, Healthcare (non-diagnostic), Legal (non-advisory), Compliance Provenance, and Agentic Security.",
      inputSchema: {
        vertical: z
          .enum(VERTICAL_ENUM)
          .optional()
          .describe("Optional vertical identifier to filter results."),
        include_live_bundles: z
          .boolean()
          .optional()
          .describe(
            "When true and RAMEN_API_KEY is configured, also queries GET /api/v1/safety/bundles for live account bundle summaries.",
          ),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      const verticals = listVerticalEntries(args.vertical);
      const bundleCount = verticals.reduce((acc, v) => acc + v.bundles.length, 0);

      const payload: Record<string, unknown> = {
        auth_mode: clients.config.mode,
        vertical_count: verticals.length,
        bundle_count: bundleCount,
        verticals,
      };

      if (args.include_live_bundles) {
        if (clients.keyedClient && !clients.config.baseUrlError) {
          try {
            const liveBundles = await clients.keyedClient.bundles.list();
            payload.live_bundles = liveBundles;
          } catch (err) {
            payload.live_bundles_error =
              err instanceof Error ? err.message : "Failed to list live bundles.";
          }
        } else {
          payload.live_bundles_note =
            "RAMEN_API_KEY is not configured; returning offline vertical catalog only.";
        }
      }

      return jsonToolResult(payload);
    },
  );
}
