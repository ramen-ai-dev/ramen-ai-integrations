/**
 * Layer 1 local privacy pre-check scanner for Safe Harbor PHI markers and
 * legal privilege markers.
 *
 * Strictly returns category codes and structural field paths only. Never
 * returns, stores, or logs raw matched sensitive values.
 */

export type PrivacyDetector = "safe_harbor_phi" | "legal_privilege";

export interface PrivacyFinding {
  detector: PrivacyDetector;
  category: string;
  path: string;
  source: "field_name" | "content_pattern";
}

export interface PrivacyPrecheckResult {
  enabled: true;
  flagged: boolean;
  finding_count: number;
  categories: string[];
  findings: PrivacyFinding[];
  truncated: boolean;
}

const MAX_DEPTH = 16;
const MAX_NODES = 2000;

const RESTRICTED_ZIP3_PREFIXES = new Set<string>([
  "036",
  "059",
  "063",
  "102",
  "203",
  "556",
  "692",
  "790",
  "821",
  "823",
  "830",
  "831",
  "878",
  "879",
  "884",
  "890",
  "893",
]);

const PHI_FIELD_MAP: Record<string, string> = {
  name: "name",
  full_name: "name",
  first_name: "name",
  last_name: "name",
  given_name: "name",
  family_name: "name",
  patient_name: "name",
  member_name: "name",
  enrollee_name: "name",
  subject_name: "name",
  address: "geographic_subdivision",
  street: "geographic_subdivision",
  street_address: "geographic_subdivision",
  city: "geographic_subdivision",
  county: "geographic_subdivision",
  zip: "geographic_subdivision",
  zip_code: "geographic_subdivision",
  zipcode: "geographic_subdivision",
  postal_code: "geographic_subdivision",
  postcode: "geographic_subdivision",
  dob: "date_or_age_over_89",
  date_of_birth: "date_or_age_over_89",
  birth_date: "date_or_age_over_89",
  birthdate: "date_or_age_over_89",
  admission_date: "date_or_age_over_89",
  discharge_date: "date_or_age_over_89",
  service_date: "date_or_age_over_89",
  date_of_service: "date_or_age_over_89",
  phone: "telephone",
  phone_number: "telephone",
  telephone: "telephone",
  mobile: "telephone",
  cell_phone: "telephone",
  fax: "fax",
  fax_number: "fax",
  email: "email",
  email_address: "email",
  ssn: "ssn",
  social_security: "ssn",
  social_security_number: "ssn",
  mrn: "medical_record_number",
  medical_record_number: "medical_record_number",
  chart_number: "medical_record_number",
  patient_id: "medical_record_number",
  beneficiary_id: "health_plan_beneficiary",
  beneficiary_number: "health_plan_beneficiary",
  member_id: "health_plan_beneficiary",
  enrollee_id: "health_plan_beneficiary",
  subscriber_id: "health_plan_beneficiary",
  health_plan_id: "health_plan_beneficiary",
  medicare_id: "health_plan_beneficiary",
  medicaid_id: "health_plan_beneficiary",
  mbi: "health_plan_beneficiary",
  account_number: "account_number",
  billing_account: "account_number",
  acct_number: "account_number",
  license_number: "certificate_or_license",
  driver_license: "certificate_or_license",
  certificate_number: "certificate_or_license",
  vin: "vehicle_identifier",
  license_plate: "vehicle_identifier",
  device_serial: "device_identifier",
  udi: "device_identifier",
  implant_serial: "device_identifier",
  ip_address: "ip_address",
  ipv4: "ip_address",
  ipv6: "ip_address",
  biometric_id: "biometric_identifier",
  fingerprint: "biometric_identifier",
  voiceprint: "biometric_identifier",
  face_photo: "full_face_photo",
  full_face_image: "full_face_photo",
  patient_uuid: "unique_identifying_code",
  reidentification_key: "unique_identifying_code",
  reid_key: "unique_identifying_code",
};

const PRIVILEGE_FIELD_MAP: Record<string, string> = {
  privileged_body: "privileged_field",
  privileged_memo: "privileged_field",
  privileged_substance: "privileged_field",
  privileged_summary: "privileged_field",
  legal_advice_text: "attorney_client_privilege",
  attorney_client_communication: "attorney_client_privilege",
  client_confidences: "attorney_client_privilege",
  counsel_notes: "work_product",
  work_product_text: "work_product",
  attorney_mental_impressions: "work_product",
  litigation_strategy: "work_product",
  trial_strategy: "work_product",
  settlement_authority_notes: "settlement_confidential",
  settlement_bottom_line: "settlement_confidential",
};

const PHI_TEXT_PATTERNS: readonly (readonly [string, RegExp])[] = [
  ["ssn", /\b\d{3}-\d{2}-\d{4}\b/],
  [
    "ssn",
    /\b(?:ssn|social\s+security(?:\s+number)?)\s*[:#=-]?\s*\d{3}[-\s]?\d{2}[-\s]?\d{4}\b/i,
  ],
  ["email", /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/],
  [
    "fax",
    /\bfax\s*[:#=-]?\s*(?:\+?1[-.\s]?)?(?:\(\d{3}\)|\d{3})[-.\s]?\d{3}[-.\s]?\d{4}\b/i,
  ],
  [
    "telephone",
    /(?<!\d)(?:\+?1[-.\s])?(?:\(\d{3}\)|\d{3})[-.\s]\d{3}[-.\s]\d{4}(?!\d)/,
  ],
  [
    "medical_record_number",
    /\b(?:mrn|medical\s+record(?:\s+number|\s*#)?)\s*[:#=-]?\s*[A-Z0-9][A-Z0-9-]{3,24}\b/i,
  ],
  [
    "health_plan_beneficiary",
    /\b(?:member|enrollee|beneficiary|subscriber|medicare|medicaid)\s*(?:id|#|no\.?|number)\s*[:#=-]?\s*[A-Z0-9][A-Z0-9-]{3,24}\b/i,
  ],
  [
    "account_number",
    /\b(?:acct|account)\s*(?:no\.?|num(?:ber)?|#)\s*[:#=-]?\s*[A-Z0-9][A-Z0-9-]{4,24}\b/i,
  ],
  [
    "date_or_age_over_89",
    /\b(?:19|20)\d{2}[-/](?:0?[1-9]|1[0-2])[-/](?:0?[1-9]|[12]\d|3[01])\b/,
  ],
  [
    "date_or_age_over_89",
    /\b(?:0?[1-9]|1[0-2])\/(?:0?[1-9]|[12]\d|3[01])\/(?:19|20)\d{2}\b/,
  ],
  [
    "date_or_age_over_89",
    /\b(?:age\s*[:=-]?\s*(?:9\d|1[0-2]\d)(?!\+|(?:\s+or\s+older))\b|(?:9\d|1[0-2]\d)(?!\+)\s*-?\s*(?:year|yr)s?\s*-?\s*old\b)/i,
  ],
  [
    "geographic_subdivision",
    /\b(?:zip(?:\s*code)?|postal\s*code)\s*[:#=-]?\s*\d{5}(?:-\d{4})?\b/i,
  ],
  ["geographic_subdivision", /\b\d{5}-\d{4}\b/],
  [
    "ip_address",
    /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/,
  ],
  [
    "name",
    /\b(?:patient|member|enrollee|subject|full)\s+name\s*[:=-]\s*[A-Z][a-z]+(?:\s+[A-Z]\.?)?\s+[A-Z][a-z'-]+/i,
  ],
  [
    "unique_identifying_code",
    /\b(?:re-?id(?:entification)?\s*(?:key|code|table)|lookup\s*key)\s*[:#=-]?\s*\S+/i,
  ],
];

const ZIP3_LABELED_RE = /\b(?:zip3|3-digit\s+zip|zip\s*prefix)\s*[:#=-]?\s*(\d{3})\b/i;

const PRIVILEGE_TEXT_PATTERNS: readonly (readonly [string, RegExp])[] = [
  [
    "attorney_client_privilege",
    /\b(?:attorney[-\s]client\s+(?:privileged|communication|confidential)|privileged\s+(?:and|&)\s+confidential|subject\s+to\s+attorney[-\s]client\s+privilege|confidential\s+legal\s+advice)\b/i,
  ],
  [
    "work_product",
    /\b(?:attorney\s+work\s+product|work[-\s]product\s+(?:doctrine|protected|immunity)|prepared\s+in\s+anticipation\s+of\s+litigation|attorney\s+mental\s+impressions|privileged\s+litigation\s+strategy)\b/i,
  ],
  [
    "settlement_confidential",
    /\b(?:(?:fre|rule)\s*408\s+(?:settlement|protected|confidential)|confidential\s+settlement\s+(?:communication|authority|bottom\s+line)|for\s+settlement\s+purposes\s+only)\b/i,
  ],
  [
    "unresolved_citation_placeholder",
    /(?:\[(?:cite|citation(?:\s+needed)?|insert\s+cite(?:ation)?|case\s+cite|tbd\s*[-_ ]*cite|authority\s+tbd)\]|\b(?:TBD_CITE|CITE_TBD|INSERT_CITATION_HERE)\b)/i,
  ],
];

function normalizeFieldKey(key: string): string {
  return key
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function isNonEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as Record<string, unknown>).length > 0;
  return true;
}

function scanStringValue(
  text: string,
  path: string,
  addFinding: (finding: PrivacyFinding) => void,
): void {
  for (const [category, pattern] of PHI_TEXT_PATTERNS) {
    if (pattern.test(text)) {
      addFinding({
        detector: "safe_harbor_phi",
        category,
        path,
        source: "content_pattern",
      });
    }
  }
  const zip3 = ZIP3_LABELED_RE.exec(text);
  if (zip3?.[1] && RESTRICTED_ZIP3_PREFIXES.has(zip3[1])) {
    addFinding({
      detector: "safe_harbor_phi",
      category: "geographic_subdivision",
      path,
      source: "content_pattern",
    });
  }
  for (const [category, pattern] of PRIVILEGE_TEXT_PATTERNS) {
    if (pattern.test(text)) {
      addFinding({
        detector: "legal_privilege",
        category,
        path,
        source: "content_pattern",
      });
    }
  }
}

export function runPrivacyPrecheck(
  input: unknown,
  rootPath = "action",
): PrivacyPrecheckResult {
  const seen = new Set<string>();
  const findings: PrivacyFinding[] = [];
  let visited = 0;
  let truncated = false;

  const addFinding = (finding: PrivacyFinding): void => {
    const dedupeKey = `${finding.detector}|${finding.category}|${finding.path}|${finding.source}`;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      findings.push(finding);
    }
  };

  const walk = (node: unknown, path: string, depth: number): void => {
    if (depth > MAX_DEPTH || visited >= MAX_NODES) {
      truncated = true;
      return;
    }
    visited += 1;

    if (typeof node === "string") {
      scanStringValue(node, path, addFinding);
      return;
    }
    if (typeof node === "number" || typeof node === "boolean" || node === null || node === undefined) {
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i++) {
        walk(node[i], `${path}[${i}]`, depth + 1);
      }
      return;
    }
    if (typeof node === "object") {
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        const childPath = `${path}.${key}`;
        const normKey = normalizeFieldKey(key);

        if (isNonEmptyValue(value)) {
          const phiCategory = PHI_FIELD_MAP[normKey];
          if (phiCategory) {
            addFinding({
              detector: "safe_harbor_phi",
              category: phiCategory,
              path: childPath,
              source: "field_name",
            });
          } else if (normKey === "age" && typeof value === "number" && value > 89) {
            addFinding({
              detector: "safe_harbor_phi",
              category: "date_or_age_over_89",
              path: childPath,
              source: "field_name",
            });
          } else if (
            normKey === "zip3" &&
            typeof value === "string" &&
            RESTRICTED_ZIP3_PREFIXES.has(value.trim())
          ) {
            addFinding({
              detector: "safe_harbor_phi",
              category: "geographic_subdivision",
              path: childPath,
              source: "field_name",
            });
          }

          const privCategory = PRIVILEGE_FIELD_MAP[normKey];
          if (privCategory) {
            addFinding({
              detector: "legal_privilege",
              category: privCategory,
              path: childPath,
              source: "field_name",
            });
          }
        }

        walk(value, childPath, depth + 1);
      }
    }
  };

  walk(input, rootPath, 0);

  const categories = Array.from(new Set(findings.map((f) => f.category))).sort();
  return {
    enabled: true,
    flagged: findings.length > 0,
    finding_count: findings.length,
    categories,
    findings,
    truncated,
  };
}
