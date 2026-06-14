import pg from "pg";
import { keywordSearch, vectorSearch } from "./db.js";
import type { Embedder, Memory, ScoredMemory } from "./types.js";

const RRF_K = 60;
const PER_LEG_LIMIT = 20;

export function reciprocalRankFusion<T extends Memory>(
  resultLists: T[][],
  k: number = RRF_K,
): T[] {
  const byId = new Map<string, T>();
  const scores = new Map<string, number>();

  for (const list of resultLists) {
    list.forEach((memory, rank) => {
      if (!byId.has(memory.id)) byId.set(memory.id, memory);
      scores.set(memory.id, (scores.get(memory.id) ?? 0) + 1 / (k + rank + 1));
    });
  }

  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => byId.get(id)!);
}

export interface RetrievalDeps {
  pool: pg.Pool;
  embed: Embedder;
}

export async function retrieveContext(
  deps: RetrievalDeps,
  query: string,
  projectId: string,
  limit = 10,
): Promise<ScoredMemory[]> {
  const [vectorResults, keywordResults] = await Promise.all([
    deps
      .embed(query)
      .then((embedding) =>
        vectorSearch(deps.pool, embedding, {
          projectId,
          limit: PER_LEG_LIMIT,
          activeOnly: true,
        }),
      ),
    keywordSearch(deps.pool, query, {
      projectId,
      limit: PER_LEG_LIMIT,
      activeOnly: true,
    }),
  ]);

  return reciprocalRankFusion([vectorResults, keywordResults]).slice(0, limit);
}
