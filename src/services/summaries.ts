import pg from "pg";
import { config } from "../config/env.js";

const { Client } = pg;

type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

type Summary = { [key: string]: JsonValue };

export async function saveSummary(
  groupId: string,
  sessionId: string,
  summary: Summary
): Promise<boolean> {
  const client = new Client({
    connectionString: config.databaseUrl,
  });

  try {
    await client.connect();
    await client.query("BEGIN");

    try {
      const session = await client.query(
        `
          SELECT id
          FROM sessions
          WHERE id = $1
            AND group_id = $2
            AND status = 'active'
            AND expires_at > CURRENT_TIMESTAMP
          FOR UPDATE
        `,
        [sessionId, groupId]
      );

      if (session.rows.length === 0) {
        await client.query("COMMIT");
        return false;
      }

      await client.query(
        `
          INSERT INTO group_summaries (
            group_id,
            source_session_id,
            summary
          )
          VALUES ($1, $2, $3::jsonb)
          ON CONFLICT (group_id)
          DO UPDATE SET
            source_session_id = EXCLUDED.source_session_id,
            summary = EXCLUDED.summary,
            generated_at = CURRENT_TIMESTAMP
        `,
        [groupId, sessionId, JSON.stringify(summary)]
      );

      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  } finally {
    await client.end();
  }
}


type SavedSummary = {
  group_id: string;
  source_session_id: string;
  summary: Summary;
  generated_at: Date;
};

export async function getLatestSummary(
  groupId: string
): Promise<SavedSummary | null> {
  if (!groupId.trim()) {
    throw new Error("Il gruppo è obbligatorio.");
  }

  const client = new Client({
    connectionString: config.databaseUrl,
  });

  try {
    await client.connect();

    const result = await client.query<SavedSummary>(
      `
        SELECT
          group_id,
          source_session_id,
          summary,
          generated_at
        FROM group_summaries
        WHERE group_id = $1
      `,
      [groupId]
    );

    return result.rows[0] ?? null;
  } finally {
    await client.end();
  }
}