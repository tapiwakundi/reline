import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeIssueMarkdown } from "@reline/shared";
import { HttpError, type WorkspaceContext } from "@/lib/context";
import {
  addCommentTool,
  EMPTY_COMMENT_MESSAGE,
  parseAddCommentInput,
  type AddCommentDeps,
} from "./add-comment";
import { formatIssue } from "./format";
import { handleMcpHttpRequest } from "./http";
import { listTools } from "./protocol";
import { callMcpTool } from "./tools";
import { MCP_READ_ONLY_TOKEN_MESSAGE, type McpComment, type McpIssue } from "./types";

const workspace = {
  id: "ws-1",
  slug: "acme",
  prefix: "REL",
  name: "Acme",
} as unknown as WorkspaceContext["workspace"];

const ISSUE_URL = "https://app.example.com/acme/issue/REL-42";
const CREATED_AT = new Date("2026-12-14T10:00:00.000Z");

const ada = { id: "user-ada", name: "Ada Lovelace", email: "ada@example.com" };

/**
 * In-memory stand-in for the database: only Ada belongs to Acme, and REL-42
 * is the one issue in it. Mirrors loadIssueRecordForUser, which refuses
 * issues in workspaces the user is not a member of.
 */
function fakeWorkspace() {
  const members = new Map([[ada.id, ada]]);
  const issue: McpIssue = {
    identifier: "REL-42",
    title: "Fix login redirect",
    description: "The next param is dropped.",
    url: ISSUE_URL,
    workspaceName: "Acme",
    workspaceSlug: "acme",
    statusName: "In Progress",
    statusType: "started",
    priorityLabel: "High",
    typeLabel: "Bug",
    epic: null,
    children: [],
    assignee: null,
    creator: null,
    cycle: null,
    labels: [],
    estimate: null,
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-02T00:00:00.000Z",
    attachments: [],
    comments: [],
  };
  const calls = { locate: 0, addComment: [] as { ctx: WorkspaceContext; issueId: string; body: string }[] };

  const deps: AddCommentDeps = {
    locateIssue: async (userId, ref) => {
      calls.locate += 1;
      const inWorkspace = members.has(userId) && (!ref.slug || ref.slug === "acme");
      if (!inWorkspace || ref.identifier.toUpperCase() !== "REL-42") {
        return { ok: false, error: "No issue was found for that link." };
      }
      return {
        ok: true,
        value: {
          issueId: "issue-42",
          identifier: issue.identifier,
          url: issue.url,
          workspace,
          membership: { userId } as unknown as WorkspaceContext["membership"],
        },
      };
    },
    workspaceContext: async (userId, ws, membership) => {
      const member = members.get(userId);
      if (!member) return null;
      return { user: { ...member, image: null }, workspace: ws, membership };
    },
    addComment: async (ctx, issueId, body) => {
      calls.addComment.push({ ctx, issueId, body });
      const comment: McpComment = {
        id: `comment-${calls.addComment.length}`,
        parentId: null,
        body,
        createdAt: CREATED_AT.toISOString(),
        author: { name: ctx.user.name, email: ctx.user.email },
        attachments: [],
      };
      issue.comments.push(comment);
      return { id: comment.id, createdAt: CREATED_AT };
    },
  };
  return { deps, calls, issue };
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.map((block) => block.text ?? "").join("\n");
}

describe("MCP add_comment", () => {
  it("posts a comment by issue key and returns id, author, timestamp, and URL", async () => {
    const { deps, calls, issue } = fakeWorkspace();
    const before = { ...issue, comments: [...issue.comments] };
    const body = "## Repro\r\n* open the app\r\n* sign in\r\n\r\nPing @Ada";

    const result = await addCommentTool(
      ada.id,
      { identifier: "REL-42", body },
      deps
    );

    assert.equal(result.isError, undefined);
    assert.equal(calls.addComment.length, 1);
    const stored = calls.addComment[0]!;
    assert.equal(stored.issueId, "issue-42");
    assert.equal(stored.ctx.user.id, ada.id);
    // Same serialized form the editor writes, so it renders identically.
    assert.equal(stored.body, normalizeIssueMarkdown(body));
    assert.doesNotMatch(stored.body, /\r/);

    const output = text(result);
    assert.match(output, /Commented on REL-42\./);
    assert.match(output, /Comment ID: comment-1/);
    assert.match(output, /Author: Ada Lovelace <ada@example\.com>/);
    assert.match(output, /Created: 2026-12-14T10:00:00\.000Z/);
    assert.match(output, new RegExp(`Issue URL: ${ISSUE_URL}`));

    // get_issue formats whatever comments load-issue reads back; the new one is there.
    const readback = formatIssue(issue, new Set());
    assert.match(readback, /Ada Lovelace <ada@example\.com> · 2026-12-14T10:00:00\.000Z/);
    assert.match(readback, /## Repro/);
    assert.match(readback, /Ping @Ada/);

    // Nothing but the comment list changed.
    assert.deepEqual({ ...issue, comments: [] }, { ...before, comments: [] });
  });

  it("accepts an issue URL", async () => {
    const { deps, calls } = fakeWorkspace();
    const result = await addCommentTool(ada.id, { url: ISSUE_URL, body: "Shipped." }, deps);
    assert.equal(result.isError, undefined);
    assert.equal(calls.addComment[0]?.body, "Shipped.");
  });

  it("rejects a user who is not a member of the issue's workspace", async () => {
    const { deps, calls } = fakeWorkspace();
    const result = await addCommentTool(
      "user-outsider",
      { url: ISSUE_URL, body: "Let me in" },
      deps
    );
    assert.equal(result.isError, true);
    assert.match(text(result), /No issue was found/);
    assert.equal(calls.addComment.length, 0);
  });

  it("rejects an issue key pointed at another workspace", async () => {
    const { deps, calls } = fakeWorkspace();
    const result = await addCommentTool(
      ada.id,
      { identifier: "REL-42", workspace: "other", body: "Hi" },
      deps
    );
    assert.equal(result.isError, true);
    assert.equal(calls.addComment.length, 0);
  });

  it("rejects empty and whitespace-only bodies before touching the issue", async () => {
    for (const body of ["", "   \n\t  ", "\r\n\r\n", undefined]) {
      const { deps, calls } = fakeWorkspace();
      const result = await addCommentTool(ada.id, { identifier: "REL-42", body }, deps);
      assert.equal(result.isError, true, JSON.stringify(body));
      assert.match(text(result), new RegExp(EMPTY_COMMENT_MESSAGE));
      assert.equal(calls.locate, 0);
      assert.equal(calls.addComment.length, 0);
    }
  });

  it("reports every input problem at once", () => {
    const parsed = parseAddCommentInput({ identifier: "not a key", body: 42 });
    assert.equal(parsed.ok, false);
    if (parsed.ok) return;
    assert.deepEqual(parsed.errors, [
      "Identifier should look like REL-42.",
      "Comment body must be a string.",
    ]);
  });

  it("uses the workspace slug only with an identifier", () => {
    const byKey = parseAddCommentInput({ identifier: "REL-42", workspace: "acme", body: "x" });
    assert.deepEqual(byKey.ok && byKey.value.ref, { identifier: "REL-42", slug: "acme" });
    const byUrl = parseAddCommentInput({ url: ISSUE_URL, workspace: "other", body: "x" });
    assert.deepEqual(byUrl.ok && byUrl.value.ref, { identifier: "REL-42", slug: "acme" });
  });

  it("surfaces permission errors from the comment service", async () => {
    const { deps } = fakeWorkspace();
    const result = await addCommentTool(
      ada.id,
      { identifier: "REL-42", body: "Hello" },
      { ...deps, addComment: async () => { throw new HttpError(404, "Issue not found"); } }
    );
    assert.equal(result.isError, true);
    assert.equal(text(result), "Issue not found");
  });

  it("is refused for a read-only token before any lookup", async () => {
    const result = await callMcpTool(
      { id: ada.id, scope: "read" },
      "add_comment",
      { identifier: "REL-42", body: "Hello" }
    );
    assert.equal(result.isError, true);
    assert.equal(text(result), MCP_READ_ONLY_TOKEN_MESSAGE);
  });

  it("is listed only for write tokens and blocked over HTTP for read tokens", async () => {
    assert.equal(listTools("read").some((tool) => tool.name === "add_comment"), false);
    assert.equal(listTools("write").some((tool) => tool.name === "add_comment"), true);

    let called = false;
    const response = await handleMcpHttpRequest(
      new Request("https://app.example.com/api/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          authorization: "Bearer rel_test",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "add_comment", arguments: { identifier: "REL-42", body: "Hi" } },
        }),
      }),
      {
        authenticate: async () => ({ id: ada.id, scope: "read" }),
        callTool: async () => {
          called = true;
          return { content: [{ type: "text", text: "posted" }] };
        },
      }
    );
    const body = (await response.json()) as {
      result: { isError: boolean; content: { text: string }[] };
    };
    assert.equal(body.result.isError, true);
    assert.equal(body.result.content[0]?.text, MCP_READ_ONLY_TOKEN_MESSAGE);
    assert.equal(called, false);
  });
});
