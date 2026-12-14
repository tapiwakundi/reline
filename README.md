# Reline

A self-hosted, Linear-style issue tracker for small teams. Kanban board, cycles
(sprints), labels, notifications, keyboard-first UX, and a one-time Jira
import — free to run on Render + Neon.

The repo is an npm workspaces monorepo:

- **`apps/web`** — Next.js UI (no database access)
- **`apps/api`** — Hono API (Postgres, Better Auth, R2)
- **`packages/shared`** — shared types, constants, and pure helpers

The browser only talks to the web origin. Next.js rewrites `/api/*` to the API
so auth cookies stay first-party.

## Stack

- **Next.js** (App Router) + TypeScript
- **Hono** API on Node
- **Tailwind CSS + shadcn/ui** — Linear-inspired dark UI
- **Better Auth** — email & password + Google OAuth
- **Neon Postgres** + **Drizzle ORM**
- **@dnd-kit** — drag & drop kanban

## Features

- Issues with priorities, statuses, assignees, labels, estimates
- Image & video attachments on issues and comments (Cloudflare R2)
- Kanban board (drag between columns) and grouped list views
- Cycles: create, start, complete — unfinished issues return to the pool
- Inbox notifications (assigned / commented / status changed) with unread badge
- Command palette (⌘K) and shortcuts (`C` to create an issue)
- Workspace invites via link
- One-time Jira import: CSV export or Jira Cloud REST API
- Cursor MCP: add the server URL, authorize in the browser, then paste an
  issue link so Cursor can read it or create and edit tickets with the same
  headings, lists, and other formatting as the issue editor

## Local development

```bash
npm install

# Start a local Postgres (or point DATABASE_URL at Neon)
docker run -d --name reline-pg \
  -e POSTGRES_USER=reline -e POSTGRES_PASSWORD=reline -e POSTGRES_DB=reline \
  -p 5433:5432 postgres:16-alpine

cp apps/api/.env.example apps/api/.env
# fill in values (defaults work with the docker command above)

npm run db:migrate
npm run dev
```

This starts the API on http://localhost:4001 and the web app on
http://localhost:4002. Open the web URL, sign up, and create your workspace.
Invite your teammate from Settings → Members.

`npm run dev` runs both apps. You can also start them separately:

```bash
npm run dev -w @reline/api
npm run dev -w @reline/web
```

### Google login (optional)

1. In [Google Cloud Console → Credentials](https://console.cloud.google.com/apis/credentials),
   create an **OAuth 2.0 Client ID** (Web application).
2. Add authorized redirect URI:
   `{BETTER_AUTH_URL}/api/auth/callback/google`
   (e.g. `http://localhost:4002/api/auth/callback/google` in local dev).
3. Put the values in `apps/api/.env`:

```bash
GOOGLE_CLIENT_ID=....apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=....
```

4. Restart the dev servers. Login/signup will show **Continue with Google**.

### Attachments (Cloudflare R2)

Issues and comments support image (jpeg/png/gif/webp/avif, ≤10 MB) and video
(mp4/webm/mov, ≤100 MB) attachments, stored in Cloudflare R2. Files upload
through the API in local/dev (avoids browser CORS) or via presigned URLs.

1. In the [Cloudflare dashboard](https://dash.cloudflare.com), go to **R2**
   and create a bucket (e.g. `reline`).
2. Add a CORS policy to the bucket (Settings → CORS policy) so the browser
   can PUT to it if you use presigned uploads:

```json
[
  {
    "AllowedOrigins": ["http://localhost:4002", "https://<your-web-domain>"],
    "AllowedMethods": ["PUT"],
    "AllowedHeaders": ["content-type"],
    "MaxAgeSeconds": 3600
  }
]
```

3. Enable public access (Settings → Public access → allow the R2.dev
   subdomain, or connect a custom domain) and note the public URL.
4. Create an API token under **R2 → Manage R2 API Tokens** with
   **Object Read & Write** scoped to the bucket.
5. Fill in `apps/api/.env`:

```bash
R2_ACCOUNT_ID=          # from the dashboard URL / R2 overview
R2_ACCESS_KEY_ID=       # from the API token
R2_SECRET_ACCESS_KEY=   # from the API token
R2_BUCKET_NAME=reline
R2_PUBLIC_URL=https://pub-xxxxxxxx.r2.dev
```

If the R2 vars are unset the app still runs — attachment uploads just fail
with a clear error.

### Analytics and error tracking (PostHog)

[PostHog](https://posthog.com) records product analytics and exceptions. Leave
the tokens unset and the app runs without sending anything.

1. Create a PostHog project and copy the project token from Project Settings.
2. `cp apps/web/.env.example apps/web/.env.local`:

```bash
NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN=phc_...
NEXT_PUBLIC_POSTHOG_HOST=https://us.i.posthog.com
```

Use `https://eu.i.posthog.com` for EU Cloud. The host is read at build time.

The static app never calls PostHog directly. The browser sends events to
`/api/rline` on the web origin, Next.js forwards that to the API like every
other `/api` call, and the API proxies it to PostHog. Requests stay on your
domain, so Chrome and filter lists that block `posthog.com` or `/ingest` still
let them through. Set `POSTHOG_HOST` on the API to the same region
(`https://us.i.posthog.com`, or `https://eu.i.posthog.com`).

Page views, autocaptured clicks, and unhandled browser exceptions are captured.
Signed-in users are identified by their user id, with email and name stored as
person properties. The open workspace is sent as a `workspace` group. Signing
out resets the browser identity. Next.js server errors in the web app are
reported on the same person. The API does not record its own events.

For readable production stack traces, set these on the web service before the
build. The personal API key needs error-tracking write access, and the
environment id is under PostHog Settings → Environment:

```bash
POSTHOG_PERSONAL_API_KEY=phx_...
POSTHOG_ENV_ID=
```

Source maps upload only when both are set.

## Deploy (Render + Neon)

1. **Neon**: create a project at [console.neon.tech](https://console.neon.tech),
   copy the pooled connection string.
2. **Render**: push this repo to GitHub, then create a Blueprint from it
   (Render reads `render.yaml`). This creates two web services: `reline-api`
   and `reline-web`. Set the env vars when prompted:
   - `DATABASE_URL` — your Neon connection string (API)
   - `BETTER_AUTH_URL` — `https://<reline-web>.onrender.com` (the public web URL)
   - `BETTER_AUTH_SECRET` / `BETTER_AUTH_API_KEY` are generated automatically
   - `API_INTERNAL_URL` on the web service is wired to the API's private host
   - Optional Google (API only): `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
     and add `https://<reline-web>.onrender.com/api/auth/callback/google` in Google Cloud
   - Attachments: `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`,
     `R2_BUCKET_NAME`, `R2_PUBLIC_URL` (see the R2 section above), and add your
     web URL to the bucket's CORS policy
   - PostHog (optional): `NEXT_PUBLIC_POSTHOG_PROJECT_TOKEN` and
     `NEXT_PUBLIC_POSTHOG_HOST` on the web service (the public host is baked in
     at build time), and `POSTHOG_HOST` on the API (where `/api/rline` proxies).
     Use the same region on both. For unminified stack traces, also set
     `POSTHOG_PERSONAL_API_KEY` and `POSTHOG_ENV_ID` on the web service before
     the build
3. Deploy. Migrations run as the API pre-deploy command. The API binds to
   `0.0.0.0:$PORT` and health-checks at `/api/health`; the web app health-checks
   at `/health`.

Note: free Render services spin down after 15 minutes of inactivity — the
first request after that takes a few seconds.

## Cursor MCP

Add the server URL in Cursor as a remote MCP server. Cursor opens the browser;
sign in if needed, click Authorize, and you're connected. It can read, create,
and edit issues in workspaces you belong to, including descriptions with
headings, lists, checkboxes, quotes, and code. It cannot delete issues.

```json
{
  "mcpServers": {
    "reline": {
      "url": "https://<your-web-app>/api/mcp"
    }
  }
}
```

If Cursor asks for a client ID, set `"auth": { "CLIENT_ID": "reline" }`. That
value is not a secret.

Locally, with `npm run dev`, use `http://localhost:4002/api/mcp`. Use the web
app origin in production. Next.js forwards `/api/mcp` to the API. Then paste an
issue link such as `https://<your-web-app>/acme/issue/REL-42` in chat. Cursor
calls `get_issue` for the title, description, comments, and attachments, and
`get_attachment` to refetch one file. Images are returned inline. Videos stay
as URLs. Ask for "tickets in Todo" or "my tickets" and Cursor calls
`list_issues`, which filters by status, assignee, cycle, or type and hides Done
and Canceled unless you name them. Status takes one or more names, or `open`,
`closed`, or `all`. `search_issues` finds tickets by key (`REL-42`) or by words
in the title or description, with the same filters. Both are read-only, list
key, title, status, priority, assignee, URL, and last updated time, newest
first, and return up to 100 per page with a cursor for the next. With write access, `create_issue` and
`update_issue` write tickets.
Descriptions are markdown (`#` headings, `-` bullets, `1.` lists, `- [ ]`
checkboxes, quotes, and fenced code) and render in the issue editor.
`add_comment` posts a comment as you on an issue URL or key, using the same
markdown as the comment editor. It notifies teammates and mirrors to Slack like
a comment from the app, and leaves the issue's fields alone.

Both take screenshots and videos as attachments. For a local file the client
calls `create_attachment_upload`, PUTs the file to the link it returns (curl
works), and passes back the attachment object. The link is served by the web
app at `/api/mcp/uploads/…` and the API forwards the bytes to R2, so a sandbox
only needs the web host reachable, the same domain as the MCP URL; nothing on
`r2.cloudflarestorage.com` has to be allowed. If the client's environment
restricts outbound domains, add the web host (for example
`reline-web.onrender.com`) to its allowed domains. Links expire after 10
minutes. Base64 in the tool call still works for small images.

Settings → Claude can still mint a personal token if you need a pasted bearer
secret. The secret is shown once and only its hash is stored. Disconnect or
revoke from the same settings page. Tokens created before write access stay
read-only until you revoke them and connect again.

## Importing from Jira

Settings → Import:

- **CSV** — in Jira, run a project search and Export → CSV (all fields), then
  upload it.
- **Jira Cloud API** — paste your site URL, project key, Atlassian email, and
  an [API token](https://id.atlassian.com/manage-profile/security/api-tokens).
  The token is used once and never stored.

Statuses map to Backlog/Todo/In Progress/Done/Canceled by name, priorities map
to Urgent/High/Medium/Low, labels are created on the fly, and assignees are
matched by email or display name (unmatched ones import as unassigned). Sprints
become cycles (numbered after any cycles you already have); each issue is
placed in its current/latest sprint.
