import "dotenv/config";

export interface Config {
  databaseUrl: string;
  openaiApiKey: string | undefined;
  anthropicApiKey: string | undefined;
  conflictSimilarityThreshold: number;
  conflictMaxCandidates: number;
  llmModel: string;
  embeddingModel: string;
  embeddingDimensions: number;
}

function num(value: string | undefined, fallback: number): number {
  const parsed = value === undefined ? NaN : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function loadConfig(): Config {
  return {
    databaseUrl:
      process.env.DATABASE_URL ??
      "postgresql://memory:memory@localhost:5433/memory_mcp",
    openaiApiKey: process.env.OPENAI_API_KEY,
    anthropicApiKey: process.env.ANTHROPIC_API_KEY,
    // Measured on text-embedding-3-small: true contradiction pairs score
    // 0.50-0.82 cosine similarity (median 0.70), so 0.75 misses most of them.
    // 0.45 catches all measured conflicts; maxCandidates bounds LLM cost.
    conflictSimilarityThreshold: num(
      process.env.CONFLICT_SIMILARITY_THRESHOLD,
      0.45,
    ),
    conflictMaxCandidates: num(process.env.CONFLICT_MAX_CANDIDATES, 10),
    llmModel: process.env.LLM_MODEL ?? "claude-haiku-4-5",
    embeddingModel: process.env.EMBEDDING_MODEL ?? "text-embedding-3-small",
    embeddingDimensions: num(process.env.EMBEDDING_DIMENSIONS, 1536),
  };
}
