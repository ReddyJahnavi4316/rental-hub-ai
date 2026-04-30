import dotenv from "dotenv";
import bcrypt from "bcryptjs";
import { createPgPool } from "../pg-pool.js";

dotenv.config();

const pool = createPgPool();

async function seed() {
  const ownerPass = await bcrypt.hash("owner123", 10);
  const tenantPass = await bcrypt.hash("tenant123", 10);
  const owner = await pool.query(
    `INSERT INTO users (role,name,email,phone,password_hash)
     VALUES ('OWNER','Demo Owner','owner@rentalhub.local','9999999999',$1)
     ON CONFLICT (email) DO UPDATE SET name=EXCLUDED.name
     RETURNING id`,
    [ownerPass],
  );
  const tenant = await pool.query(
    `INSERT INTO users (role,name,email,phone,password_hash)
     VALUES ('TENANT','Demo Tenant','tenant@rentalhub.local','8888888888',$1)
     ON CONFLICT (email) DO UPDATE SET name=EXCLUDED.name
     RETURNING id`,
    [tenantPass],
  );
  await pool.query("INSERT INTO profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [owner.rows[0].id]);
  await pool.query("INSERT INTO profiles (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [tenant.rows[0].id]);
  await pool.query(
    `INSERT INTO properties (owner_id,title,description,location,rent,rooms,amenities,latitude,longitude)
     VALUES ($1,'Sunny 2BHK near Campus','Walkable to college and market.','Miyapur, Hyderabad',18000,2,'["wifi","parking","water"]'::jsonb,17.4948,78.3915)
     ON CONFLICT DO NOTHING`,
    [owner.rows[0].id],
  );
  // eslint-disable-next-line no-console
  console.log("Seed complete. Demo users: owner@rentalhub.local / tenant@rentalhub.local");
  await pool.end();
}

seed().catch((error) => {
  // eslint-disable-next-line no-console
  console.error(error);
  process.exit(1);
});
