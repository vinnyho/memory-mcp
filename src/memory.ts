import Anthropic from "@anthropic-ai/sdk";
import { vectorSearch } from "./db.js";
import type { MemoryStore } from "./db.js";
import type {
  ConflictChecker,
  ConflictCheckResult,
  Embedder,
  Memory,
  NewMemoryInput,
  StoreMemoryResult,
} from "./types.js";

const CONFLICT_DETECTION_PROMPT = `You are comparing two statements about a software project to determine if they contradict each other.

Statement A (older): "{statementA}"
Statement B (newer): "{statementB}"

Do these statements contradict each other? A contradiction means one statement makes the other false or outdated.

Examples of contradictions:
- "Using Postgres for storage" vs "Switched to SQLite for storage" -> YES
- "Building in Python" vs "Rewrote in Go" -> YES
- "Currently working on authentication" vs "Authentication is complete" -> YES

Examples of non-contradictions:
- "Using Postgres" vs "Added Redis for caching" -> NO (both can be true)
- "Working on feature A" vs "Also working on feature B" -> NO
- "Using Go" vs "Using TypeScript for the frontend" -> NO
- "Using Redis for queues" vs "Considering RabbitMQ as a replacement" -> NO (considering or evaluating is not a decision; the old fact still holds)
- "Timeout is 30 seconds" vs "The 30 second timeout applies per request" -> NO (a refinement or clarification that keeps the same value is not a contradiction)

Answer with EXACTLY:
CONFLICT: YES or NO
REASON: one sentence explaining why`;

function buildConflictPrompt(statementA: string, statementB: string): string {
  return CONFLICT_DETECTION_PROMPT.replace("{statementA}", statementA).replace(
    "{statementB}",
    statementB,
  );
}

export function parseConflictResponse(text: string): ConflictCheckResult {
  const conflictMatch = text.match(/CONFLICT:\s*(YES|NO)/i);
  const reasonMatch = text.match(/REASON:\s*(.+)/i);
  return {
    isConflict: conflictMatch?.[1]?.toUpperCase() === "YES",
    reason: reasonMatch?.[1]?.trim() ?? "Unknown",
  };
}

export interface AnthropicCheckerOptions {
  apiKey?: string;
  model?: string;
  maxRetries?: number;
}

export function createAnthropicConflictChecker(
  options: AnthropicCheckerOptions = {},
): ConflictChecker {
  const client = new Anthropic({
    ...(options.apiKey ? { apiKey: options.apiKey } : {}),
    maxRetries: options.maxRetries ?? 2,
  });
  const model = options.model ?? "claude-haiku-4-5";

  return async (existing, incoming) => {
    const response = await client.messages.create({
      model,
      max_tokens: 256,
      messages: [
        {
          role: "user",
          content: buildConflictPrompt(existing.content, incoming.content),
        },
      ],
    });
    const text = response.content
      .filter((block) => block.type === "text")
      .map((block) => block.text)
      .join("\n");
    return parseConflictResponse(text);
  };
}

interface DetectedConflict {
  memory: Memory;
  reason: string;
}

async function detectConflicts(
  incoming: { content: string },
  candidates: Memory[],
  checkConflict: ConflictChecker,
): Promise<DetectedConflict[]> {
  const results = await Promise.all(
    candidates.map(async (candidate) => {
      const result = await checkConflict(candidate, incoming);
      return result.isConflict
        ? { memory: candidate, reason: result.reason }
        : null;
    }),
  );
  return results.filter((r): r is DetectedConflict => r !== null);
}

async function invalidateConflicts(
  store: MemoryStore,
  newMemory: Memory,
  conflicts: DetectedConflict[],
): Promise<Array<{ id: string; content: string; reason: string }>> {
  const invalidated: Array<{ id: string; content: string; reason: string }> = [];
  for (const conflict of conflicts) {
    const updated = await store.invalidateMemory(conflict.memory.id, {
      validTo: newMemory.validFrom,
      supersededBy: newMemory.id,
      reason: conflict.reason,
    });
    if (updated) {
      await store.addRelationship(newMemory.id, conflict.memory.id, "supersedes");
      invalidated.push({
        id: conflict.memory.id,
        content: conflict.memory.content,
        reason: conflict.reason,
      });
    }
  }
  return invalidated;
}

export interface IngestionDeps {
  store: MemoryStore;
  embed: Embedder;
  checkConflict: ConflictChecker;
  similarityThreshold: number;
  maxCandidates: number;
}

export async function storeMemory(
  deps: IngestionDeps,
  input: NewMemoryInput,
): Promise<StoreMemoryResult> {
  const embedding = await deps.embed(input.content);

  const candidates = await vectorSearch(deps.store.pool, embedding, {
    projectId: input.projectId,
    limit: deps.maxCandidates,
    minSimilarity: deps.similarityThreshold,
    activeOnly: true,
  });

  const conflicts = await detectConflicts(
    { content: input.content },
    candidates,
    deps.checkConflict,
  );

  const memory = await deps.store.insertMemory({ ...input, embedding });
  const invalidated = await invalidateConflicts(deps.store, memory, conflicts);

  return { memory, invalidated };
}
