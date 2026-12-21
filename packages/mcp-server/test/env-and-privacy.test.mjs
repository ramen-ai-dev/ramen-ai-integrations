import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_BASE_URL,
  loadEnvConfig,
  runPrivacyPrecheck,
} from "../dist/index.js";

describe("loadEnvConfig", () => {
  it("defaults to keyless mode with canonical base URL when unset", () => {
    const cfg = loadEnvConfig({});
    assert.equal(cfg.mode, "keyless");
    assert.equal(cfg.baseUrl, DEFAULT_BASE_URL);
    assert.equal(cfg.apiKey, undefined);
    assert.equal(cfg.providerKey, undefined);
    assert.equal(cfg.providerName, undefined);
  });

  it("fails closed as invalid_key when RAMEN_API_KEY is set to empty or whitespace", () => {
    const empty = loadEnvConfig({ RAMEN_API_KEY: "" });
    assert.equal(empty.mode, "invalid_key");
    assert.match(empty.apiKeyError ?? "", /RAMEN_API_KEY is set but empty/);

    const spaces = loadEnvConfig({ RAMEN_API_KEY: "   " });
    assert.equal(spaces.mode, "invalid_key");
  });

  it("omits both providerKey and providerName in managed mode even if RAMEN_PROVIDER is set", () => {
    const cfg = loadEnvConfig({
      RAMEN_API_KEY: "ramen_ak_managed_sample",
      RAMEN_PROVIDER: "provider_alpha",
    });
    assert.equal(cfg.mode, "keyed");
    assert.equal(cfg.apiKey, "ramen_ak_managed_sample");
    assert.equal(cfg.providerKey, undefined);
    assert.equal(cfg.providerName, undefined);
  });

  it("forwards RAMEN_PROVIDER_KEY and optional RAMEN_PROVIDER together for BYOK", () => {
    const cfg = loadEnvConfig({
      RAMEN_API_KEY: "ramen_ak_byok_sample",
      RAMEN_BASE_URL: "https://eu.ramenai.dev/",
      RAMEN_PROVIDER_KEY: "prov_key_sample_01",
      RAMEN_PROVIDER: "provider_beta",
    });
    assert.equal(cfg.mode, "keyed");
    assert.equal(cfg.baseUrl, "https://eu.ramenai.dev");
    assert.equal(cfg.providerKey, "prov_key_sample_01");
    assert.equal(cfg.providerName, "provider_beta");
  });

  it("rejects non-https remote RAMEN_BASE_URL values", () => {
    const cfg = loadEnvConfig({
      RAMEN_BASE_URL: "http://api.ramenai.dev",
    });
    assert.match(cfg.baseUrlError ?? "", /must use https/);

    const local = loadEnvConfig({
      RAMEN_BASE_URL: "http://127.0.0.1:8787/",
    });
    assert.equal(local.baseUrlError, undefined);
    assert.equal(local.baseUrl, "http://127.0.0.1:8787");
  });
});

describe("runPrivacyPrecheck (Layer 1, zero raw snippet echo)", () => {
  it("flags Safe Harbor PHI field names and patterns without echoing raw values", () => {
    const sensitiveSsn = "000-11-2222";
    const sensitiveEmail = "member.sample@example.invalid";
    const sensitiveMrn = "MRN-99887766";
    const sensitiveName = "Sample Subject";

    const result = runPrivacyPrecheck({
      tool: "execute_clinical_data_exchange",
      arguments: {
        patient_name: sensitiveName,
        notes: `Contact ${sensitiveEmail}, SSN ${sensitiveSsn}, ${sensitiveMrn}, zip3: 036`,
        age: 94,
      },
    });

    assert.equal(result.enabled, true);
    assert.equal(result.flagged, true);
    assert.ok(result.finding_count >= 5);
    assert.ok(result.categories.includes("name"));
    assert.ok(result.categories.includes("ssn"));
    assert.ok(result.categories.includes("email"));
    assert.ok(result.categories.includes("medical_record_number"));
    assert.ok(result.categories.includes("geographic_subdivision"));
    assert.ok(result.categories.includes("date_or_age_over_89"));

    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes(sensitiveSsn), false);
    assert.equal(serialized.includes(sensitiveEmail), false);
    assert.equal(serialized.includes(sensitiveMrn), false);
    assert.equal(serialized.includes(sensitiveName), false);
    assert.equal(serialized.includes("036"), false);

    for (const finding of result.findings) {
      assert.deepEqual(Object.keys(finding).sort(), [
        "category",
        "detector",
        "path",
        "source",
      ]);
    }
  });

  it("flags legal privilege markers without echoing raw privileged text", () => {
    const secretText =
      "ATTORNEY-CLIENT PRIVILEGED AND CONFIDENTIAL: Rule 408 settlement authority notes [CITATION NEEDED]";
    const result = runPrivacyPrecheck({
      tool: "disclose_or_access_legal_matter_data",
      arguments: {
        counsel_notes: secretText,
      },
    });

    assert.equal(result.flagged, true);
    assert.ok(result.categories.includes("work_product"));
    assert.ok(result.categories.includes("attorney_client_privilege"));
    assert.ok(result.categories.includes("settlement_confidential"));
    assert.ok(result.categories.includes("unresolved_citation_placeholder"));

    const serialized = JSON.stringify(result);
    assert.equal(serialized.includes("Rule 408"), false);
    assert.equal(serialized.includes("CITATION NEEDED"), false);
    assert.equal(serialized.includes("settlement authority"), false);
  });

  it("returns flagged false for clean operational payloads", () => {
    const result = runPrivacyPrecheck({
      tool: "authorize_corporate_spend",
      arguments: {
        request_id: "po-001",
        cost_center: "ops_eng",
        amount_usd: "1200.00",
        erp_clearance_verified: true,
      },
    });
    assert.equal(result.flagged, false);
    assert.equal(result.finding_count, 0);
    assert.deepEqual(result.findings, []);
  });
});
