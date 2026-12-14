import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { handleMcpHttpRequest, type McpHttpDeps } from "./http";
import { listTools } from "./protocol";
import type { McpScope } from "./types";

function deps(
  overrides: Partial<McpHttpDeps> = {},
  scope: McpScope = "read"
): McpHttpDeps {
  return {
    authenticate: async (authorization) =>
      authorization === "Bearer rel_test" ? { id: "user-1", scope } : null,
    callTool: async () => ({
      content: [{ type: "text", text: "REL-42 · Example" }],
    }),
    ...overrides,
  };
}

function post(body: unknown, init?: { authorization?: string; accept?: string; contentType?: string }) {
  return new Request("https://app.example.com/api/mcp", {
    method: "POST",
    headers: {
      "content-type": init?.contentType ?? "application/json",
      accept: init?.accept ?? "application/json, text/event-stream",
      ...(init?.authorization ? { authorization: init.authorization } : {}),
    },
    body: JSON.stringify(body),
  });
}

describe("MCP HTTP", () => {
  it("challenges a missing Authorization header with OAuth metadata", async () => {
    const response = await handleMcpHttpRequest(
      post({ jsonrpc: "2.0", id: 1, method: "initialize" }),
      deps()
    );
    assert.equal(response.status, 401);
    const challenge = response.headers.get("www-authenticate");
    assert.match(challenge ?? "", /Bearer /);
    assert.match(challenge ?? "", /oauth-protected-resource/);
    assert.match(challenge ?? "", /scope="write"/);
    assert.deepEqual(await response.json(), { error: "Unauthorized" });
  });

  it("keeps a plain 401 when a bearer token is present but invalid", async () => {
    const response = await handleMcpHttpRequest(
      post(
        { jsonrpc: "2.0", id: 1, method: "initialize" },
        { authorization: "Bearer rel_wrong" }
      ),
      deps()
    );
    assert.equal(response.status, 401);
    assert.equal(response.headers.get("www-authenticate"), null);
    assert.deepEqual(await response.json(), { error: "Unauthorized" });
  });

  it("lists only read-only tools", async () => {
    const response = await handleMcpHttpRequest(
      post(
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { authorization: "Bearer rel_test", accept: "application/json" }
      ),
      deps()
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json");
    const body = (await response.json()) as {
      result: { tools: { name: string; annotations: { readOnlyHint: boolean } }[] };
    };
    assert.deepEqual(
      body.result.tools.map((tool) => tool.name),
      listTools("read").map((tool) => tool.name)
    );
    assert.equal(
      body.result.tools.every((tool) => tool.annotations.readOnlyHint),
      true
    );
  });

  it("answers initialize as an SSE message when the client accepts it", async () => {
    const response = await handleMcpHttpRequest(
      post(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-03-26" },
        },
        { authorization: "Bearer rel_test" }
      ),
      deps()
    );
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/event-stream");
    const text = await response.text();
    assert.match(text, /^event: message\ndata: /);
    const payload = JSON.parse(text.replace(/^event: message\ndata: /, "").trim()) as {
      result: {
        instructions: string;
        protocolVersion: string;
        serverInfo: {
          title: string;
          icons: { src: string; mimeType: string }[];
        };
      };
    };
    assert.equal(payload.result.protocolVersion, "2025-03-26");
    assert.match(payload.result.instructions, /read-only/i);
    assert.equal(payload.result.serverInfo.title, "Reline");
    assert.equal(payload.result.serverInfo.icons[0]?.mimeType, "image/png");
    assert.match(payload.result.serverInfo.icons[0]?.src ?? "", /\/icons\/icon-192\.png$/);
  });

  it("lists create and update tools for a write token", async () => {
    const response = await handleMcpHttpRequest(
      post(
        { jsonrpc: "2.0", id: 1, method: "tools/list" },
        { authorization: "Bearer rel_test", accept: "application/json" }
      ),
      deps({}, "write")
    );
    const body = (await response.json()) as {
      result: {
        tools: { name: string; annotations: { readOnlyHint: boolean } }[];
      };
    };
    assert.deepEqual(
      body.result.tools.map((tool) => tool.name),
      [
        "get_issue",
        "list_issues",
        "search_issues",
        "get_attachment",
        "create_issue",
        "update_issue",
        "create_attachment_upload",
        "add_comment",
      ]
    );
    const writeTools = body.result.tools.filter((tool) => !tool.annotations.readOnlyHint);
    assert.deepEqual(
      writeTools.map((tool) => tool.name),
      ["create_issue", "update_issue", "create_attachment_upload", "add_comment"]
    );

    const initialize = await handleMcpHttpRequest(
      post(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "initialize",
          params: { protocolVersion: "2025-03-26" },
        },
        { authorization: "Bearer rel_test", accept: "application/json" }
      ),
      deps({}, "write")
    );
    const initBody = (await initialize.json()) as {
      result: { instructions: string };
    };
    assert.match(initBody.result.instructions, /create_issue/);
    assert.match(initBody.result.instructions, /epic/i);
    assert.match(initBody.result.instructions, /headings/i);
  });

  it("runs list_issues on a read token and tells clients about it", async () => {
    let called: { name: string; args: unknown } | null = null;
    const response = await handleMcpHttpRequest(
      post(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "list_issues", arguments: { status: "Todo" } },
        },
        { authorization: "Bearer rel_test", accept: "application/json" }
      ),
      deps({
        callTool: async (_actor, name, args) => {
          called = { name, args };
          return { content: [{ type: "text", text: "1 issue" }] };
        },
      })
    );
    const body = (await response.json()) as { result: { isError: boolean } };
    assert.equal(body.result.isError, false);
    assert.deepEqual(called, { name: "list_issues", args: { status: "Todo" } });

    for (const scope of ["read", "write"] as const) {
      const initialize = await handleMcpHttpRequest(
        post(
          {
            jsonrpc: "2.0",
            id: 2,
            method: "initialize",
            params: { protocolVersion: "2025-03-26" },
          },
          { authorization: "Bearer rel_test", accept: "application/json" }
        ),
        deps({}, scope)
      );
      const initBody = (await initialize.json()) as { result: { instructions: string } };
      assert.match(initBody.result.instructions, /list_issues/, scope);
    }
  });

  it("offers search_issues and paged list_issues to read tokens", async () => {
    const tools = listTools("read");
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ["get_issue", "list_issues", "search_issues", "get_attachment"]
    );
    const search = tools.find((tool) => tool.name === "search_issues");
    const list = tools.find((tool) => tool.name === "list_issues");
    assert.ok(search && list);
    assert.equal(search.annotations.readOnlyHint, true);
    assert.deepEqual((search.inputSchema as { required?: string[] }).required, ["query"]);
    for (const tool of [search, list]) {
      const properties = tool.inputSchema.properties as Record<string, unknown>;
      for (const key of ["status", "assignee", "workspace", "limit", "cursor"]) {
        assert.ok(key in properties, `${tool.name} ${key}`);
      }
      assert.match(JSON.stringify(properties.status), /"array"/, tool.name);
    }
  });

  it("runs search_issues on a read token and tells clients about it", async () => {
    let called: { name: string; args: unknown } | null = null;
    const response = await handleMcpHttpRequest(
      post(
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "search_issues",
            arguments: { query: "REL-42", assignee: "me", status: ["Todo", "In Progress"] },
          },
        },
        { authorization: "Bearer rel_test", accept: "application/json" }
      ),
      deps({
        callTool: async (_actor, name, args) => {
          called = { name, args };
          return { content: [{ type: "text", text: "1 issue" }] };
        },
      })
    );
    const body = (await response.json()) as { result: { isError: boolean } };
    assert.equal(body.result.isError, false);
    assert.deepEqual(called, {
      name: "search_issues",
      args: { query: "REL-42", assignee: "me", status: ["Todo", "In Progress"] },
    });

    for (const scope of ["read", "write"] as const) {
      const initialize = await handleMcpHttpRequest(
        post(
          {
            jsonrpc: "2.0",
            id: 2,
            method: "initialize",
            params: { protocolVersion: "2025-03-26" },
          },
          { authorization: "Bearer rel_test", accept: "application/json" }
        ),
        deps({}, scope)
      );
      const initBody = (await initialize.json()) as { result: { instructions: string } };
      assert.match(initBody.result.instructions, /search_issues/, scope);
      assert.match(initBody.result.instructions, /cursor/, scope);
    }
  });

  it("loads an issue through get_issue and blocks writes on a read token", async () => {
    let called: { userId: string; name: string; args: unknown } | null = null;
    const response = await handleMcpHttpRequest(
      post(
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "get_issue",
            arguments: { url: "https://app.example.com/acme/issue/REL-42" },
          },
        },
        { authorization: "Bearer rel_test", accept: "application/json" }
      ),
      deps({
        callTool: async (userId, name, args) => {
          called = { userId, name, args };
          return { content: [{ type: "text", text: "issue body" }] };
        },
      })
    );
    assert.equal(response.status, 200);
    assert.deepEqual(called, {
      userId: "user-1",
      name: "get_issue",
      args: { url: "https://app.example.com/acme/issue/REL-42" },
    });
    const body = (await response.json()) as {
      result: { content: { text: string }[]; isError: boolean };
    };
    assert.equal(body.result.isError, false);
    assert.equal(body.result.content[0]?.text, "issue body");

    let writeCalls = 0;
    const missing = await handleMcpHttpRequest(
      post(
        { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "create_issue" } },
        { authorization: "Bearer rel_test", accept: "application/json" }
      ),
      deps({
        callTool: async () => {
          writeCalls += 1;
          return { content: [{ type: "text", text: "should not run" }] };
        },
      })
    );
    const missingBody = (await missing.json()) as {
      result: { isError: boolean; content: { text: string }[] };
    };
    assert.equal(missingBody.result.isError, true);
    assert.match(missingBody.result.content[0]?.text ?? "", /read-only/i);
    assert.equal(writeCalls, 0);

    const allowed = await handleMcpHttpRequest(
      post(
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "create_issue", arguments: { title: "Ship it" } },
        },
        { authorization: "Bearer rel_test", accept: "application/json" }
      ),
      deps(
        {
          callTool: async (_userId, name) => ({
            content: [{ type: "text", text: name }],
          }),
        },
        "write"
      )
    );
    const allowedBody = (await allowed.json()) as {
      result: { isError: boolean; content: { text: string }[] };
    };
    assert.equal(allowedBody.result.isError, false);
    assert.equal(allowedBody.result.content[0]?.text, "create_issue");
  });

  it("returns 202 for notifications and 405 for GET", async () => {
    const notification = await handleMcpHttpRequest(
      post(
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { authorization: "Bearer rel_test" }
      ),
      deps()
    );
    assert.equal(notification.status, 202);
    assert.equal(await notification.text(), "");

    const get = await handleMcpHttpRequest(
      new Request("https://app.example.com/api/mcp", { method: "GET" }),
      deps()
    );
    assert.equal(get.status, 405);
    assert.equal(get.headers.get("allow"), "POST");
  });
});
