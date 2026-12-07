import type { ChatMessage } from './types.ts';

// Translation between the OpenAI shapes autobots speaks and the native APIs of Anthropic (Messages) and Google Imagen.
// Ported from vvd-ai-proxy (app/providers.py). Pure: no network here.

export interface Translated {
  message: ChatMessage;
  tokensIn?: number;
  tokensOut?: number;
}

/** Why these messages cannot go to the Anthropic Messages API, or null. Tool calls are not translated. */
export function untranslatable(messages: unknown[]): string | null {
  for (const m of messages as { role?: string; content?: unknown; tool_calls?: unknown }[]) {
    if (m.tool_calls || m.role === 'tool') return 'tool calls';
    if (typeof m.content === 'string' || m.content == null) continue;
    if (!Array.isArray(m.content)) return 'content';
    for (const part of m.content as { type?: string; image_url?: { url?: string } }[]) {
      if (part.type === 'text') continue;
      if (part.type === 'image_url' && /^(data:|https:)/.test(part.image_url?.url ?? '')) continue;
      return `content part ${part.type ?? '?'}`;
    }
  }
  return null;
}

type Part = { type?: string; text?: string; image_url?: { url?: string } };

function textOf(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return (content as Part[]).filter((p) => p.type === 'text').map((p) => p.text ?? '').join('\n');
}

function parts(content: unknown): Record<string, unknown>[] {
  if (typeof content === 'string') return content ? [{ type: 'text', text: content }] : [];
  if (!Array.isArray(content)) return [];
  return (content as Part[]).flatMap((p): Record<string, unknown>[] => {
    if (p.type === 'text') return p.text ? [{ type: 'text', text: p.text }] : [];
    const url = p.image_url?.url ?? '';
    const data = /^data:([^;,]+);base64,(.*)$/s.exec(url);
    return [data ? { type: 'image', source: { type: 'base64', media_type: data[1], data: data[2] } } : { type: 'image', source: { type: 'url', url } }];
  });
}

/** OpenAI chat messages -> the body of POST /v1/messages. System text is lifted out, as Anthropic wants it. */
export function toAnthropic(messages: unknown[], model: string, maxTokens = 4096): Record<string, unknown> {
  const system: string[] = [];
  const turns: { role: 'user' | 'assistant'; content: Record<string, unknown>[] }[] = [];
  for (const m of messages as { role?: string; content?: unknown }[]) {
    if (m.role === 'system' || m.role === 'developer') {
      const t = textOf(m.content);
      if (t) system.push(t);
      continue;
    }
    turns.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: parts(m.content) });
  }
  return { model, max_tokens: maxTokens, messages: turns, ...(system.length ? { system: system.join('\n\n') } : {}) };
}

/** The Messages API answer -> an OpenAI-style message and token counts. */
export function fromAnthropic(j: { content?: { type?: string; text?: string }[]; usage?: { input_tokens?: number; output_tokens?: number } }): Translated {
  const text = (j.content ?? []).filter((b) => b.type === 'text').map((b) => b.text ?? '').join('');
  return {
    message: { role: 'assistant', content: text },
    ...(typeof j.usage?.input_tokens === 'number' ? { tokensIn: j.usage.input_tokens } : {}),
    ...(typeof j.usage?.output_tokens === 'number' ? { tokensOut: j.usage.output_tokens } : {}),
  };
}

const IMAGEN_RATIO: Record<string, string> = { '1024x1024': '1:1', '1792x1024': '16:9', '1024x1792': '9:16', '1536x1024': '4:3', '1024x1536': '3:4' };

/** An OpenAI images request -> the body of Imagen's :predict (1 to 4 images). */
export function toImagen(prompt: string, n = 1, size?: string): Record<string, unknown> {
  const ratio = size ? IMAGEN_RATIO[size] : undefined;
  return {
    instances: [{ prompt }],
    parameters: { sampleCount: Math.min(Math.max(Math.trunc(n) || 1, 1), 4), ...(ratio ? { aspectRatio: ratio } : {}) },
  };
}

/** Imagen's answer -> the OpenAI images response. Throws when no image came back (a safety filter, usually). */
export function fromImagen(j: { predictions?: { bytesBase64Encoded?: string; mimeType?: string }[] }): { created: number; data: { b64_json: string; mime_type: string }[] } {
  const data = (j.predictions ?? [])
    .filter((p) => p.bytesBase64Encoded)
    .map((p) => ({ b64_json: p.bytesBase64Encoded!, mime_type: p.mimeType ?? 'image/png' }));
  if (!data.length) throw new Error('no image in the answer (safety filter?)');
  return { created: Math.floor(Date.now() / 1000), data };
}
