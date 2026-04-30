import pg from "pg";

/**
 * Build a pg Pool. Use one of:
 *
 * 1) DATABASE_URL — if the password has @ # : or % you must URL-encode them (@ → %40).
 *
 * 2) Split vars (no URL encoding): set PGPASSWORD, PGDATABASE, and optionally
 *    PGUSER, PGHOST, PGPORT. Leave DATABASE_URL unset or empty.
 */
export function createPgPool() {
  const url = process.env.DATABASE_URL?.trim();

  const useSplit =
    !url &&
    process.env.PGPASSWORD !== undefined &&
    String(process.env.PGPASSWORD).length > 0;

  if (useSplit) {
    return new pg.Pool({
      user: process.env.PGUSER || "postgres",
      password: String(process.env.PGPASSWORD),
      host: process.env.PGHOST || "localhost",
      port: Number(process.env.PGPORT || 5432),
      database: process.env.PGDATABASE || "rental_hub",
    });
  }

  if (!url) {
    throw new Error(
      "Database config missing: set DATABASE_URL in backend/.env, or set PGPASSWORD + PGDATABASE " +
        "(and PGUSER if not postgres). If your password contains @, either encode it as %40 in the URL " +
        "or use the split variables and leave DATABASE_URL empty.",
    );
  }

  return new pg.Pool({ connectionString: url });
}
