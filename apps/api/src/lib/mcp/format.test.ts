import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatIssue, formatIssueList, selectEmbedded, type IssueListPage } from "./format";
import type { McpIssue, McpIssueListItem } from "./types";

const issue: McpIssue = {
  identifier: "REL-42",
  title: "Fix login redirect",
  description: "The next param is dropped.",
  url: "https://app.example.com/acme/issue/REL-42",
  workspaceName: "Acme",
  workspaceSlug: "acme",
  statusName: "In Progress",
  statusType: "started",
  priorityLabel: "High",
  typeLabel: "Bug",
  epic: null,
  children: [],
  assignee: { name: "Ada Lovelace", email: "ada@example.com" },
  creator: { name: "Grace Hopper", email: "grace@example.com" },
  cycle: { number: 3, name: "Sprint 3", status: "active" },
  labels: ["auth"],
  estimate: 2,
  createdAt: "2026-09-01T00:00:00.000Z",
  updatedAt: "2026-09-02T00:00:00.000Z",
  attachments: [
    {
      id: "att-1",
      filename: "shot.png",
      contentType: "image/png",
      size: 1200,
      kind: "image",
      url: "https://files.example.com/shot.png",
    },
  ],
  comments: [
    {
      id: "c1",
      parentId: null,
      body: "Looks good",
      createdAt: "2026-09-01T12:00:00.000Z",
      author: { name: "Ada Lovelace", email: "ada@example.com" },
      attachments: [
        {
          id: "att-2",
          filename: "clip.mp4",
          contentType: "video/mp4",
          size: 50_000,
          kind: "video",
          url: "https://files.example.com/clip.mp4",
        },
      ],
    },
    {
      id: "c2",
      parentId: "c1",
      body: "Agreed",
      createdAt: "2026-09-01T13:00:00.000Z",
      author: null,
      attachments: [],
    },
  ],
};

describe("formatIssue", () => {
  it("includes the description, comments, and attachment ids", () => {
    const embedded = selectEmbedded(
      [...issue.attachments, ...issue.comments.flatMap((comment) => comment.attachments)],
      4 * 1024 * 1024,
      8
    );
    assert.equal(embedded.has("att-1"), true);
    assert.equal(embedded.has("att-2"), false);

    const text = formatIssue(issue, embedded);
    assert.match(text, /REL-42 · Fix login redirect/);
    assert.match(text, /The next param is dropped\./);
    assert.match(text, /Status: In Progress/);
    assert.match(text, /id=att-1/);
    assert.match(text, /image included below/);
    assert.match(text, /clip\.mp4/);
    assert.match(text, /video, open the URL/);
    assert.match(text, /Agreed/);
  });
});

describe("formatIssueList", () => {
  const workspace = { name: "Acme", slug: "acme" };
  const assigned: McpIssueListItem = {
    identifier: "REL-42",
    title: "Fix login redirect",
    statusName: "Todo",
    priorityLabel: "High",
    assigneeName: "Ada Lovelace",
    url: "https://app.example.com/acme/issue/REL-42",
    updatedAt: "2026-12-14T10:00:00.000Z",
  };
  const unassigned: McpIssueListItem = {
    identifier: "REL-7",
    title: "Tidy settings",
    statusName: "Backlog",
    priorityLabel: "No priority",
    assigneeName: null,
    url: null,
    updatedAt: "2026-12-01T08:30:00.000Z",
  };
  const page = (patch: Partial<IssueListPage> = {}): IssueListPage => ({
    total: 2,
    offset: 0,
    nextCursor: null,
    tool: "list_issues",
    filters: [],
    ...patch,
  });

  it("writes one line per issue with its count and updated time", () => {
    assert.equal(
      formatIssueList([assigned, unassigned], page(), workspace),
      [
        "2 issues in Acme (acme), most recently updated first:",
        "REL-42 · Fix login redirect · Todo · High · Ada Lovelace · updated 2026-12-14T10:00:00.000Z · https://app.example.com/acme/issue/REL-42",
        "REL-7 · Tidy settings · Backlog · No priority · Unassigned · updated 2026-12-01T08:30:00.000Z",
      ].join("\n")
    );
  });

  it("names the filters in effect", () => {
    const text = formatIssueList(
      [assigned],
      page({ total: 1, filters: ["assignee you", "status In Progress or Todo"] }),
      workspace
    );
    assert.match(text, /^Filters: assignee you; status In Progress or Todo\.$/m);
  });

  it("numbers the page and gives the cursor for the next one", () => {
    const text = formatIssueList(
      [assigned, unassigned],
      page({ total: 132, offset: 50, nextCursor: "abc", tool: "search_issues" }),
      workspace
    );
    assert.match(text, /^Showing 51–52 of 132 issues in Acme \(acme\)/);
    assert.match(text, /call search_issues again with the same filters and cursor "abc"/);
  });

  it("leaves out the cursor line on the last page", () => {
    const text = formatIssueList([assigned], page({ total: 51, offset: 50 }), workspace);
    assert.match(text, /^Showing 51 of 51 issues/);
    assert.doesNotMatch(text, /cursor/);
  });

  it("says when nothing matched, with the filters", () => {
    assert.equal(
      formatIssueList([], page({ total: 0 }), workspace),
      "No issues match those filters in Acme (acme)."
    );
    assert.equal(
      formatIssueList([], page({ total: 0, filters: ["assignee you"], hiddenClosed: 3 }), workspace),
      [
        "No issues match those filters in Acme (acme).",
        "Filters: assignee you.",
        "3 Done or Canceled issues are hidden. Pass status all to include them.",
      ].join("\n")
    );
  });

  it("notes hidden Done and Canceled issues after the list", () => {
    const text = formatIssueList([assigned], page({ total: 1, hiddenClosed: 1 }), workspace);
    assert.match(text, /1 Done or Canceled issue is hidden\. Pass status all to include it\.$/);
  });

  it("says when a cursor runs past the end", () => {
    assert.match(
      formatIssueList([], page({ total: 4, offset: 4 }), workspace),
      /No more issues in Acme \(acme\)/
    );
  });

  it("uses the singular for one issue", () => {
    assert.match(formatIssueList([assigned], page({ total: 1 }), workspace), /^1 issue in Acme/);
  });
});
