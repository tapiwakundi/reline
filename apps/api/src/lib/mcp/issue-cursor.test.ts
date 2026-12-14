import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  STALE_CURSOR_MESSAGE,
  decodeIssueCursor,
  encodeIssueCursor,
  issueFilterFingerprint,
} from "./issue-cursor";

describe("issue cursor", () => {
  const filters = issueFilterFingerprint({ tool: "list_issues", workspace: "w1" });
  const cursor = {
    updatedAt: "2026-12-14 10:00:00.123456",
    number: 42,
    shown: 50,
    filters,
  };

  it("round-trips with microsecond precision", () => {
    const encoded = encodeIssueCursor(cursor);
    assert.match(encoded, /^[A-Za-z0-9_-]+$/);
    assert.deepEqual(decodeIssueCursor(encoded, filters), { ok: true, value: cursor });
  });

  it("rejects a cursor made for other filters", () => {
    const other = issueFilterFingerprint({ tool: "list_issues", workspace: "w2" });
    assert.deepEqual(decodeIssueCursor(encodeIssueCursor(cursor), other), {
      ok: false,
      error: STALE_CURSOR_MESSAGE,
    });
  });

  it("rejects garbage and tampered cursors", () => {
    const bad = (payload: unknown) =>
      Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    for (const value of [
      "not a cursor",
      bad({ updatedAt: cursor.updatedAt }),
      bad([2, cursor.updatedAt, 42, 50, filters]),
      bad([1, "yesterday", 42, 50, filters]),
      bad([1, "2026-12-14 10:00:00'; drop table issues", 42, 50, filters]),
      bad([1, cursor.updatedAt, 0, 50, filters]),
      bad([1, cursor.updatedAt, 1.5, 50, filters]),
      bad([1, cursor.updatedAt, 42, -1, filters]),
    ]) {
      const result = decodeIssueCursor(value, filters);
      assert.equal(result.ok, false, value);
      if (result.ok) continue;
      assert.match(result.error, /not valid/);
    }
  });

  it("fingerprints filters regardless of key and id order", () => {
    assert.equal(
      issueFilterFingerprint({ a: 1, statusIds: ["s2", "s1"], assigneeId: undefined }),
      issueFilterFingerprint({ statusIds: ["s1", "s2"], a: 1 })
    );
    assert.notEqual(
      issueFilterFingerprint({ statusIds: ["s1"] }),
      issueFilterFingerprint({ statusIds: null })
    );
    assert.notEqual(
      issueFilterFingerprint({ assigneeId: null }),
      issueFilterFingerprint({})
    );
  });
});
