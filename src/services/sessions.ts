import pg from "pg";
import { config } from "../config/env.js";

const { Client } = pg;

type Session = {
  id: string;
  group_id: string;
  created_by: string;
  title: string;
  status: "active" | "closed" | "expired";
  started_at: Date;
  expires_at: Date;
  closed_at: Date | null;
};


//Per aprire una sessione
export async function openSession(
  groupId: string,
  createdBy: string,
  title: string
): Promise<Session> {
  if (!groupId.trim() || !createdBy.trim()) {
    throw new Error("Gruppo e autore sono obbligatori.");
  }

  if (typeof title !== "string" || !title.trim()) {
    throw new Error("Il titolo dell'evento è obbligatorio.");
  }

  const client = new Client({
    connectionString: config.databaseUrl,
  });

  try {
    await client.connect();
    await client.query("BEGIN");

    try {
      // Esegue in sequenza aperture contemporanee dello stesso gruppo.
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtext($1)::bigint)",
        [groupId]
      );

      // I messaggi vengono eliminati tramite ON DELETE CASCADE.
      await client.query(
        "DELETE FROM sessions WHERE group_id = $1",
        [groupId]
      );

      await client.query(
        "DELETE FROM group_summaries WHERE group_id = $1",
        [groupId]
      );

      const result = await client.query<Session>(
        `
          INSERT INTO sessions (
            group_id,
            created_by,
            title,
            expires_at
          )
          VALUES (
            $1,
            $2,
            $3,
            CURRENT_TIMESTAMP + $4::integer * INTERVAL '1 second'
          )
          RETURNING
            id, group_id, created_by, title, status,
            started_at, expires_at, closed_at
        `,
        [groupId, createdBy, title.trim(), config.sessionTtlSeconds]
      );

      const session = result.rows[0];

      if (!session) {
        throw new Error("La creazione non ha restituito una sessione.");
      }

      await client.query("COMMIT");
      return session;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  } finally {
    await client.end();
  }
}

//per vedere se un messaggio può essere "raccolto"
export async function getActiveSession(
  groupId: string
): Promise<Session | null> {
  if (!groupId.trim()) {
    throw new Error("Il gruppo è obbligatorio.");
  }

  const client = new Client({
    connectionString: config.databaseUrl,
  });

  try {
    await client.connect();

    const result = await client.query<Session>(
      `
        SELECT
          id, group_id, created_by, title, status,
          started_at, expires_at, closed_at
        FROM sessions
        WHERE group_id = $1
          AND status = 'active'
          AND expires_at > CURRENT_TIMESTAMP
      `,
      [groupId]
    );

    return result.rows[0] ?? null;
  } finally {
    await client.end();
  }
}


//per eliminare la sessione scaduta
export async function expireSessions(): Promise<{
  deletedSessions: number;
}> {
  const client = new Client({
    connectionString: config.databaseUrl,
  });

  try {
    await client.connect();

    const result = await client.query(
      `
        DELETE FROM sessions
        WHERE expires_at <= CURRENT_TIMESTAMP
        RETURNING id
      `
    );

    return {
      deletedSessions: result.rowCount ?? 0,
    };
  } finally {
    await client.end();
  }
}
