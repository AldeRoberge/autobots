# Engines and providers

An **engine** is what writes the code for a task. A **provider** is a model endpoint that autobots' own agent (and features like goals, scouts and Ask AI) can call.

- If you already use **Claude Code** or **Codex**, autobots drives them for you, with your existing sign-in. This gives the best results.
- If you do not, autobots' built-in **`api`** engine works with any OpenAI-compatible provider, including several free tiers and local models.

Run `npm run doctor`, or open the **Providers** tab, to see what is ready on this computer.

## Engines

Engines are tried in `engines.order` (default `claude`, `codex`, `antigravity`, `lmlink`, `bionic`, `api`). The first one that is installed, not paused and has what it needs runs the task. A project can have its own order with `repos.<name>.engines`, and a single task can ask for one engine (`"engine"` in `POST /api/tasks`).

### Claude Code

```sh
npm install -g @anthropic-ai/claude-code
claude   # once, to sign in
```

autobots runs `claude -p --permission-mode acceptEdits` in the task's worktree with the prompt on stdin. A generated settings file (`data/claude-settings.json`) also allows the project's own checks (`npm run`, `npm test`, `pytest`, `go test`, `cargo test`, `dotnet test`) and read-only git (`status`, `diff`, `log`, `show`). It can never `git add`, commit or push: autobots does that after checking the work. If the engine says it created a file that is not in the change, the attempt fails and is retried.

### Codex

```sh
npm install -g @openai/codex
codex   # once, to sign in
```

autobots runs `codex exec --sandbox workspace-write -` with the prompt on stdin.

### Antigravity

Google's Antigravity CLI, `agy`. Install it from Google (on Windows, `powershell -File scripts\install-harnesses.ps1 -Only antigravity` does it; on macOS and Linux, install it by hand from Google), then run `agy` once to sign in. autobots runs `agy --sandbox --dangerously-skip-permissions --print-timeout <timeout> -p <prompt>`.

Unlike Claude Code, it has no command allowlist: every permission prompt is approved, inside `agy`'s own sandbox. It gets no MCP servers, and prompts over 30,000 characters have their middle cut because the prompt is passed as an argument. Leave it out of `engines.order` to keep it from running tasks.

### `api`: the built-in agent

autobots' own coding agent, running on the [providers](#providers) below with automatic failover. Its tools are `list_dir`, `read_file`, `write_file`, `replace_in_file`, `run` (an allowlist of project commands, with no pipes or chaining) and `finish`, plus the code search tools. Paths cannot leave the worktree, `.git` is off limits, and it stops after 60 steps.

It needs no installation, only one working provider. Free models are slower and simpler than Claude Code or Codex, so give them narrow tasks.

### `lmlink` and `bionic`: local models

These run the built-in agent on one local model server only. `bionic` uses the model loaded on an OpenAI-compatible server at `http://localhost:1235/v1` (`BIONIC_BASE_URL`, `BIONIC_MODEL`); `lmlink` always asks that server for one named model (`LMLINK_MODEL`, default `qwen/qwen3.8-27b`), for setups where the server routes to a bigger GPU on another computer. Both are skipped when nothing answers.

### Custom engines

Any command-line coding tool that reads a prompt on stdin and edits files in the current folder can be an engine. It runs in the task's worktree; exit code 0 means it finished. It must not commit: autobots does that after checking the work.

```json
{
  "engines": {
    "order": ["claude", "my-agent", "api"],
    "custom": { "my-agent": { "command": "my-agent", "args": ["--non-interactive"] } }
  }
}
```

A custom engine is added to the end of the order by itself if you do not place it.

## Providers

Providers are OpenAI-compatible chat endpoints. They are tried in priority order (lower first), and a failure moves on to the next one. Built in:

| Id | Provider | Key variable | Notes |
| --- | --- | --- | --- |
| `lmstudio` | [LM Studio](https://lmstudio.ai) on this computer | none | `http://localhost:1234/v1`; uses the loaded model. `LMSTUDIO_BASE_URL`, `LMSTUDIO_MODEL`. |
| `ollama` | [Ollama](https://ollama.com) on this computer | none | `http://localhost:11434/v1`; picks a served model. `OLLAMA_BASE_URL`, `OLLAMA_MODEL`. |
| `llamacpp` | a llama.cpp server on this computer | none | `http://localhost:8080/v1`. `LLAMACPP_BASE_URL`, `LLAMACPP_MODEL`. |
| `bionic`, `lmlink` | a local model server | none | See [above](#lmlink-and-bionic-local-models). |
| `ollama` | [Ollama](https://ollama.com) on this computer | none | `http://localhost:11434/v1`; uses the loaded model. `OLLAMA_BASE_URL`, `OLLAMA_MODEL`. |
| `groq` | [Groq](https://console.groq.com/keys) | `GROQ_API_KEY` | free tier |
| `cerebras` | [Cerebras](https://cloud.cerebras.ai) | `CEREBRAS_API_KEY` | free tier |
| `sambanova` | [SambaNova](https://cloud.sambanova.ai/apis) | `SAMBANOVA_API_KEY` | free tier |
| `nvidia` | [NVIDIA NIM](https://build.nvidia.com/settings/api-keys) | `NVIDIA_API_KEY` | free with the Developer Program |
| `gemini` | [Google Gemini](https://aistudio.google.com/apikey) (Google AI Studio key) | `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) | free tier on some models |
| `mistral` | [Mistral](https://console.mistral.ai/api-keys) | `MISTRAL_API_KEY` | free experiment tier |
| `zai` | [Z.ai](https://z.ai/manage-apikey/apikey-list) | `ZAI_API_KEY` | free flash model |
| `openrouter` | [OpenRouter](https://openrouter.ai/keys) | `OPENROUTER_API_KEY` | `:free` models |
| `cloudflare` | [Cloudflare Workers AI](https://dash.cloudflare.com/profile/api-tokens) | `CLOUDFLARE_AI_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | free daily allowance |
| `ollamacloud` | [Ollama Cloud](https://ollama.com/settings/keys) | `OLLAMA_API_KEY` | free plan allowance; models hosted at ollama.com, no local Ollama needed |
| `modelscope` | [ModelScope](https://modelscope.ai) | `MODELSCOPE_API_KEY` | free daily credits. A modelscope.cn account: set `MODELSCOPE_BASE_URL=https://api-inference.modelscope.cn/v1`. |
| `siliconflow` | [SiliconFlow](https://cloud.siliconflow.cn/account/ak) | `SILICONFLOW_API_KEY` | a few free small models. A siliconflow.com account: set `SILICONFLOW_BASE_URL=https://api.siliconflow.com/v1`. |
| `requesty` | [Requesty](https://app.requesty.ai/api-keys) | `REQUESTY_API_KEY` | free models, 200 requests a day shared |
| `meganova` | [MegaNova](https://console.meganova.ai/apiKeys) | `MEGANOVA_API_KEY` | free models on the free tier |
| `pollinations` | [Pollinations](https://enter.pollinations.ai) | `POLLINATIONS_API_KEY` | free pollen grant, then pay as you go |
| `vercel` | [Vercel AI Gateway](https://vercel.com/dashboard/ai-gateway) | `AI_GATEWAY_API_KEY` | monthly credit |
| `deepseek` | [DeepSeek](https://platform.deepseek.com/api_keys) | `DEEPSEEK_API_KEY` | paid, cheap |
| `huggingface` | [Hugging Face](https://huggingface.co/settings/tokens) | `HF_TOKEN` | pay as you go |
| `llm7` | [LLM7](https://token.llm7.io) | none | anonymous; reliability varies |

The model each one uses can be changed on the **Providers** tab. Turn a provider off with `disabledProviders`.

### Giving a provider its key

The easiest way is the **Setup** or **Providers** tab: paste the key, and it is saved and tested. Keys are looked up in this order:

1. Environment variables, including a `.env` file in the autobots folder:

   ```sh
   GROQ_API_KEY=gsk_...
   GEMINI_API_KEY=...
   ```

2. `data/keys.json`:

   ```json
   {
     "groq": { "vars": { "GROQ_API_KEY": "gsk_..." } },
     "cloudflare": { "vars": { "CLOUDFLARE_AI_TOKEN": "...", "CLOUDFLARE_ACCOUNT_ID": "..." } }
   }
   ```

A provider is usable when all of its variables are set. To import many keys at once from a JSON file shaped like `keys.json`:

```sh
node scripts/import-keys.mjs path/to/keys.json
```

It merges into `data/keys.json`, keeps what is there, and never prints a key.

### When a provider fails

Every failure is sorted into a kind, and the provider is set aside for a while:

| Kind | Cause | Set aside for |
| --- | --- | --- |
| `auth` | 401/403: the key is wrong or revoked | 6 hours |
| `quota` | 402, or a 429 about quota, credits or billing | 1 hour |
| `rate_limit` | 429 | 10 minutes |
| `timeout` | 408, or no answer within 120 s | 2 minutes |
| `network` | the connection failed | 2 minutes |
| `server` | 5xx, or a reply that could not be read | 2 minutes |
| `bad_request` | another 4xx: usually a wrong model id | 30 minutes |

A `Retry-After` header overrides the wait, up to 6 hours.

### Writing a provider plugin

Any OpenAI-compatible endpoint can be added without changing autobots. Put a `.js`, `.mjs` or `.ts` file in `data/plugins/`; its default export is one plugin or an array of them:

```js
// data/plugins/together.mjs
export default {
  id: 'together',                       // lowercase: a-z 0-9 _ -
  name: 'Together AI',
  vars: ['TOGETHER_API_KEY'],           // the first one is sent as the bearer token
  baseUrl: 'https://api.together.xyz/v1', // {VAR} placeholders are filled from vars
  model: 'Qwen/Qwen2.5-Coder-32B-Instruct',
  priority: 30,                         // optional, default 50; lower is tried first
  limits: 'paid',                       // optional, shown in the dashboard
  signup: 'https://api.together.xyz/settings/api-keys', // optional
};
```

Optional fields: `keyless`, `urlVar` and `modelVar` (variables that override the URL or model), `autoModel` (ask the server which model is loaded), `fallbackModels`, `pingPath`, `extraBody`, `headers`. A plugin with a built-in's `id` replaces it. A plugin that fails to load is reported by `npm run doctor` and on the dashboard; nothing else stops.

## Usage limits and spend caps

The **Providers** tab shows the subscription accounts behind the engines and how much of each usage window is used (for example Claude's 5-hour and 7-day windows), refreshed every 5 minutes.

| Account | Where autobots reads it |
| --- | --- |
| Claude | The sign-in the `claude` CLI saved, plus any account added with **Add account** (or `node src/cli.ts signin claude`). |
| ChatGPT (Codex) | The sign-in the `codex` CLI saved, plus any account added with **Add account** (or `node src/cli.ts signin codex`). |
| Cursor | A cookie pasted into **Add account**, or `CURSOR_COOKIE`. |
| Anything else | Numbers you enter in `data/manual.json`. |

autobots only reads a CLI's sign-in; it never refreshes it, so your CLI keeps working as before.

**At 100%** of a window on every account behind an engine, that engine is paused until the window resets, and tasks go to the next engine. At 90% or more it only runs when no other engine is free.

**Monthly caps.** *Set a cap* on the **Providers** tab writes `data/limits.json`:

```json
{ "monthlyUsd": { "total": 100, "claude": 50, "codex": 30 }, "warnPercent": 80 }
```

A reached cap pauses the engines it covers until the first of next month. Spend comes from accounts that report it (today, `spendUsd` in `data/manual.json`); a cap with no figure never blocks work. Free engines (`api`, `bionic`, `lmlink`) are never capped.

### The Subscriptions tab

The **Subscriptions** tab puts every Claude, Codex (ChatGPT), Cursor and Antigravity subscription on one page: how much of its cycle is left on each, how fast it is going, and when it runs out at that pace. Each subscription is judged by its main window: the 7-day week for Claude, the weekly window for Codex, the billing cycle (a month) for Cursor, and for Antigravity its most used weekly quota (Gemini, or Claude and GPT), read from the Antigravity app while it is open (or from a `data/manual.json` entry). With more than one provider, the cards are grouped by provider and the hero shows a chip per provider.

- **List the accounts you pay for** with *Edit list*, one box per provider (saved in `data/subscriptions.json`). A listed account that autobots has no sign-in for shows as a gap with a *Sign in* button, never as 0% used, and is left out of the totals. Signed-in accounts you did not list still show. An Antigravity account is matched to the Google account signed in to the app; if the app does not say which, it fills the first listed Antigravity account.
- **The ring** is what is left across all of them (the average of each one's main window, each over its own cycle). The tick on it is where an even pace would leave you now.
- **Using** is a rate in percent per day: the slope of the last 24 hours of readings once there are a few hours of them, otherwise the average since that account's cycle started. **Runs out** projects that rate forward. Both are estimates and say so.
- **First runs out / All run out** step every account forward at its own rate, refilling each at its reset, up to the last of the current resets.

**Usage emails** go to the one address you set under *Email settings*, and nowhere else:

| Email | When |
| --- | --- |
| "Slow down: you've used 52% of all your subscriptions" | All subscriptions together cross a threshold (50%, 75%, 90% by default). Once per threshold; it re-arms when use drops 10 points below it. |
| One account runs out, or is on pace to run out within 2 days before it resets | Once per account per cycle (turn off with *Also tell me…*). |
| Every subscription used up | Once, until one refills. |
| Daily or weekly update | At the hour you pick (weekly is Mondays). |

autobots sends them itself over SMTP: set a server under *Email settings* (*Use Gmail* fills in Gmail's; Gmail needs an [app password](https://myaccount.google.com/apppasswords)), or set `AUTOBOTS_SMTP_URL`. *Send test email* sends the update right away. What was sent is kept in `data/usage-mail.json`, so a restart sends nothing twice.

## MCP servers

Claude Code and Codex get autobots' code search tools through an MCP server autobots starts for them (`node src/cli.ts mcp`). Add your own servers and they are handed over too:

```json
{
  "mcpServers": {
    "postgres": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-postgres", "postgresql://localhost/dev"] }
  }
}
```
