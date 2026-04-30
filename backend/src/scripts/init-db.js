import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { createPgPool } from "../pg-pool.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsDir = path.resolve(__dirname, "..", "..", "..", "db", "migrations");

async function main() {
  const pool = createPgPool();
  const files = (await fs.readdir(migrationsDir))
    .filter((f) => f.endsWith(".sql"))
    .sort();

  for (const file of files) {
    const sql = await fs.readFile(path.join(migrationsDir, file), "utf-8");
    await pool.query(sql);
    // eslint-disable-next-line no-console
    console.log(`  ✓ ${file}`);
  }

  await pool.end();
  // eslint-disable-next-line no-console
  console.log("Database initialized successfully.");
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error("Failed to initialize DB:", error);
  process.exit(1);
});
