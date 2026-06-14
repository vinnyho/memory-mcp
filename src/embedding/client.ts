import type { Embedder } from "../memory/types.js";

const OPENAI_EMBEDDINGS_URL = "https://api.openai.com/v1/embeddings";

export interface EmbedderOptions {
  apiKey: string;
  model?: string;
  dimensions?: number;
}

/**
 * OpenAI embeddings client (text-embedding-3-small, 1536 dims by default).
 * A single POST endpoint, called via fetch — no SDK dependency needed.
 */
export function createOpenAIEmbedder(options: EmbedderOptions): Embedder {
  const model = options.model ?? "text-embedding-3-small";
  const dimensions = options.dimensions ?? 1536;

  return async (text: string): Promise<number[]> => {
    const res = await fetch(OPENAI_EMBEDDINGS_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify({ model, input: text, dimensions }),
    });
    if (!res.ok) {
      const body = await res.text();
      throw new Error(`Embedding request failed (${res.status}): ${body}`);
    }
    const data = (await res.json()) as {
      data: Array<{ embedding: number[] }>;
    };
    return data.data[0].embedding;
  };
}
