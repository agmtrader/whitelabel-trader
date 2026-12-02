import { Pool } from "pg";
import { readFileSync } from "node:fs";
import { rootCertificates } from "node:tls";

export function createDatabasePool(config) {
  const url = new URL(config.connectionString);
  // Keep certificate verification explicit after node-postgres parses the URL.
  for (const key of ["sslmode", "sslcert", "sslkey", "sslrootcert"])
    url.searchParams.delete(key);
  if (url.hostname.endsWith(".pooler.supabase.com") && url.port === "5432")
    url.port = "6543";
  const ssl = { rejectUnauthorized: true };
  if (
    url.hostname.endsWith(".supabase.com") ||
    url.hostname.endsWith(".supabase.co")
  ) {
    ssl.ca = [
      ...rootCertificates,
      readFileSync(
        new URL("./certs/supabase-prod-ca-2021.crt", import.meta.url),
        "utf8",
      ),
    ];
  }
  const pool = new Pool({
    connectionString: url.toString(),
    ssl,
    max: config.max ?? 2,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 5_000,
    idleTimeoutMillis: 10_000,
    allowExitOnIdle: true,
    application_name: config.applicationName ?? "agm-trader-login",
  });
  // Idle connection errors must not disclose database connection details.
  pool.on("error", () => {});
  return pool;
}
