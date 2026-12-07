# OpenAI-compatible endpoint and request journal

autobots serves an OpenAI-compatible API on your computer. Any tool that speaks the OpenAI chat API can use it.
A request goes to the providers that have a key, free ones first and then the cheapest paid one, and falls over to the next one if it fails. See [Routing order](#routing-order).
Every request is recorded in a live journal, so you can see what is running, what it cost, and which app sent it.

## Routes

| Route | What it does |
| --- | --- |
| `POST /v1/chat/completions` | Chat completion. Not streamed by default. |
| `GET /v1/models` | Lists the models of providers that have a key and are not turned off. |
| `GET /api/requests` | Snapshot: active requests, recent requests, totals per app for today and this month. |
| `GET /api/requests/stream` | Server-sent events: `snapshot`, `start`, `note`, `done`. |
| `GET /api/graph` | The map behind the Carte tab: callers, providers, and the traffic between them today. |
| `POST /ai/v1/chat/completions` | Same as `/v1/chat/completions`: the path vvd-ai-proxy used. |
| `POST /ai/v1/images/generations`, `/ai/v1/images/edits` | Image generation and edits, sent to the first provider that can do images (OpenAI first). |
| `/anthropic/*`, `/gemini/*`, `/openai/*` | Passthrough to the Anthropic, Gemini and OpenAI APIs, with the key held by autobots. |
| `GET /health` | Which providers have a key. No secrets. |
| `GET /api/savings?days=30` | Human time saved, estimated by a fast model per answered request (`AUTOBOTS_ESTIMATE=0` turns it off). `AUTOBOTS_HUMAN_RATE_USD` sets the hourly rate (40). |
| `GET /openapi.json`, `GET /docs` | The OpenAPI document and its viewer. |

**Urgency gate.** A gateway call with urgency below `AUTOBOTS_UPGRADE_URGENCY` (100) reaches only local providers (Ollama, bionic, LM Studio). Send `X-VVD-Urgency: 100` (or `"urgency": 100` in the body) to allow cloud providers. `X-VVD-Priority` (lower goes first, default 50) orders calls queued on the same provider. A request that names a provider (`groq`, `groq/<model>`) is a choice, not an escalation, and skips the gate.

**LM Studio.** When the `lms` CLI is installed (default path, or `AUTOBOTS_LMS`), autobots loads the requested model, unloads the other, waits for `AUTOBOTS_MEMORY_MIN_FREE_MB` (4000) of RAM and `AUTOBOTS_VRAM_MIN_FREE_MB` (1500) of VRAM, and unloads after `AUTOBOTS_LMSTUDIO_IDLE_S` (300) seconds. `AUTOBOTS_LMSTUDIO_CONTROL=0` turns it off.

**Anthropic** is a provider of its own (`ANTHROPIC_API_KEY`): its chat is translated, with text and images. Tool calls are not translated, so such a call skips Anthropic.

**Gemini images** go through Imagen (`imagen-4.0-generate-001`), generations only.
| `GET /api/budgets`, `POST /api/budgets/<app>` | Spend limits per app, warn only. Body `{"monthly_usd", "daily_usd"}`; null removes one. |
| `GET /api/credits`, `POST /api/credits/<provider>` | Estimated credit left per provider. Body `{"balance_usd", "warn_usd"}` after a top-up. |
| `GET /api/costs?days=30`, `GET /api/summary?days=1`, `GET /api/apps/<app>/usage?days=7`, `GET /api/audit` | Reports read from the request journal. |

The proxy used PUT for budgets and credits. autobots accepts POST, which does the same.

## Point a tool at it

Use the port the dashboard prints when autobots starts (shown here as `<port>`), and your server token as the key.
If no server token is set, any value works.

### OpenAI Python SDK

```python
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:<port>/v1",
    api_key="<server token>",
    default_headers={"X-VVD-App": "my-script"},
)

reply = client.chat.completions.create(
    model="auto",
    messages=[{"role": "user", "content": "Say hello in one word."}],
)
print(reply.choices[0].message.content)
```

### curl (PowerShell)

```powershell
curl.exe http://localhost:<port>/v1/chat/completions `
  -H "Authorization: Bearer <server token>" `
  -H "Content-Type: application/json" `
  -H "X-VVD-App: my-script" `
  -d '{"model":"auto","messages":[{"role":"user","content":"Say hello in one word."}]}'
```

### List models

```powershell
curl.exe http://localhost:<port>/v1/models -H "Authorization: Bearer <server token>"
```

## Headers

- **Authorization**: `Bearer <server token>` when a server token is set. The `/v1` routes do not need the
  `x-autobots` header that the dashboard API uses.
- **X-VVD-App** (or **X-Autobots-App**): a name for the calling app. It is used to group the Requests tab and
  the totals. If it is missing, the app shows as `?`.
- **Reply headers**: `x-autobots-provider` names the provider that answered, and `x-autobots-request-id` is the
  id you can find in the Requests tab.

## The model field

| Value | What happens |
| --- | --- |
| `auto` or `autobots` | The default chain, with failover. |
| a provider id, e.g. `groq` | That provider only. |
| `groq/<model>` | That provider, with that model. |
| any other name | Passed to each provider in the chain. |

## Streaming

With `"stream": true` the endpoint sends the full answer as server-sent chunks, then `[DONE]`. The answer is
generated completely before the first chunk is sent, so streaming does not make the reply arrive sooner.

## The Requests tab

The dashboard has a **Requests** tab. It shows the requests running now, the recent ones, and the totals per app
for today and this month. It updates live from `/api/requests/stream`. The journal is stored in two files under
your data folder:

- `requests.jsonl`: one line per request.
- `requests-totals.json`: the running totals.

## Routing order

For `auto` (and the default chain), providers are tried in this order:

1. Free providers first (local ones, and any model priced at 0).
2. Then paid providers, cheapest first, by price per million tokens (input + output).
3. Among providers that cost the same, the least busy one goes first, then the priority order in the config.

If a provider fails, the next one in this order takes the request. A model you name explicitly (`groq/<model>`) skips
the ordering and goes to that provider only.

A model with no price counts as free for ordering, so add a price to `pricing.json` if a paid model should rank
behind the free ones.

## The Carte tab

The **Carte** tab draws a map: one node per caller (the app tag) and one per provider, with a line for each pair that
has traffic today. Lines are thicker with more requests, and go red when a provider failed a caller's request and the
call moved on. The top right lists the five providers used most today as chips. A chip, and its provider's node,
blinks each time that provider is used. Costs show in dollars, or "Gratuit" when a provider cost nothing.

Drag nodes to arrange them (the layout is kept on this computer), click a node for its numbers, and use **Reset layout**
to put them back.

## Costs and pricing

Each request's cost is estimated from the price table in `src/pricing.ts`. To change a price, or to add a model that
is not in the table, create `pricing.json` in your data folder. autobots reads it when it starts, so restart
autobots to apply changes. A model with no price counts as cost 0.

## Privacy

Each journal entry keeps a short preview of the prompt and the answer. To stop storing these previews, set the
environment variable and restart autobots:

```powershell
$env:AUTOBOTS_LOG_PROMPTS = "0"
```

## Limits

- Streaming starts only after the full answer is ready.
- There are no image-generation or embeddings routes.
- There are no spending budgets yet. Costs are recorded and shown, but nothing stops a request when a limit is reached.
