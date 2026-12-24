CREATE TABLE IF NOT EXISTS prediction_memory (
    owner_id TEXT NOT NULL,
    thread_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    updated_ms BIGINT NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (owner_id, thread_id)
);
CREATE INDEX IF NOT EXISTS prediction_memory_recent
    ON prediction_memory (owner_id, updated_ms DESC);
