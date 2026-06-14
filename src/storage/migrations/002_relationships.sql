-- Relationships between memories (supersession chains, related facts)
CREATE TABLE memory_relationships (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    from_memory_id UUID REFERENCES memories(id),
    to_memory_id UUID REFERENCES memories(id),
    relationship_type VARCHAR(50),     -- 'supersedes', 'related_to', 'caused_by'
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX idx_relationships_from
    ON memory_relationships(from_memory_id, relationship_type);

CREATE INDEX idx_relationships_to
    ON memory_relationships(to_memory_id, relationship_type);
