# OpenAI-compatible endpoint and request journal

autobots serves an OpenAI-compatible API on your computer. Any tool that speaks the OpenAI chat API can use it.
A request goes to the first provider in autobots' chain that has a key, and falls over to the next one if it fails.
Every request is recorded in a live journal, so you can see what is running, what it cost, and which app sent it.

## Routes

| Route | What it does |
| --- | --- |
| `POST /v1/chat/completions` | Chat completion. Not streamed by default. |
| `GET /v1/models` | Lists the models of providers that have a key and are not turned off. |
| `GET /api/requests` | Snapshot: active requests, recent requests, totals per app for today and this month. |
| `GET /api/requests/stream` | Server-sent events: `snapshot`, `start`, `note`, `done`. |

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
