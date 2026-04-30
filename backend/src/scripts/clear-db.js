import dotenv from "dotenv";
import { createPgPool } from "../pg-pool.js";

dotenv.config();

async function main() {
  const pool = createPgPool();
  await pool.query(`
    TRUNCATE TABLE
      ai_cache,
      flagged_listings,
      recommendation_signals,
      area_ratings,
      reviews,
      notifications,
      booking_requests,
      property_images,
      properties,
      profiles,
      users
    RESTART IDENTITY CASCADE;
  `);
  await pool.end();
  // eslint-disable-next-line no-console
  console.log("All tables cleared (schema kept).");
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});
