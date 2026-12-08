CREATE TABLE sessions (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  group_id TEXT NOT NULL,
  created_by TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  started_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  expires_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ,

  CONSTRAINT sessions_status_check
    CHECK (status IN ('active', 'closed', 'expired')),

  CONSTRAINT sessions_expiry_check
    CHECK (expires_at > started_at),

  CONSTRAINT sessions_closure_check
    CHECK (
      (status = 'active' AND closed_at IS NULL)
      OR
      (
        status IN ('closed', 'expired')
        AND closed_at IS NOT NULL
        AND closed_at >= started_at
      )
    )
);

CREATE UNIQUE INDEX sessions_one_active_per_group
  ON sessions (group_id)
  WHERE status = 'active';

CREATE TABLE messages (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id BIGINT NOT NULL
    REFERENCES sessions (id) ON DELETE CASCADE,
  source_message_id TEXT NOT NULL,
  sender_id TEXT NOT NULL,
  text TEXT NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL,

  CONSTRAINT messages_source_unique
    UNIQUE (session_id, source_message_id),

  CONSTRAINT messages_text_check
    CHECK (length(trim(text)) > 0)
);

