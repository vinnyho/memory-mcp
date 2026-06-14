export type MemoryType =
  | "architectural_decision" // "Using Go over Python for concurrency"
  | "tech_stack" // "Postgres for storage, Redis for pub/sub"
  | "current_task" // "Currently building the WebSocket ingestion layer"
  | "bug_fix" // "Fixed race condition in detector by using atomic reads"
  | "code_context" // "normalizer.go handles schema conversion"
  | "project_goal" // "Building cross-platform arb detection engine"
  | "decision_rationale"; // "Chose Redis pub/sub because polling hit rate limits"

export const MEMORY_TYPES: readonly MemoryType[] = [
  "architectural_decision",
  "tech_stack",
  "current_task",
  "bug_fix",
  "code_context",
  "project_goal",
  "decision_rationale",
];

export type MemorySource = "conversation" | "manual";

export interface Memory {
  id: string;
  content: string;
  memoryType: MemoryType;
  projectId: string;
  filePath: string | null;
  functionName: string | null;
  embedding: number[] | null;
  validFrom: Date;
  validTo: Date | null;
  supersededBy: string | null;
  invalidationReason: string | null;
  recordedAt: Date;
  source: MemorySource;
}

/** A memory annotated with a retrieval score from one of the search legs. */
export interface ScoredMemory extends Memory {
  /** Cosine similarity from the vector leg (0..1), if applicable. */
  similarity?: number;
  /** ts_rank from the keyword leg, if applicable. */
  rank?: number;
}

export interface NewMemoryInput {
  content: string;
  memoryType: MemoryType;
  projectId: string;
  filePath?: string;
  functionName?: string;
  source?: MemorySource;
  /** Override valid_from (used by tests/evals to build timelines). */
  validFrom?: Date;
}

export interface ConflictCheckResult {
  isConflict: boolean;
  reason: string;
}

/** Checks whether `incoming` contradicts `existing`. */
export type ConflictChecker = (
  existing: Memory,
  incoming: { content: string },
) => Promise<ConflictCheckResult>;

/** Produces an embedding vector for a piece of text. */
export type Embedder = (text: string) => Promise<number[]>;

export interface ConflictResolution {
  oldId: string;
  oldContent: string;
  newId: string;
  newContent: string;
  invalidatedAt: Date;
  reason: string | null;
}

export interface StoreMemoryResult {
  memory: Memory;
  invalidated: Array<{ id: string; content: string; reason: string }>;
}
