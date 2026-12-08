CREATE TABLE group_summaries (
  group_id TEXT PRIMARY KEY,
  source_session_id BIGINT NOT NULL,
  summary JSONB NOT NULL,
  generated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT group_summaries_object_check
    CHECK (jsonb_typeof(summary) = 'object')
);