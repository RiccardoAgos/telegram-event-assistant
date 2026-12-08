const databaseUrl = process.env.DATABASE_URL;

if (!databaseUrl) {
  throw new Error("DATABASE_URL non configurata.");
}

const sessionTtlHours = Number(process.env.SESSION_TTL_HOURS);

if (!Number.isInteger(sessionTtlHours) || sessionTtlHours <= 0) {
  throw new Error(
    "SESSION_TTL_HOURS deve essere un numero intero maggiore di zero."
  );
}

export const config = {
  databaseUrl,
  sessionTtlHours,
  sessionTtlSeconds: positiveInteger(
    "SESSION_TTL_SECONDS", sessionTtlHours * 3_600, 2_147_483_647
  ),
  cleanupIntervalSeconds: positiveInteger(
    "CLEANUP_INTERVAL_SECONDS", 60, 2_147_483
  ),
};

function positiveInteger(name: string, fallback: number, maximum: number): number {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isInteger(value) || value <= 0 || value > maximum) {
    throw new Error(`${name} deve essere un intero positivo entro ${maximum}.`);
  }
  return value;
}
