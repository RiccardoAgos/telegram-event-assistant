import pg from "pg";
import { config } from "../config/env.js";

const { Client } = pg;

type IncomingMessage = {
  groupId: string;
  sourceMessageId: string;
  senderId: string;
  text: string;
  sentAt: Date;
  senderName?: string;
};

type SaveMessageResult = "saved" | "duplicate" | "outside_session";

export async function saveMessage(
  message: IncomingMessage
): Promise<SaveMessageResult> {
  if (
    !message.groupId.trim() ||
    !message.sourceMessageId.trim() ||
    !message.senderId.trim() ||
    !message.text.trim() ||
    !Number.isFinite(message.sentAt.getTime())
  ) {
    throw new Error("Messaggio incompleto o data non valida.");
  }

  const client = new Client({
    connectionString: config.databaseUrl,
  });

  try {
    await client.connect();
    await client.query("BEGIN");

    try {
      const sessionResult = await client.query<{ id: string }>(
        `
          SELECT id
          FROM sessions
          WHERE group_id = $1
            AND status = 'active'
            AND expires_at > CURRENT_TIMESTAMP
            AND date_trunc('second', started_at) <= $2
            AND expires_at > $2
          FOR UPDATE
        `,
        [message.groupId, message.sentAt]
      );

      const session = sessionResult.rows[0];

      if (!session) {
        await client.query("COMMIT");
        return "outside_session";
      }

      const insertResult = await client.query<{ id: string }>(
        `
          INSERT INTO messages (
            session_id,
            source_message_id,
            sender_id,
            sender_name,
            text,
            sent_at
          )
          VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT (session_id, source_message_id) DO NOTHING
          RETURNING id
        `,
        [
          session.id,
          message.sourceMessageId,
          message.senderId,
          message.senderName?.trim() || null,
          message.text,
          message.sentAt,
        ]
      );

      await client.query("COMMIT");

      return insertResult.rows.length > 0 ? "saved" : "duplicate";
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  } finally {
    await client.end();
  }
}

type SessionMessage = {
  source_message_id: string;
  sender_id: string;
  text: string;
  sent_at: Date;
  sender_name: string | null;
};

export async function getSessionMessages(
  groupId: string,
  sessionId: string
): Promise<SessionMessage[]> {
  if (!groupId.trim() || !sessionId.trim()) {
    throw new Error("Gruppo e sessione sono obbligatori.");
  }

  const client = new Client({
    connectionString: config.databaseUrl,
  });

  try {
    await client.connect();

    const result = await client.query<SessionMessage>(
      `
          SELECT
            m.source_message_id,
            m.sender_id,
             m.sender_name,
            m.text,
            m.sent_at
          FROM messages m
          JOIN sessions s ON s.id = m.session_id
          WHERE s.group_id = $1
            AND s.id = $2
            AND s.status = 'active'
            AND s.expires_at > CURRENT_TIMESTAMP
          ORDER BY m.sent_at ASC, m.id ASC
        `,
      [groupId, sessionId]
    );

    return result.rows;
  } finally {
    await client.end();
  }
}
