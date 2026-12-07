// The gateway's OpenAPI document and its page (the Scalar viewer, as vvd-ai-proxy served at /docs). The paths are listed
// here by hand: the gateway's route table mixes strings and patterns, and the document is for people and SDK generators.

const operation = (summary: string, tag: string) => ({ summary, tags: [tag], responses: { '200': { description: 'OK' } } });

export function openapiDocument(version: string): Record<string, unknown> {
  return {
    openapi: '3.0.3',
    info: {
      title: 'autobots gateway',
      version,
      description: 'One OpenAI-compatible endpoint for every local and free or paid AI provider, with failover, the urgency gate and per-app usage. Tag each caller with `X-VVD-App: <name>`. Send `X-VVD-Urgency: 100` to let a request escalate from local models to cloud providers.',
    },
    paths: {
      '/v1/chat/completions': { post: operation('Chat completion (OpenAI format)', 'chat') },
      '/ai/v1/chat/completions': { post: operation('Chat completion, the path vvd-ai-proxy used', 'chat') },
      '/ai/v1/images/generations': { post: operation('Image generation, failing over between image providers', 'images') },
      '/ai/v1/images/edits': { post: operation('Image edits', 'images') },
      '/v1/models': { get: operation('Models of the providers that can answer', 'models') },
      '/openai/{path}': { post: operation('Transparent passthrough to the OpenAI API', 'passthrough') },
      '/anthropic/{path}': { post: operation('Transparent passthrough to the Anthropic API', 'passthrough') },
      '/gemini/{path}': { post: operation('Transparent passthrough to the Gemini API', 'passthrough') },
      '/health': { get: operation('Health: which providers have a key', 'status') },
      '/api/savings': { get: operation('Human time saved (estimated), per app and per day', 'reports') },
      '/api/costs': { get: operation('Costs per day, provider and app', 'reports') },
      '/api/summary': { get: operation('Compact summary for an assistant', 'reports') },
      '/api/audit': { get: operation('Who calls the gateway, and who is not identified', 'reports') },
      '/api/budgets': { get: operation('Spend limits per app (warn only)', 'budgets') },
      '/api/credits': { get: operation('Estimated credit left per provider', 'budgets') },
    },
  };
}

/** The page at /docs: the Scalar API reference, reading /openapi.json. */
export const SCALAR_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>autobots · API</title></head><body>
<script id="api-reference" data-url="/openapi.json"></script>
<script src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.76.0"></script>
</body></html>`;
