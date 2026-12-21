import {
  AUDIT_PUBLIC_KEYS,
  RamenClient,
  RamenTrialClient,
} from "@ramen-ai/node-core";

export const DEFAULT_BASE_URL = "https://api.ramenai.dev";

export type AuthMode = "keyed" | "keyless" | "invalid_key";

export interface EnvConfig {
  mode: AuthMode;
  apiKey?: string;
  apiKeyError?: string;
  baseUrl: string;
  baseUrlError?: string;
  providerKey?: string;
  providerName?: string;
}

export interface RuntimeClients {
  config: EnvConfig;
  keyedClient: RamenClient | null;
  trialClient: RamenTrialClient;
  publicKeys: Record<string, string>;
}

export interface ClientOverrides {
  fetchImpl?: typeof fetch;
  publicKeys?: Record<string, string>;
  timeoutMs?: number;
}

function validateBaseUrl(raw: string | undefined): { baseUrl: string; error?: string } {
  if (raw === undefined || raw.trim() === "") {
    return { baseUrl: DEFAULT_BASE_URL };
  }
  const trimmed = raw.trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return {
      baseUrl: DEFAULT_BASE_URL,
      error: "RAMEN_BASE_URL is not a valid URL.",
    };
  }
  const isLocal =
    parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "[::1]";
  if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && isLocal)) {
    return {
      baseUrl: DEFAULT_BASE_URL,
      error: "RAMEN_BASE_URL must use https (http is allowed only for localhost).",
    };
  }
  return { baseUrl: trimmed };
}

/**
 * Read ramen ai configuration strictly from process environment variables.
 * Never loads .env files and never logs secret values.
 */
export function loadEnvConfig(
  env: Record<string, string | undefined> = process.env,
): EnvConfig {
  const { baseUrl, error: baseUrlError } = validateBaseUrl(env.RAMEN_BASE_URL);

  const rawApiKey = env.RAMEN_API_KEY;
  if (rawApiKey === undefined) {
    return {
      mode: "keyless",
      baseUrl,
      ...(baseUrlError ? { baseUrlError } : {}),
    };
  }

  const trimmedApiKey = rawApiKey.trim();
  if (trimmedApiKey.length === 0) {
    return {
      mode: "invalid_key",
      apiKeyError:
        "RAMEN_API_KEY is set but empty. Provide a valid ramen ai API key, or unset RAMEN_API_KEY to use offline tools and keyless trial testing in ramen_test_payload.",
      baseUrl,
      ...(baseUrlError ? { baseUrlError } : {}),
    };
  }

  const rawProviderKey = env.RAMEN_PROVIDER_KEY?.trim();
  const providerKey = rawProviderKey && rawProviderKey.length > 0 ? rawProviderKey : undefined;
  const rawProvider = env.RAMEN_PROVIDER?.trim();
  // Forward X-Provider only when X-Provider-Key is also configured; omit both in managed mode.
  const providerName =
    providerKey && rawProvider && rawProvider.length > 0 ? rawProvider : undefined;

  return {
    mode: "keyed",
    apiKey: trimmedApiKey,
    baseUrl,
    ...(baseUrlError ? { baseUrlError } : {}),
    ...(providerKey ? { providerKey } : {}),
    ...(providerName ? { providerName } : {}),
  };
}

export function buildRuntimeClients(
  config: EnvConfig,
  overrides: ClientOverrides = {},
): RuntimeClients {
  const publicKeys = overrides.publicKeys ?? AUDIT_PUBLIC_KEYS;
  const trialClient = RamenClient.trial({
    baseUrl: config.baseUrl,
    publicKeys,
    requireVerifiedReceipt: true,
    ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}),
    ...(overrides.timeoutMs !== undefined ? { timeoutMs: overrides.timeoutMs } : {}),
  });

  let keyedClient: RamenClient | null = null;
  if (config.mode === "keyed" && config.apiKey) {
    keyedClient = new RamenClient({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl,
      publicKeys,
      requireVerifiedReceipt: true,
      ...(config.providerKey ? { providerKey: config.providerKey } : {}),
      ...(config.providerKey && config.providerName
        ? { providerName: config.providerName }
        : {}),
      ...(overrides.fetchImpl ? { fetchImpl: overrides.fetchImpl } : {}),
      ...(overrides.timeoutMs !== undefined ? { timeoutMs: overrides.timeoutMs } : {}),
    });
  }

  return { config, keyedClient, trialClient, publicKeys };
}

/** Write diagnostic notices strictly to stderr so stdout carries only MCP JSON-RPC frames. */
export function writeStderr(message: string): void {
  process.stderr.write(`[ramen-mcp-server] ${message}\n`);
}
