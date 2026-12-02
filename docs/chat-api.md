# Chat API (IDE backend)

The HTTP API behind the IDE view: chats that belong to a project, kept on disk, resumable, and answered by any engine or provider that autobots already knows. The IDE layout and the code viewer are built on these routes.

All routes follow the rules in [CLI and HTTP API](cli-and-api.md#http-api): JSON in and out, `POST` needs the `x-autobots: 1` header, and off loopback every request needs the token. Errors are `{"error": {"code", "message"}}`. Only `GET` and `POST` exist, so changes and deletes are `POST`s.

## Concepts

- **Project**: a git clone autobots found (the `name` in `/api/state` → `repos`). A chat belongs to one project and runs in that project's folder, or to none (`repo: ""`): then engines run in an empty scratch folder and prompts say no project is attached.
- **Backend**: what answers. Its id is `engine:<name>` for a coding agent (`engine:claude`, `engine:codex`, `engine:antigravity`, `engine:api`, `engine:<custom>`; these can read and edit files in the project folder) or `provider:<id>` for a plain model provider (`provider:groq`, `provider:gemini`; these only talk, no file access). Same names as in the Providers tab.
- **Auto** (`"auto"`, the default): the server picks per turn and falls back. It tries the ready coding agents in `engines.order`, then the ready providers (at most four) and moves to the next one whenever one fails; the saved answer's `backend` says who actually answered. If none can, one error message lists why each failed.
- **Model**: optional, per chat. `provider:*` backends accept any model id the provider serves; `engine:claude` and `engine:codex` pass it to their CLI (`--model`, `-m`); other engines ignore it. Empty means the backend's default.
- **Session**: one chat, stored as `data/chats/<id>.json`. The whole conversation is sent to the backend on every turn, so the backend and model can be switched in the middle of a chat.

## Types

```ts
interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;          // Markdown
  at: number;               // ms since epoch
  backend?: string;         // assistant messages: who answered, e.g. "engine:claude"
  model?: string;
  ms?: number;              // how long the answer took
  error?: boolean;          // the turn failed; content says why
}

interface ChatSummary {     // sidebar rows
  id: string;
  repo: string;             // project name
  title: string;            // set from the first message until renamed
  backend: string;
  model?: string;
  createdAt: number;
  updatedAt: number;        // last message; the list is sorted by this, newest first
  busy: boolean;            // an answer is being written right now
  messages: number;
  preview: string;          // last message, one line, up to 120 characters
  archived?: boolean;
}

interface ChatSession extends ChatSummary { log: ChatMessage[] }   // GET one session
```

## Routes

| Route | What it does |
| --- | --- |
| `GET /api/chat/backends` | `{backends: [{id, kind: "engine"\|"provider", name, ready, reason, canEdit, models}]}`. `ready` false means `reason` says why (not installed, not signed in, no key). `models` are suggestions, not a limit. |
| `GET /api/chat/projects` | `{projects: [{name, path, branch, chats, recent: ChatSummary[]}]}`: every project with its five most recent chats, for the sidebar. Projects with recent chats come first. |
| `GET /api/chat/sessions?repo=&limit=&q=&archived=1` | `{sessions: ChatSummary[]}`, newest first. `repo` filters by project, `none=1` lists only chats without a project, `q` matches title and text, `limit` defaults to 50 (max 200). |
| `POST /api/chat/sessions` | Body `{repo?, backend?, model?, title?, forkFrom?, forkUpto?}` (`forkFrom` + `forkUpto` copy that chat up to and including that message id into the new chat) → `ChatSession`. `backend` defaults to `auto`. |
| `GET /api/chat/sessions/<id>` | The full `ChatSession`, including `log`. Use it to resume a chat or reload after a disconnect. |
| `POST /api/chat/sessions/<id>` | Body with any of `{title, backend, model, archived}` → the updated `ChatSession`. |
| `POST /api/chat/sessions/<id>/delete` | → `{ok: true}`. Stops a running answer first. |
| `POST /api/chat/sessions/<id>/send` | Body `{text}`. Answers as a server-sent event stream (below). `409 busy` while an answer is already being written. |
| `POST /api/chat/sessions/<id>/stop` | Stops the running answer → `{ok: true, stopped: boolean}`. What was written so far is kept as the assistant message. |

## Streaming a turn

`/send` answers with `content-type: text/event-stream`. Each frame is `data: <json>\n\n` with a `type`:

| `type` | Fields | Meaning |
| --- | --- | --- |
| `start` | `user: ChatMessage`, `backend`, `model` | The user message was saved; the answer begins. |
| `trying` | `backend`, `model`, `index`, `total` | A backend is about to be asked (Auto may try several). |
| `delta` | `text` | More of the answer. Append it. Engines stream what the CLI prints; providers stream when the server supports it, else answer in one piece. |
| `note` | `text`, `level` (`info`, `warn`, `error`) | A status line (a retry, a fallback, a failure). Show it small, not as part of the answer. |
| `message` | `message: ChatMessage` | The finished assistant message, as saved. Replace the streamed text with it. |
| `reset` | none | Auto's current backend failed and the next one is starting: throw away the text streamed so far. |
| `error` | `message` | The turn failed. A `message` with `error: true` is saved too, so a reload shows it. |
| `done` | `ms` | Always last. |

Closing the connection does not stop the answer; call `/stop` for that. Reload the chat with `GET` to see an answer that finished while nobody was watching, and check `busy` to know it is still going.

## Live updates

`GET /api/events` (the existing stream) also sends `event: chat` frames, `data: {"id", "repo", "updatedAt", "busy"}`, whenever a chat is created, changed, answered or deleted (`"deleted": true`). Refetch `/api/chat/sessions` or the one session when you see one for a chat you are showing.

## Notes

- Engines run with the permissions their [engine page](engines-and-providers.md#engines) describes, in the project folder itself (not a worktree), so a chat can change the files you have open. autobots never commits or pushes for a chat.
- History sent to a backend is capped (the newest turns that fit), so very long chats forget their start but the stored log stays whole.
- Chats are local to this computer and are not published to the hosted dashboard.

## Files

The code viewer reads the project folder through two read-only routes. Paths are relative to the project, never leave it, and `.git` and `node_modules` are not listed.

| Route | What it does |
| --- | --- |
| `GET /api/files/tree?repo=&path=` | `{entries: [{name, path, dir, size}]}`: the folder at `path` (empty for the project root), folders first. |
| `GET /api/files/read?repo=&path=` | `{path, size, binary, truncated, lines, text}`. Binary files come back without `text`; files over 512 KB are cut. |

### Changes (diff view)

`GET /api/files/changes?repo=<name>[&task=<id>]` lists what changed against where the branch left the default branch: `{ files: [{ path, status }] }` with status `A`, `M`, `D` or `U` (untracked). `GET /api/files/diff?repo=<name>&path=<file>[&task=<id>]` returns `{ diff }`, a unified diff. With `task`, a task's worktree is used while it exists. Paths cannot leave the project or enter `.git`.

## Chats from other tools

Read-only, from the tools' own session files on this computer (Claude Code `~/.claude/projects`, Codex `~/.codex/sessions`, Cursor `~/.cursor/projects`), matched to a project by the folder they ran in.

- `GET /api/chat/external?repo=NAME` → `{ chats: [{ id, source, title, updatedAt, messages, cwd? }] }` (newest 60). `id` looks like `claude:<uuid>`.
- `GET /api/chat/external/:id` → `{ id, source, title, log, updatedAt }`.
- `POST /api/chat/sessions` with `importFrom: "<id>"` copies its messages into a new chat here, so you can continue it with any backend.
