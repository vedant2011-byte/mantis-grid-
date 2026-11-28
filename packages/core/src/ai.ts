import { env } from './env.js';

/**
 * Gemini adapter. Every call is provider-independent at the boundary (callers
 * receive validated JSON or an error) so another model can be swapped in.
 * Without a key these helpers throw `AiUnavailableError` and callers must fall
 * back to deterministic behaviour and say so.
 */

export class AiUnavailableError extends Error {
  constructor() {
    super('No AI provider is configured (GEMINI_API_KEY missing).');
  }
}

export type AiUsage = { inputTokens: number; outputTokens: number; model: string };

export type AiResult<T> = { data: T; usage: AiUsage };

function endpoint(model: string) {
  return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
}

async function callGemini(body: Record<string, unknown>, timeoutMs = 25_000) {
  if (!env.geminiApiKey) throw new AiUnavailableError();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${endpoint(env.geminiModel)}?key=${encodeURIComponent(env.geminiApiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(`Gemini HTTP ${response.status}: ${text.slice(0, 300)}`);
    }
    return (await response.json()) as {
      candidates?: { content?: { parts?: { text?: string; functionCall?: { name: string; args: Record<string, unknown> } }[] } }[];
      usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function generateJson<T>(input: {
  system: string;
  prompt: string;
  schemaHint: string;
  temperature?: number;
}): Promise<AiResult<T>> {
  const body = {
    systemInstruction: { parts: [{ text: input.system }] },
    contents: [{ role: 'user', parts: [{ text: `${input.prompt}\n\nRespond with JSON only matching: ${input.schemaHint}` }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      temperature: input.temperature ?? 0.2,
      maxOutputTokens: 2048,
    },
  };
  const response = await callGemini(body);
  const text = response.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  if (!text.trim()) throw new Error('AI returned an empty response');
  let data: T;
  try {
    data = JSON.parse(text) as T;
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start === -1 || end <= start) throw new Error('AI returned non-JSON output');
    data = JSON.parse(text.slice(start, end + 1)) as T;
  }
  return {
    data,
    usage: {
      inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
      model: env.geminiModel,
    },
  };
}

export type GeminiToolDeclaration = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
};

export type GeminiToolTurn = {
  text: string;
  toolCalls: { name: string; args: Record<string, unknown> }[];
  usage: AiUsage;
  rawParts: Record<string, unknown>[];
};

/** One turn of a Gemini tool-calling conversation over an explicit contents array. */
export async function geminiContents(input: {
  system: string;
  contents: { role: 'user' | 'model'; parts: Record<string, unknown>[] }[];
  tools: GeminiToolDeclaration[];
}): Promise<GeminiToolTurn> {
  const body = {
    systemInstruction: { parts: [{ text: input.system }] },
    contents: input.contents,
    tools: [{ functionDeclarations: input.tools }],
    generationConfig: { temperature: 0.3, maxOutputTokens: 2048 },
  };
  const response = await callGemini(body);
  const parts = response.candidates?.[0]?.content?.parts ?? [];
  const text = parts.map((p) => p.text ?? '').join('').trim();
  const toolCalls = parts
    .filter((p): p is { functionCall: { name: string; args: Record<string, unknown> } } => !!p.functionCall)
    .map((p) => ({ name: p.functionCall.name, args: p.functionCall.args ?? {} }));
  return {
    text,
    toolCalls,
    rawParts: parts as unknown as Record<string, unknown>[],
    usage: {
      inputTokens: response.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: response.usageMetadata?.candidatesTokenCount ?? 0,
      model: env.geminiModel,
    },
  };
}
