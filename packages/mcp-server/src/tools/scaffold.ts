import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { ALL_VERTICAL_IDS, type VerticalId } from "../catalog.js";
import { generateScaffold } from "../scaffold.js";
import { jsonToolResult } from "./response.js";

const VERTICAL_ENUM = [
  ALL_VERTICAL_IDS[0]!,
  ...ALL_VERTICAL_IDS.slice(1),
] as [VerticalId, ...VerticalId[]];

export function registerScaffoldTool(server: McpServer): void {
  server.registerTool(
    "ramen_scaffold_module",
    {
      title: "Scaffold ramen foundry or Node Core Starter",
      description:
        "Generates copy-ready Python (ramen-foundry==0.7.0 + BrainHarness) or TypeScript (@ramen-ai/node-core) starter code for any ramen ai vertical and live bundle without deprecated APIs.",
      inputSchema: {
        vertical: z
          .enum(VERTICAL_ENUM)
          .describe("Target vertical to scaffold."),
        language: z
          .enum(["python", "typescript"])
          .describe("Starter code language: python or typescript."),
        bundle_id: z
          .string()
          .min(1)
          .optional()
          .describe(
            "Optional specific bundle slug within the selected vertical (for example ramen__amr_navigation_invariance).",
          ),
        module: z
          .string()
          .min(1)
          .optional()
          .describe("Optional module focus hint (for example harness)."),
      },
      annotations: {
        readOnlyHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (args) => {
      try {
        const result = generateScaffold({
          vertical: args.vertical,
          language: args.language,
          ...(args.bundle_id ? { bundle_id: args.bundle_id } : {}),
          ...(args.module ? { module: args.module } : {}),
        });
        return jsonToolResult(result as unknown as Record<string, unknown>);
      } catch (err) {
        return jsonToolResult(
          {
            error_code: "INVALID_SCAFFOLD_REQUEST",
            message: err instanceof Error ? err.message : String(err),
          },
          true,
        );
      }
    },
  );
}
