export type MemoryType =
  | "architectural_decision"
  | "tech_stack"
  | "current_task"
  | "bug_fix"
  | "code_context"
  | "project_goal"
  | "decision_rationale";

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

export interface ScoredMemory extends Memory {
  similarity?: number;
  rank?: number;
}

export interface NewMemoryInput {
  content: string;
  memoryType: MemoryType;
  projectId: string;
  filePath?: string;
  functionName?: string;
  source?: MemorySource;
  validFrom?: Date;
}

export interface ConflictCheckResult {
  isConflict: boolean;
  reason: string;
}

export type ConflictChecker = (
  existing: Memory,
  incoming: { content: string },
) => Promise<ConflictCheckResult>;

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
