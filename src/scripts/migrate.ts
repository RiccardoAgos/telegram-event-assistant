import { readdir, readFile } from "node:fs/promises";
import pg from "pg";

const { Client } = pg;

// Il percorso è relativo al file compilato dist/scripts/migrate.js.
const migrationsDirectory = new URL("../../migrations/", import.meta.url);

async function migrate(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;

  if (!connectionString) {
    throw new Error("DATABASE_URL non configurata.");
  }

  const client = new Client({ connectionString });

  try {
    await client.connect();

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      )
    `);

    const files = (await readdir(migrationsDirectory))
      .filter((name) => /^\d{3}_.+\.sql$/.test(name))
      .sort();

    let appliedCount = 0;

    for (const name of files) {
      await client.query("BEGIN");

      try {
        // Serializza eventuali esecuzioni contemporanee del comando.
        await client.query(
          "LOCK TABLE schema_migrations IN EXCLUSIVE MODE"
        );

        const existing = await client.query(
          "SELECT name FROM schema_migrations WHERE name = $1",
          [name]
        );

        if (existing.rows.length > 0) {
          await client.query("COMMIT");
          console.log(`Già applicata: ${name}`);
          continue;
        }

        const sql = await readFile(
          new URL(name, migrationsDirectory),
          "utf8"
        );

        await client.query(sql);

        await client.query(
          "INSERT INTO schema_migrations (name) VALUES ($1)",
          [name]
        );

        await client.query("COMMIT");
        appliedCount += 1;
        console.log(`Applicata: ${name}`);
      } catch (error) {
        await client.query("ROLLBACK");
        console.error(`Migrazione interrotta: ${name}`);
        throw error;
      }
    }

    console.log(`Migrazioni completate. Nuove: ${appliedCount}`);
  } finally {
    await client.end();
  }
}

migrate().catch(() => {
  console.error(
    "Esecuzione fallita. Controlla connessione e file SQL."
  );
  process.exitCode = 1;
});