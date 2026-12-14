import { normalizeIssueMarkdown } from "@reline/shared";
import { HttpError, type WorkspaceContext } from "@/lib/context";
import { DESCRIPTION_MAX } from "@/lib/mcp/issue-fields";
import { loadIssueRecordForUser, type LoadResult } from "@/lib/mcp/load-issue";
import { parseIssueRef, type IssueRef } from "@/lib/mcp/parse-link";
import type { McpToolResult } from "@/lib/mcp/types";
import { workspaceContext } from "@/lib/mcp/write-issue";
import { addComment } from "@/services/issues";

/** Same ceiling as descriptions; both are written in the same editor. */
export const COMMENT_MAX = DESCRIPTION_MAX;

export const EMPTY_COMMENT_MESSAGE = "Comment body cannot be empty.";

export type AddCommentInput = { ref: IssueRef; body: string };

type IssueTarget = {
  issueId: string;
  identifier: string;
  url: string | null;
  workspace: WorkspaceContext["workspace"];
  membership: WorkspaceContext["membership"];
};

type CreatedComment = { id: string; createdAt: Date };

export type AddCommentDeps = {
  /** Resolve the ref to an issue the user can access. Fails for non-members. */
  locateIssue: (userId: string, ref: IssueRef) => Promise<LoadResult<IssueTarget>>;
  workspaceContext: (
    userId: string,
    workspace: IssueTarget["workspace"],
    membership: IssueTarget["membership"]
  ) => Promise<WorkspaceContext | null>;
  /** The web route's service: activity, notifications, and Slack mirroring. */
  addComment: (
    ctx: WorkspaceContext,
    issueId: string,
    body: string
  ) => Promise<CreatedComment | undefined>;
};

const defaultDeps: AddCommentDeps = {
  locateIssue: async (userId, ref) => {
    const loaded = await loadIssueRecordForUser(userId, ref);
    if (!loaded.ok) return loaded;
    return {
      ok: true,
      value: {
        issueId: loaded.value.issueId,
        identifier: loaded.value.view.identifier,
        url: loaded.value.view.url,
        workspace: loaded.value.workspace,
        membership: loaded.value.membership,
      },
    };
  },
  workspaceContext,
  addComment: (ctx, issueId, body) => addComment(ctx, issueId, body),
};

export function parseAddCommentInput(
  args: unknown
): { ok: true; value: AddCommentInput } | { ok: false; errors: string[] } {
  const record =
    args && typeof args === "object" && !Array.isArray(args)
      ? (args as Record<string, unknown>)
      : {};
  const errors: string[] = [];

  const url = optionalString(record.url);
  const identifier = optionalString(record.identifier);
  const workspace = optionalString(record.workspace);
  let ref: IssueRef | null = null;
  if (!url && !identifier) {
    errors.push("Pass a Reline issue URL or an identifier like REL-42.");
  } else {
    ref = url ? parseIssueRef(url) : parseIssueRef(identifier ?? "");
    if (!ref) {
      errors.push(
        url
          ? "That URL is not a Reline issue link. Expected a path like /acme/issue/REL-42."
          : "Identifier should look like REL-42."
      );
    } else if (!url && workspace) {
      ref.slug = workspace;
    }
  }

  const body = cleanCommentBody(record.body);
  if (!body.ok) errors.push(body.error);

  if (errors.length || !ref || !body.ok) return { ok: false, errors };
  return { ok: true, value: { ref, body: body.value } };
}

/** Store the body in the comment editor's serialized markdown, like the web app. */
export function cleanCommentBody(
  value: unknown
): { ok: true; value: string } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: false, error: EMPTY_COMMENT_MESSAGE };
  if (typeof value !== "string") return { ok: false, error: "Comment body must be a string." };
  if (value.includes("\u0000")) {
    return { ok: false, error: "Comment body cannot contain null characters." };
  }
  if (value.length > COMMENT_MAX) {
    return { ok: false, error: `Comment body must be ${COMMENT_MAX} characters or fewer.` };
  }
  const body = normalizeIssueMarkdown(value);
  if (!body) return { ok: false, error: EMPTY_COMMENT_MESSAGE };
  if (body.length > COMMENT_MAX) {
    return { ok: false, error: `Comment body must be ${COMMENT_MAX} characters or fewer.` };
  }
  return { ok: true, value: body };
}

export async function addCommentTool(
  userId: string,
  args: unknown,
  deps: AddCommentDeps = defaultDeps
): Promise<McpToolResult> {
  const parsed = parseAddCommentInput(args);
  if (!parsed.ok) return toolError(parsed.errors.join("\n"));

  try {
    const located = await deps.locateIssue(userId, parsed.value.ref);
    if (!located.ok) return toolError(located.error);
    const target = located.value;

    const ctx = await deps.workspaceContext(userId, target.workspace, target.membership);
    if (!ctx) return toolError("Could not add that comment.");

    const comment = await deps.addComment(ctx, target.issueId, parsed.value.body);
    if (!comment) return toolError("Could not add that comment.");

    const author = `${ctx.user.name} <${ctx.user.email}>`;
    const lines = [
      `Commented on ${target.identifier}.`,
      `Comment ID: ${comment.id}`,
      `Author: ${author}`,
      `Created: ${comment.createdAt.toISOString()}`,
      `Issue URL: ${target.url ?? "(not available)"}`,
      "",
      parsed.value.body,
    ];
    return { content: [{ type: "text", text: lines.join("\n") }] };
  } catch (error) {
    if (error instanceof HttpError) return toolError(error.message);
    console.error(error);
    return toolError("Could not add that comment.");
  }
}

function optionalString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return value.trim() || undefined;
}

function toolError(text: string): McpToolResult {
  return { content: [{ type: "text", text }], isError: true };
}
