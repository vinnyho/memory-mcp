import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import type {
  ConflictResolution,
  Memory,
  MemorySource,
  MemoryType,
  NewMemoryInput,
} from "./types.js";

const MIGRATIONS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "migrations",
);

export async function runMigrations(pool: pg.Pool): Promise<string[]> {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);

  const files = (await readdir(MIGRATIONS_DIR))
    .filter((f) => f.endsWith(".sql"))
    .sort();

  const { rows } = await pool.query<{ name: string }>(
    "SELECT name FROM schema_migrations",
  );
  const applied = new Set(rows.map((r) => r.name));

  const newlyApplied: string[] = [];
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await readFile(join(MIGRATIONS_DIR, file), "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [
        file,
      ]);
      await client.query("COMMIT");
      newlyApplied.push(file);
    } catch (err) {
      await client.query("ROLLBACK");
      throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
    } finally {
      client.release();
    }
  }
  return newlyApplied;
}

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

export interface KeywordSearchOptions {
  projectId?: string;
  limit: number;
  activeOnly?: boolean;
}

export async function keywordSearch(
  pool: pg.Pool,
  query: string,
  options: KeywordSearchOptions,
): Promise<import("./types.js").ScoredMemory[]> {
  const { rows } = await pool.query(
    `SELECT *, ts_rank(content_tsv, websearch_to_tsquery('english', $1)) AS rank
     FROM memories
     WHERE content_tsv @@ websearch_to_tsquery('english', $1)
       AND ($2::text IS NULL OR project_id = $2)
       AND (NOT $3::boolean OR valid_to IS NULL)
     ORDER BY rank DESC
     LIMIT $4`,
    [query, options.projectId ?? null, options.activeOnly ?? true, options.limit],
  );
  return rows.map((row) => ({
    ...rowToMemory(row),
    rank: Number(row.rank),
  }));
}

export interface VectorSearchOptions {
  projectId?: string;
  limit: number;
  minSimilarity?: number;
  activeOnly?: boolean;
}

export async function vectorSearch(
  pool: pg.Pool,
  embedding: number[],
  options: VectorSearchOptions,
): Promise<import("./types.js").ScoredMemory[]> {
  const { rows } = await pool.query(
    `SELECT *, 1 - (embedding <=> $1::vector) AS similarity
     FROM memories
     WHERE embedding IS NOT NULL
       AND ($2::text IS NULL OR project_id = $2)
       AND (NOT $3::boolean OR valid_to IS NULL)
       AND ($4::float IS NULL OR 1 - (embedding <=> $1::vector) >= $4)
     ORDER BY embedding <=> $1::vector
     LIMIT $5`,
    [
      toVectorLiteral(embedding),
      options.projectId ?? null,
      options.activeOnly ?? true,
      options.minSimilarity ?? null,
      options.limit,
    ],
  );
  return rows.map((row) => ({
    ...rowToMemory(row),
    similarity: Number(row.similarity),
  }));
}

if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const { loadConfig } = await import("./config.js");
  const config = loadConfig();
  const pool = new pg.Pool({ connectionString: config.databaseUrl });
  try {
    const applied = await runMigrations(pool);
    console.log(
      applied.length > 0
        ? `Applied: ${applied.join(", ")}`
        : "Already up to date.",
    );
  } finally {
    await pool.end();
  }
}
