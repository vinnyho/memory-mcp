CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE memories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    content TEXT NOT NULL,
    memory_type VARCHAR(50) NOT NULL,
    project_id VARCHAR(100),
    file_path VARCHAR(500),
    function_name VARCHAR(200),

    embedding vector(1536),

    content_tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,

    valid_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    valid_to TIMESTAMPTZ,

    superseded_by UUID REFERENCES memories(id),
    invalidation_reason TEXT,

    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    source VARCHAR(50)
);

CREATE INDEX idx_memories_active
    ON memories(project_id, valid_from)
    WHERE valid_to IS NULL;

CREATE INDEX idx_memories_temporal
    ON memories(project_id, valid_from, valid_to);

CREATE INDEX idx_memories_embedding
    ON memories USING hnsw (embedding vector_cosine_ops);

CREATE INDEX idx_memories_fts
    ON memories USING gin (content_tsv);
