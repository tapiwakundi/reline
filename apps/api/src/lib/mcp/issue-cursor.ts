import { createHash } from "node:crypto";
import type { FieldResult } from "@/lib/mcp/issue-fields";

/**
 * Keyset position for issue lists ordered by updated time, then number, both
 * newest first. The next page starts strictly after this issue, so tickets are
 * never skipped or repeated across pages, whatever is added in between.
 */
export type IssueCursor = {
  /** Postgres text form of updated_at, kept at full microsecond precision. */
  updatedAt: string;
  number: number;
  /** Issues already shown, only used to number the next page. */
  shown: number;
  /** Fingerprint of the filters, so a cursor is not reused with other filters. */
  filters: string;
};

const CURSOR_VERSION = 1;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?$/;

export const STALE_CURSOR_MESSAGE =
  "That cursor came from a different set of filters. Repeat the call with the same filters, or leave cursor out to start from the first page.";
const BAD_CURSOR_MESSAGE =
  "That cursor is not valid. Pass the cursor from the previous page unchanged, or leave it out to start from the first page.";

export function encodeIssueCursor(cursor: IssueCursor): string {
  const payload = [CURSOR_VERSION, cursor.updatedAt, cursor.number, cursor.shown, cursor.filters];
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeIssueCursor(value: string, filters: string): FieldResult<IssueCursor> {
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    return { ok: false, error: BAD_CURSOR_MESSAGE };
  }
  if (!Array.isArray(payload) || payload.length !== 5 || payload[0] !== CURSOR_VERSION) {
    return { ok: false, error: BAD_CURSOR_MESSAGE };
  }
  const [, updatedAt, number, shown, fingerprint] = payload as unknown[];
  if (
    typeof updatedAt !== "string" ||
    !TIMESTAMP.test(updatedAt) ||
    !isWhole(number, 1) ||
    !isWhole(shown, 0) ||
    typeof fingerprint !== "string"
  ) {
    return { ok: false, error: BAD_CURSOR_MESSAGE };
  }
  if (fingerprint !== filters) return { ok: false, error: STALE_CURSOR_MESSAGE };
  return { ok: true, value: { updatedAt, number, shown, filters: fingerprint } };
}

/** Stable fingerprint of resolved filters. Key order and id order do not matter. */
export function issueFilterFingerprint(filters: Record<string, unknown>): string {
  return createHash("sha256").update(stableJson(filters)).digest("base64url").slice(0, 16);
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).sort().join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function isWhole(value: unknown, min: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min;
}
