import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Text-only redaction for the difficulty-classifier prompt (the router sends the latest user
// message to a third-party classifier). Kept in sync with redactText() in
// ~/.config/pi/extensions/parts/secret-redactor.ts — that file also blocks tool inputs and
// scrubs outbound provider payloads; pi-auto only needs this outbound string scrub.
export const REDACT_FILE = join(homedir(), ".agents", "redact.env");
export const MARKER = "[…]";

const PEM_TAG = "PRIVATE KEY";
const PEM_KEY = new RegExp(
  `-----BEGIN [A-Z0-9 ]*${PEM_TAG}-----` + String.raw`[\s\S]*?-----END [A-Z0-9 ]*${PEM_TAG}-----`,
  "g",
);

const CREDENTIAL_PATTERNS: RegExp[] = [
  PEM_KEY,
  /\beyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{8,}\b/g,
  /\b(?:AKIA|ASIA|AGPA|LTAI|LTBI)[A-Za-z0-9]{12,}\b/g,
];
const GENERIC_PATTERNS = [...CREDENTIAL_PATTERNS, /[A-Za-z0-9+/]{60,}={0,2}/g];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// ~/.agents/redact.env: KEY=VALUE lines; PW_* are secrets, U_* are usernames. Values shorter
// than 8 chars or all digits are skipped (they would mangle ordinary text).
export function parseRedactList(text: string): RegExp[] {
  const patterns: RegExp[] = [];
  for (const line of text.split("\n")) {
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim();
    if (val.length < 8 || /^\d+$/.test(val)) continue;
    if (key.startsWith("U_") && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(val)) continue;
    patterns.push(new RegExp(escapeRegExp(val), "g"));
  }
  return patterns;
}

function loadRedactPatterns(file: string = REDACT_FILE): RegExp[] {
  try {
    if (statSync(file).isFile()) return parseRedactList(readFileSync(file, "utf8"));
  } catch {
    // missing/unreadable registry: keep the generic patterns only
  }
  return [];
}

export function redactText(s: string, extra: RegExp[] = loadRedactPatterns()): string {
  for (const re of GENERIC_PATTERNS) s = s.replace(re, MARKER);
  for (const re of extra) s = s.replace(re, MARKER);
  return s;
}
