CREATE EXTENSION IF NOT EXISTS vector;

-- Main memory store with bi-temporal columns
CREATE TABLE memories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

    -- Content
    content TEXT NOT NULL,
    memory_type VARCHAR(50) NOT NULL,  -- 'architectural_decision', 'tech_stack',
                                       -- 'bug_fix', 'current_task', 'code_context',
                                       -- 'project_goal', 'decision_rationale'
    project_id VARCHAR(100),
    file_path VARCHAR(500),            -- specific file if relevant
    function_name VARCHAR(200),        -- specific function if relevant

    -- Embedding for vector search
    embedding vector(1536),

    -- Full-text search column (generated, always in sync with content)
    content_tsv tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED,

    -- Bi-temporal columns
    valid_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    valid_to TIMESTAMPTZ,              -- NULL = currently active

    -- Conflict tracking
    superseded_by UUID REFERENCES memories(id),
    invalidation_reason TEXT,

    -- Provenance
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    source VARCHAR(50)                 -- 'conversation', 'manual'
);

-- Partial index: fast "what's true now" queries (only indexes active rows)
CREATE INDEX idx_memories_active
    ON memories(project_id, valid_from)
    WHERE valid_to IS NULL;

-- Point-in-time queries
CREATE INDEX idx_memories_temporal
    ON memories(project_id, valid_from, valid_to);

-- Vector similarity (HNSW: better recall than ivfflat, no list tuning,
-- works well on small/growing datasets)
CREATE INDEX idx_memories_embedding
    ON memories USING hnsw (embedding vector_cosine_ops);

-- Keyword search
CREATE INDEX idx_memories_fts
    ON memories USING gin (content_tsv);
