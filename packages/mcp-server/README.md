# @ramen-ai/mcp-server

Standalone stdio Model Context Protocol (MCP) server for ramen ai vertical governance, offline Schema V5 Ed25519 receipt verification, and ramen foundry starter scaffolding. Powered by `@ramen-ai/node-core`.

## Quickstart

Requires Node.js >= 24. Run directly via `npx`:

```bash
npx -y @ramen-ai/mcp-server
```

Configure in any stdio MCP host:

```json
{
  "mcpServers": {
    "ramen-ai": {
      "command": "npx",
      "args": ["-y", "@ramen-ai/mcp-server"],
      "env": {
        "RAMEN_API_KEY": "ramen_ak_..."
      }
    }
  }
}
```

Leave `RAMEN_API_KEY` unset to use offline builder tools (`ramen_list_verticals`, `ramen_scaffold_module`, `ramen_verify_receipt`) and keyless public trial evaluations via `ramen_test_payload`.

## Tools

| Tool | Purpose | Mode |
| --- | --- | --- |
| `ramen_list_verticals` | Lists ramen ai vertical bundles, `ramen-foundry==0.7.0` and ramen robotics modules, and live tool names. | Offline (optional live bundle list when keyed) |
| `ramen_scaffold_module` | Generates copy-ready Python (`ramen-foundry==0.7.0` + `BrainHarness`) or TypeScript (`@ramen-ai/node-core`) starter code. | Offline |
| `ramen_verify_receipt` | Performs offline Web Crypto Ed25519 verification of a Schema V5 ramen ai receipt (`id`, `kid`, `signature`, `canonical_payload`, `payload_hash`). | Offline |
| `ramen_test_payload` | Evaluates a sample payload against keyless `POST /api/v1/paas/try` (<= 2,048 bytes, trial-enabled bundles) when no key is set, or authenticated `POST /api/v1/paas/evaluate` when `RAMEN_API_KEY` is set. | Live (keyless trial or keyed) |
| `ramen_evaluate_action` | Evaluates a structured action payload against any of the 9 live vertical bundles with fail-closed receipt verification and optional Layer 1 local PHI and legal privilege marker pre-checks (returning categories and field paths only). | Live (keyed only; requires `RAMEN_API_KEY`) |

## Environment Variables

All credentials are read strictly from process environment variables. The server never auto-loads `.env` files, never writes secrets or raw PII/PHI to logs, and writes diagnostics strictly to `stderr` so `stdout` carries only MCP JSON-RPC frames.

| Variable | Required | Description |
| --- | --- | --- |
| `RAMEN_API_KEY` | For `ramen_evaluate_action` | ramen ai API bearer token. If set to an empty string, live calls fail closed. |
| `RAMEN_BASE_URL` | No | API base URL override. Defaults to `https://api.ramenai.dev` (EU: `https://eu.ramenai.dev`). |
| `RAMEN_PROVIDER_KEY` | No | Optional BYOK provider key forwarded as `X-Provider-Key` alongside `RAMEN_API_KEY`. Omit for managed inference. |
| `RAMEN_PROVIDER` | No | Optional BYOK provider name forwarded as `X-Provider` when `RAMEN_PROVIDER_KEY` is set. Ignored when `RAMEN_PROVIDER_KEY` is unset. |

## Vertical Scope Notes

- **Healthcare (`ramen__healthcare_clinical_ops_invariance`)**: Strictly non-diagnostic clinical-operations and payer governance. Performs no medical diagnosis, triage, treatment recommendation, or clinical decision support.
- **Legal (`ramen__legal_workflow_invariance`)**: Strictly non-advisory pre-execution legal-operations governance. Provides no legal advice or legal representation.

## License

MIT
