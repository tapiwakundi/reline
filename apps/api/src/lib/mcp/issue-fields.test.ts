import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  matchAssignee,
  matchByName,
  matchCycle,
  matchLabels,
  parseIssueWriteArgs,
  describeStatusFilter,
  escapeLike,
  parseListIssuesArgs,
  parsePriority,
  parseSearchIssuesArgs,
  parseSearchTerms,
  resolveEpicSelection,
  resolveStatusFilter,
} from "./issue-fields";

describe("issue write fields", () => {
  it("requires a title to create and a change to update", () => {
    const created = parseIssueWriteArgs({ description: "## Hi\n- one" }, "create");
    assert.equal(created.ok, false);

    const updated = parseIssueWriteArgs({ identifier: "REL-42" }, "update");
    assert.equal(updated.ok, false);

    const write = parseIssueWriteArgs(
      {
        workspace: "acme",
        title: "  Ship login  ",
        description: "* check redirect\n* check cookie",
        priority: "High",
        type: "Bug",
        assignee: "me",
        labels: ["Auth", ""],
        cycle: "none",
      },
      "create"
    );
    assert.equal(write.ok, true);
    if (!write.ok) return;
    assert.equal(write.value.title, "Ship login");
    assert.equal(write.value.description, "- check redirect\n- check cookie");
    assert.equal(write.value.priority, 2);
    assert.equal(write.value.type, "bug");
    assert.deepEqual(write.value.assignee, { kind: "me" });
    assert.deepEqual(write.value.labels, ["Auth"]);
    assert.deepEqual(write.value.cycle, { kind: "clear" });
    assert.equal(write.value.workspace, "acme");
  });

  it("accepts epics and tickets attached to them", () => {
    const created = parseIssueWriteArgs(
      {
        title: "Billing",
        type: "Epic",
        issues: ["REL-3", "https://app.example.com/acme/issue/REL-4"],
      },
      "create"
    );
    assert.equal(created.ok, true);
    if (!created.ok) return;
    assert.equal(created.value.type, "epic");
    assert.deepEqual(created.value.issues, [
      { identifier: "REL-3" },
      { identifier: "REL-4", slug: "acme" },
    ]);

    const linked = parseIssueWriteArgs(
      { identifier: "REL-9", epic: "none" },
      "update"
    );
    assert.equal(linked.ok, true);
    if (!linked.ok) return;
    assert.deepEqual(linked.value.epic, { kind: "clear" });

    assert.equal(
      parseIssueWriteArgs({ title: "Nested", type: "epic", epic: "REL-1" }, "create").ok,
      false
    );
    assert.equal(
      parseIssueWriteArgs({ title: "Story", type: "story", issues: ["REL-3"] }, "create").ok,
      false
    );
    assert.equal(parseIssueWriteArgs({ identifier: "REL-1", issues: [] }, "update").ok, false);
    assert.equal(parseIssueWriteArgs({ identifier: "REL-1", issues: ["nope"] }, "update").ok, false);

    const epics = [
      { id: "e1", identifier: "REL-1", title: "Billing", type: "epic" as const },
      { id: "s1", identifier: "REL-3", title: "Fix tax", type: "story" as const },
    ];
    const workspace = { slug: "acme", prefix: "REL" };
    assert.deepEqual(resolveEpicSelection(epics, { kind: "query", query: "billing" }, workspace), {
      ok: true,
      value: "e1",
    });
    assert.deepEqual(resolveEpicSelection(epics, { kind: "query", query: "REL-3" }, workspace), {
      ok: false,
      error: "REL-3 is a Story, not an epic.",
    });
    assert.deepEqual(resolveEpicSelection(epics, { kind: "clear" }, workspace), {
      ok: true,
      value: null,
    });
    assert.equal(
      resolveEpicSelection(epics, { kind: "query", query: "Missing" }, workspace).ok,
      false
    );
  });

  it("parses priority labels and numbers", () => {
    assert.deepEqual(parsePriority("urgent"), { ok: true, value: 1 });
    assert.deepEqual(parsePriority(4), { ok: true, value: 4 });
    assert.equal(parsePriority("critical").ok, false);
  });

  it("matches workspace names, members, labels, and cycles", () => {
    const statuses = [
      { id: "s1", name: "In Progress" },
      { id: "s2", name: "Todo" },
    ];
    assert.equal(matchByName(statuses, "in progress", "status").ok, true);

    const members = [
      { id: "u1", name: "Ada Lovelace", email: "ada@example.com" },
      { id: "u2", name: "Grace Hopper", email: "grace@example.com" },
    ];
    assert.deepEqual(matchAssignee(members, { kind: "me" }, "u2"), { ok: true, value: "u2" });
    assert.deepEqual(matchAssignee(members, { kind: "query", query: "ADA@example.com" }, "u2"), {
      ok: true,
      value: "u1",
    });
    assert.deepEqual(matchAssignee(members, { kind: "clear" }, "u2"), { ok: true, value: null });

    const labels = matchLabels(
      [
        { id: "l1", name: "Auth" },
        { id: "l2", name: "Bug" },
      ],
      ["bug", "Auth", "bug"]
    );
    assert.deepEqual(labels, { ok: true, value: ["l2", "l1"] });

    const cycles = [
      { id: "c1", name: "Sprint 3", number: 3 },
      { id: "c2", name: "Sprint 4", number: 4 },
    ];
    assert.deepEqual(matchCycle(cycles, { kind: "query", query: "4" }), { ok: true, value: "c2" });
    assert.deepEqual(matchCycle(cycles, { kind: "query", query: "sprint 3" }), {
      ok: true,
      value: "c1",
    });
    assert.equal(matchCycle(cycles, { kind: "query", query: "Sprint 9" }).ok, false);
  });
});

describe("assignee and cycle shortcuts", () => {
  const members = [
    { id: "t", name: "Tapiwa Kundishora", email: "tkundishora@example.com" },
    { id: "s", name: "Sam Lee", email: "sam@example.com" },
    { id: "s2", name: "Sam Ortiz", email: "ortiz@example.com" },
    { id: "l", name: "Lee", email: "lee@example.com" },
  ];
  const query = (value: string) => ({ kind: "query" as const, query: value });

  it("matches a first name, surname, or email name when only one member fits", () => {
    assert.deepEqual(matchAssignee(members, query("tapiwa"), "t"), { ok: true, value: "t" });
    assert.deepEqual(matchAssignee(members, query("Kundishora"), "t"), { ok: true, value: "t" });
    assert.deepEqual(matchAssignee(members, query("tkundishora"), "t"), { ok: true, value: "t" });
    assert.deepEqual(matchAssignee(members, query("ortiz"), "t"), { ok: true, value: "s2" });
  });

  it("lists the candidates when a name is ambiguous and never guesses", () => {
    const result = matchAssignee(members, query("sam"), "t");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /Sam Lee \(sam@example.com\), Sam Ortiz \(ortiz@example.com\)/);
  });

  it("prefers an exact name over a partial one", () => {
    assert.deepEqual(matchAssignee(members, query("Lee"), "t"), { ok: true, value: "l" });
  });

  it("does not match a fragment of a name", () => {
    assert.equal(matchAssignee(members, query("Taps"), "t").ok, false);
    assert.equal(matchAssignee(members, query("Tap"), "t").ok, false);
  });

  it("resolves active to the current cycle", () => {
    const cycles = [{ id: "c1", name: "Sprint 1", number: 1 }];
    assert.deepEqual(matchCycle(cycles, query("active"), "c1"), { ok: true, value: "c1" });
    assert.deepEqual(matchCycle(cycles, query("Current"), "c1"), { ok: true, value: "c1" });
    assert.equal(matchCycle(cycles, query("active"), null).ok, false);
  });

  it("lets a cycle actually named Active win over the keyword", () => {
    const cycles = [
      { id: "c1", name: "Sprint 1", number: 1 },
      { id: "c2", name: "Active", number: 2 },
    ];
    assert.deepEqual(matchCycle(cycles, query("active"), "c1"), { ok: true, value: "c2" });
  });

  it("names every missing label at once", () => {
    const result = matchLabels([{ id: "1", name: "Auth" }], ["Nope", "Auth", "Also"]);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /"Nope", "Also"/);
  });
});

describe("list issue filters", () => {
  it("defaults to no filters and 50 results", () => {
    assert.deepEqual(parseListIssuesArgs({}), { ok: true, value: { limit: 50 } });
    assert.deepEqual(parseListIssuesArgs(undefined), { ok: true, value: { limit: 50 } });
  });

  it("treats blank and null filters as absent, not as unassigned", () => {
    assert.deepEqual(
      parseListIssuesArgs({
        workspace: " ",
        status: "  ",
        assignee: "",
        cycle: null,
        type: null,
        limit: null,
      }),
      { ok: true, value: { limit: 50 } }
    );
  });

  it("reads none as unassigned and no cycle", () => {
    assert.deepEqual(parseListIssuesArgs({ assignee: "none", cycle: "none" }), {
      ok: true,
      value: { assignee: { kind: "clear" }, cycle: { kind: "clear" }, limit: 50 },
    });
  });

  it("parses each filter", () => {
    assert.deepEqual(
      parseListIssuesArgs({
        workspace: "acme",
        status: " Todo ",
        assignee: "me",
        cycle: 3,
        type: "Bug",
        limit: 10,
      }),
      {
        ok: true,
        value: {
          workspace: "acme",
          status: ["Todo"],
          assignee: { kind: "me" },
          cycle: { kind: "query", query: "3" },
          type: "bug",
          limit: 10,
        },
      }
    );
  });

  it("accepts several statuses as a list", () => {
    assert.deepEqual(parseListIssuesArgs({ status: ["Todo", " In Progress ", "todo", ""] }), {
      ok: true,
      value: { status: ["Todo", "In Progress"], limit: 50 },
    });
  });

  it("rejects a status list with non-strings or too many names", () => {
    assert.equal(parseListIssuesArgs({ status: ["Todo", 3] }).ok, false);
    const many = Array.from({ length: 21 }, (_, index) => `S${index}`);
    assert.equal(parseListIssuesArgs({ status: many }).ok, false);
  });

  it("reads a cursor and rejects one that is not a string", () => {
    assert.deepEqual(parseListIssuesArgs({ cursor: " abc " }), {
      ok: true,
      value: { cursor: "abc", limit: 50 },
    });
    assert.equal(parseListIssuesArgs({ cursor: 5 }).ok, false);
    assert.equal(parseListIssuesArgs({ cursor: "x".repeat(600) }).ok, false);
  });

  it("caps the limit at 100", () => {
    assert.deepEqual(parseListIssuesArgs({ limit: 500 }), { ok: true, value: { limit: 100 } });
  });

  it("rejects a limit that is not a positive whole number", () => {
    for (const limit of [0, -1, 2.5, "ten"]) {
      assert.equal(parseListIssuesArgs({ limit }).ok, false, `limit ${String(limit)}`);
    }
  });

  it("rejects arguments that are not an object", () => {
    assert.equal(parseListIssuesArgs([]).ok, false);
  });

  it("names every bad filter at once", () => {
    const result = parseListIssuesArgs({ status: 5, type: "nope", limit: 0 });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /3 problems/);
    assert.match(result.error, /Status/);
    assert.match(result.error, /Type/);
    assert.match(result.error, /Limit/);
  });
});

describe("search issue arguments", () => {
  it("requires a query", () => {
    for (const args of [{}, { query: "  " }, { query: 42 }, undefined]) {
      const result = parseSearchIssuesArgs(args);
      assert.equal(result.ok, false);
      if (result.ok) continue;
      assert.match(result.error, /Query is required/);
    }
  });

  it("keeps the list filters alongside the query", () => {
    assert.deepEqual(
      parseSearchIssuesArgs({ query: "  login   redirect ", assignee: "me", status: "open" }),
      {
        ok: true,
        value: {
          query: "login redirect",
          assignee: { kind: "me" },
          status: ["open"],
          limit: 50,
        },
      }
    );
  });

  it("names a long query and a bad filter together", () => {
    const result = parseSearchIssuesArgs({ query: "x".repeat(201), limit: 0 });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /2 problems/);
    assert.match(result.error, /200 characters/);
  });
});

describe("parseSearchTerms", () => {
  it("reads an issue key in this workspace as a number", () => {
    assert.deepEqual(parseSearchTerms("REL-42", "REL"), { number: 42, words: ["rel-42"] });
    assert.deepEqual(parseSearchTerms("rel-42", "REL").number, 42);
    assert.deepEqual(parseSearchTerms("#42", "REL").number, 42);
    assert.deepEqual(parseSearchTerms("42", "REL").number, 42);
  });

  it("ignores a key from another workspace prefix", () => {
    assert.equal(parseSearchTerms("OPS-42", "REL").number, null);
  });

  it("splits words, dedupes them, and lowercases them", () => {
    assert.deepEqual(parseSearchTerms("Login  login Redirect", "REL"), {
      number: null,
      words: ["login", "redirect"],
    });
  });

  it("escapes LIKE wildcards", () => {
    assert.equal(escapeLike("100%_done\\"), "100\\%\\_done\\\\");
  });
});

describe("resolveStatusFilter", () => {
  const rows = [
    { id: "s1", name: "Backlog", type: "backlog" },
    { id: "s2", name: "Todo", type: "unstarted" },
    { id: "s3", name: "In Progress", type: "started" },
    { id: "s4", name: "Done", type: "done" },
    { id: "s5", name: "Canceled", type: "canceled" },
  ];

  it("hides done and canceled statuses when none is named", () => {
    assert.deepEqual(resolveStatusFilter(rows, undefined), {
      ok: true,
      value: ["s1", "s2", "s3"],
    });
  });

  it("matches a named status in any case", () => {
    assert.deepEqual(resolveStatusFilter(rows, "todo"), { ok: true, value: ["s2"] });
    assert.deepEqual(resolveStatusFilter(rows, "DONE"), { ok: true, value: ["s4"] });
  });

  it("drops the status filter for all", () => {
    assert.deepEqual(resolveStatusFilter(rows, "All"), { ok: true, value: null });
  });

  it("lets a status actually named All win over the keyword", () => {
    const named = [...rows, { id: "s6", name: "All", type: "started" }];
    assert.deepEqual(resolveStatusFilter(named, "all"), { ok: true, value: ["s6"] });
  });

  it("matches any of several statuses, in board order", () => {
    assert.deepEqual(resolveStatusFilter(rows, ["In Progress", "todo"]), {
      ok: true,
      value: ["s2", "s3"],
    });
  });

  it("splits a comma list unless a status has that exact name", () => {
    assert.deepEqual(resolveStatusFilter(rows, ["Todo, In Progress"]), {
      ok: true,
      value: ["s2", "s3"],
    });
    const comma = [...rows, { id: "s7", name: "Todo, In Progress", type: "started" }];
    assert.deepEqual(resolveStatusFilter(comma, ["Todo, In Progress"]), {
      ok: true,
      value: ["s7"],
    });
  });

  it("reads open and closed by status type, like the board", () => {
    const custom = [...rows, { id: "s8", name: "Shipped", type: "done" }];
    assert.deepEqual(resolveStatusFilter(custom, ["open"]), {
      ok: true,
      value: ["s1", "s2", "s3"],
    });
    assert.deepEqual(resolveStatusFilter(custom, ["closed"]), {
      ok: true,
      value: ["s4", "s5", "s8"],
    });
  });

  it("uses every status when the fallback is all", () => {
    assert.deepEqual(resolveStatusFilter(rows, undefined, "all"), { ok: true, value: null });
  });

  it("names every unknown status at once and lists the keywords", () => {
    const result = resolveStatusFilter(rows, ["Doing", "Todo", "Shipped"]);
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /No statuses named "Doing", "Shipped"/);
    assert.match(result.error, /Available: Backlog, Todo, In Progress, Done, Canceled/);
    assert.match(result.error, /open/);
  });

  it("describes the filter for list headers", () => {
    assert.equal(describeStatusFilter(undefined, "open"), "open (not Done or Canceled)");
    assert.equal(describeStatusFilter(undefined, "all"), "any");
    assert.equal(describeStatusFilter(["Todo", "In Progress"], "open"), "Todo or In Progress");
  });

  it("lists the valid names for an unknown status", () => {
    const result = resolveStatusFilter(rows, "Doing");
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.match(result.error, /Doing/);
    assert.match(result.error, /Todo/);
    assert.match(result.error, /In Progress/);
  });
});
