import pg from "pg";
import type {
  ConflictResolution,
  Memory,
  MemorySource,
  MemoryType,
  NewMemoryInput,
} from "../memory/types.js";

/** pgvector accepts vectors as '[x,y,z]' literals. */
export function toVectorLiteral(embedding: number[]): string {
  return `[${embedding.join(",")}]`;
}

function parseEmbedding(value: unknown): number[] | null {
  if (value == null) return null;
  if (Array.isArray(value)) return value as number[];
  if (typeof value === "string") return JSON.parse(value) as number[];
  return null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function rowToMemory(row: any): Memory {
  return {
    id: row.id,
    content: row.content,
    memoryType: row.memory_type as MemoryType,
    projectId: row.project_id,
    filePath: row.file_path,
    functionName: row.function_name,
    embedding: parseEmbedding(row.embedding),
    validFrom: new Date(row.valid_from),
    validTo: row.valid_to ? new Date(row.valid_to) : null,
    supersededBy: row.superseded_by,
    invalidationReason: row.invalidation_reason,
    recordedAt: new Date(row.recorded_at),
    source: (row.source ?? "conversation") as MemorySource,
  };
}

export class MemoryStore {
  constructor(readonly pool: pg.Pool) {}

  async insertMemory(
    input: NewMemoryInput & { embedding: number[] | null },
  ): Promise<Memory> {
    const { rows } = await this.pool.query(
      `INSERT INTO memories
         (content, memory_type, project_id, file_path, function_name,
          embedding, valid_from, valid_to, source)
       VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, NOW()), NULL, $8)
       RETURNING *`,
      [
        input.content,
        input.memoryType,
        input.projectId,
        input.filePath ?? null,
        input.functionName ?? null,
        input.embedding ? toVectorLiteral(input.embedding) : null,
        input.validFrom ?? null,
        input.source ?? "conversation",
      ],
    );
    return rowToMemory(rows[0]);
  }

  /** Currently active memories: valid_to IS NULL. */
  async getActiveMemories(projectId: string): Promise<Memory[]> {
    const { rows } = await this.pool.query(
      `SELECT * FROM memories
       WHERE project_id = $1 AND valid_to IS NULL
       ORDER BY valid_from`,
      [projectId],
    );
    return rows.map(rowToMemory);
  }

  async getMemory(id: string): Promise<Memory | null> {
    const { rows } = await this.pool.query(
      "SELECT * FROM memories WHERE id = $1",
      [id],
    );
    return rows.length > 0 ? rowToMemory(rows[0]) : null;
  }

  /**
   * Bi-temporal invalidation: never delete — close the validity interval and
   * record what superseded it and why. Only active memories can be invalidated.
   */
  async invalidateMemory(
    id: string,
    opts: { validTo?: Date; supersededBy?: string; reason?: string },
  ): Promise<Memory | null> {
    const { rows } = await this.pool.query(
      `UPDATE memories
       SET valid_to = COALESCE($2, NOW()),
           superseded_by = $3,
           invalidation_reason = $4
       WHERE id = $1 AND valid_to IS NULL
       RETURNING *`,
      [id, opts.validTo ?? null, opts.supersededBy ?? null, opts.reason ?? null],
    );
    return rows.length > 0 ? rowToMemory(rows[0]) : null;
  }

  /**
   * Point-in-time query: what was valid at `at`?
   * A memory is valid at t when valid_from <= t < valid_to (NULL = open-ended).
   * Optional `query` filters by topic via full-text search.
   */
  async pointInTime(
    projectId: string,
    at: Date,
    query?: string,
  ): Promise<Memory[]> {
    const params: unknown[] = [projectId, at];
    let sql = `
      SELECT * FROM memories
      WHERE project_id = $1
        AND valid_from <= $2
        AND (valid_to IS NULL OR valid_to > $2)`;
    if (query) {
      params.push(query);
      sql += ` AND content_tsv @@ websearch_to_tsquery('english', $3)`;
    }
    sql += " ORDER BY valid_from";
    const { rows } = await this.pool.query(sql, params);
    return rows.map(rowToMemory);
  }

  async addRelationship(
    fromMemoryId: string,
    toMemoryId: string,
    relationshipType: "supersedes" | "related_to" | "caused_by",
  ): Promise<void> {
    await this.pool.query(
      `INSERT INTO memory_relationships (from_memory_id, to_memory_id, relationship_type)
       VALUES ($1, $2, $3)`,
      [fromMemoryId, toMemoryId, relationshipType],
    );
  }

  /**
   * Trace a fact's history: starting from `memoryId`, follow 'supersedes'
   * edges backwards through the relationships table (newest first).
   */
  async getSupersessionChain(memoryId: string): Promise<Memory[]> {
    const { rows } = await this.pool.query(
      `WITH RECURSIVE chain AS (
         SELECT m.*, 0 AS depth
         FROM memories m
         WHERE m.id = $1
         UNION ALL
         SELECT m.*, c.depth + 1
         FROM chain c
         JOIN memory_relationships r
           ON r.from_memory_id = c.id AND r.relationship_type = 'supersedes'
         JOIN memories m ON m.id = r.to_memory_id
       )
       SELECT * FROM chain ORDER BY depth`,
      [memoryId],
    );
    return rows.map(rowToMemory);
  }

  /** All conflict resolutions for a project, newest first. */
  async listConflictsResolved(
    projectId: string,
    since?: Date,
  ): Promise<ConflictResolution[]> {
    const { rows } = await this.pool.query(
      `SELECT old.id AS old_id,
              old.content AS old_content,
              old.valid_to AS invalidated_at,
              old.invalidation_reason AS reason,
              new.id AS new_id,
              new.content AS new_content
       FROM memories old
       JOIN memories new ON old.superseded_by = new.id
       WHERE old.project_id = $1
         AND ($2::timestamptz IS NULL OR old.valid_to >= $2)
       ORDER BY old.valid_to DESC`,
      [projectId, since ?? null],
    );
    return rows.map((r) => ({
      oldId: r.old_id,
      oldContent: r.old_content,
      newId: r.new_id,
      newContent: r.new_content,
      invalidatedAt: new Date(r.invalidated_at),
      reason: r.reason,
    }));
  }
}
