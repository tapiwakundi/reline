import { isCompletedStatusType } from "@reline/shared";
import { and, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { issues, statuses, user } from "@/db/schema";
import { joinProblems } from "@/lib/mcp/attachment-input";
import { formatIssueList } from "@/lib/mcp/format";
import {
  decodeIssueCursor,
  encodeIssueCursor,
  issueFilterFingerprint,
  type IssueCursor,
} from "@/lib/mcp/issue-cursor";
import {
  describeStatusFilter,
  escapeLike,
  parseListIssuesArgs,
  parseSearchIssuesArgs,
  parseSearchTerms,
  resolveStatusFilter,
  type ListIssuesInput,
} from "@/lib/mcp/issue-fields";
import {
  membershipForUser,
  priorityLabel,
  publicIssueUrl,
} from "@/lib/mcp/load-issue";
import type { McpToolResult } from "@/lib/mcp/types";
import { resolveFields } from "@/lib/mcp/write-issue";

type IssueQueryMode =
  | { tool: "list_issues" }
  | { tool: "search_issues"; query: string };

export async function listIssuesTool(
  userId: string,
  args: unknown
): Promise<McpToolResult> {
  const parsed = parseListIssuesArgs(args);
  if (!parsed.ok) return toolError(parsed.error);
  return runIssueQuery(userId, parsed.value, { tool: "list_issues" });
}

export async function searchIssuesTool(
  userId: string,
  args: unknown
): Promise<McpToolResult> {
  const parsed = parseSearchIssuesArgs(args);
  if (!parsed.ok) return toolError(parsed.error);
  return runIssueQuery(userId, parsed.value, {
    tool: "search_issues",
    query: parsed.value.query,
  });
}

/**
 * Shared by list_issues and search_issues. Only reads: it checks membership in
 * the workspace first, so the caller sees exactly what Reline shows them.
 */
async function runIssueQuery(
  userId: string,
  input: ListIssuesInput,
  mode: IssueQueryMode
): Promise<McpToolResult> {
  // A key like REL-42 should find the ticket even when it is Done.
  const fallback = mode.tool === "search_issues" ? "all" : "open";
  try {
    const target = await membershipForUser(userId, input.workspace);
    if (!target.ok) return toolError(target.error);
    const { workspace } = target.value;

    const [statusRows, resolved] = await Promise.all([
      db.query.statuses.findMany({ where: eq(statuses.workspaceId, workspace.id) }),
      resolveFields(userId, workspace, { assignee: input.assignee, cycle: input.cycle }),
    ]);
    statusRows.sort((a, b) => a.position - b.position);
    const statusIds = resolveStatusFilter(statusRows, input.status, fallback);
    const errors = [...resolved.errors, ...(statusIds.ok ? [] : [statusIds.error])];
    if (!statusIds.ok || errors.length) return toolError(joinProblems(errors));

    const { assigneeId, cycleId } = resolved.value;
    const terms =
      mode.tool === "search_issues" ? parseSearchTerms(mode.query, workspace.prefix) : null;
    const fingerprint = issueFilterFingerprint({
      tool: mode.tool,
      workspace: workspace.id,
      statusIds: statusIds.value,
      assigneeId,
      cycleId,
      type: input.type,
      number: terms?.number,
      words: terms?.words,
    });

    let cursor: IssueCursor | null = null;
    if (input.cursor) {
      const decoded = decodeIssueCursor(input.cursor, fingerprint);
      if (!decoded.ok) return toolError(decoded.error);
      cursor = decoded.value;
    }

    const base = and(
      eq(issues.workspaceId, workspace.id),
      input.type ? eq(issues.type, input.type) : undefined,
      assigneeId === undefined
        ? undefined
        : assigneeId === null
          ? isNull(issues.assigneeId)
          : eq(issues.assigneeId, assigneeId),
      cycleId === undefined
        ? undefined
        : cycleId === null
          ? isNull(issues.cycleId)
          : eq(issues.cycleId, cycleId),
      terms ? searchCondition(terms) : undefined
    );
    const where = and(base, statusCondition(statusIds.value));
    const page = cursor
      ? and(
          where,
          sql`(${issues.updatedAt}, ${issues.number}) < (${cursor.updatedAt}::timestamp, ${cursor.number})`
        )
      : where;

    const closedIds = statusRows
      .filter((row) => isCompletedStatusType(row.type))
      .map((row) => row.id);
    const countHidden = mode.tool === "list_issues" && !input.status && !cursor && closedIds.length > 0;

    const [rows, totals, hidden, assigneeRow] = await Promise.all([
      db
        .select({
          number: issues.number,
          title: issues.title,
          priority: issues.priority,
          updatedAt: issues.updatedAt,
          cursorAt: sql<string>`${issues.updatedAt}::text`,
          statusName: statuses.name,
          assigneeName: user.name,
        })
        .from(issues)
        .innerJoin(statuses, eq(issues.statusId, statuses.id))
        .leftJoin(user, eq(issues.assigneeId, user.id))
        .where(page)
        .orderBy(desc(issues.updatedAt), desc(issues.number))
        .limit(input.limit + 1),
      db.select({ value: count() }).from(issues).where(where),
      countHidden
        ? db
            .select({ value: count() })
            .from(issues)
            .where(and(base, inArray(issues.statusId, closedIds)))
        : Promise.resolve([]),
      assigneeId && input.assignee?.kind === "query"
        ? db.query.user.findFirst({ where: eq(user.id, assigneeId), columns: { name: true } })
        : Promise.resolve(undefined),
    ]);

    const shown = rows.slice(0, input.limit);
    const offset = cursor?.shown ?? 0;
    const lastRow = shown[shown.length - 1];
    const nextCursor =
      rows.length > input.limit && lastRow
        ? encodeIssueCursor({
            updatedAt: lastRow.cursorAt,
            number: lastRow.number,
            shown: offset + shown.length,
            filters: fingerprint,
          })
        : null;

    const items = shown.map((row) => {
      const identifier = `${workspace.prefix}-${row.number}`;
      return {
        identifier,
        title: row.title,
        statusName: row.statusName,
        priorityLabel: priorityLabel(row.priority),
        assigneeName: row.assigneeName,
        url: publicIssueUrl(workspace.slug, identifier),
        updatedAt: row.updatedAt.toISOString(),
      };
    });

    const filters = [
      mode.tool === "search_issues" ? `matching "${mode.query}"` : null,
      input.assignee
        ? `assignee ${
            input.assignee.kind === "me"
              ? "you"
              : input.assignee.kind === "clear"
                ? "unassigned"
                : (assigneeRow?.name ?? input.assignee.query)
          }`
        : null,
      `status ${describeStatusFilter(input.status, fallback)}`,
      input.cycle
        ? `cycle ${input.cycle.kind === "clear" ? "none" : input.cycle.query}`
        : null,
      input.type ? `type ${input.type}` : null,
    ].filter((item): item is string => item !== null);

    return {
      content: [
        {
          type: "text",
          text: formatIssueList(
            items,
            {
              total: totals[0]?.value ?? 0,
              offset,
              nextCursor,
              tool: mode.tool,
              filters,
              hiddenClosed: hidden[0]?.value ?? 0,
            },
            workspace
          ),
        },
      ],
    };
  } catch (error) {
    console.error(error);
    return toolError(
      mode.tool === "search_issues" ? "Could not search issues." : "Could not list issues."
    );
  }
}

function statusCondition(ids: string[] | null): SQL | undefined {
  if (ids === null) return undefined;
  // An empty set (say, open in a workspace with only Done) matches nothing.
  if (!ids.length) return sql`false`;
  return inArray(issues.statusId, ids);
}

/** Key match, or every word in the title or description. */
function searchCondition(terms: { number: number | null; words: string[] }): SQL | undefined {
  const text = and(
    ...terms.words.map((word) => {
      const pattern = `%${escapeLike(word)}%`;
      return or(ilike(issues.title, pattern), ilike(issues.description, pattern));
    })
  );
  if (terms.number === null) return text;
  return or(eq(issues.number, terms.number), text);
}

function toolError(text: string): McpToolResult {
  return { content: [{ type: "text", text }], isError: true };
}
