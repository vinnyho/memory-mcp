#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import pg from "pg";
import { loadConfig } from "./config.js";
import { createOpenAIEmbedder } from "./embeddings.js";
import { createAnthropicConflictChecker } from "./memory.js";
import { createServer } from "./server.js";
import { MemoryStore, runMigrations } from "./db.js";

async function main() {
  const config = loadConfig();

  if (!config.openaiApiKey) {
    console.error("OPENAI_API_KEY is required (embeddings).");
    process.exit(1);
  }
  if (!config.anthropicApiKey) {
    console.error("ANTHROPIC_API_KEY is required (conflict detection).");
    process.exit(1);
  }

  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  await runMigrations(pool);

  const server = createServer({
    pool,
    store: new MemoryStore(pool),
    embed: createOpenAIEmbedder({
      apiKey: config.openaiApiKey,
      model: config.embeddingModel,
      dimensions: config.embeddingDimensions,
    }),
    checkConflict: createAnthropicConflictChecker({
      apiKey: config.anthropicApiKey,
      model: config.llmModel,
    }),
    similarityThreshold: config.conflictSimilarityThreshold,
    maxCandidates: config.conflictMaxCandidates,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("developer-memory MCP server running on stdio");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
