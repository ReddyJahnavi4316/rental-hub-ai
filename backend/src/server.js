import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import bcrypt from "bcryptjs";
import cors from "cors";
import dotenv from "dotenv";
import express from "express";
import { imageHash } from "image-hash";
import jwt from "jsonwebtoken";
import multer from "multer";
import { OpenAI } from "openai";
import { createPgPool } from "./pg-pool.js";
import helmet from "helmet";
import morgan from "morgan";
import { z } from "zod";

dotenv.config();
const app = express();
const PORT = Number(process.env.PORT || 4000);
const pool = createPgPool();
const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const uploadsDir = path.resolve(__dirname, "..", "..", "uploads");

if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

app.use(cors());
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(express.json({ limit: "5mb" }));
app.use(morgan("dev"));
app.use("/uploads", express.static(uploadsDir));

const upload = multer({ dest: uploadsDir });

function signToken(user) {
  return jwt.sign({ id: user.id, role: user.role, email: user.email }, process.env.JWT_SECRET, { expiresIn: "7d" });
}

function auth(requiredRole) {
  return (req, res, next) => {
    const authHeader = req.headers.authorization || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!token) return res.status(401).json({ error: "Unauthorized" });
    try {
      const payload = jwt.verify(token, process.env.JWT_SECRET);
      if (requiredRole && payload.role !== requiredRole) return res.status(403).json({ error: "Forbidden" });
      req.user = payload;
      return next();
    } catch {
      return res.status(401).json({ error: "Invalid token" });
    }
  };
}

async function addNotification(userId, type, payload) {
  await pool.query(
    "INSERT INTO notifications (user_id, type, payload) VALUES ($1,$2,$3)",
    [userId, type, JSON.stringify(payload || {})],
  );
}

async function getCache(cacheKey) {
  const result = await pool.query(
    "SELECT response FROM ai_cache WHERE cache_key=$1 AND expires_at > NOW() LIMIT 1",
    [cacheKey],
  );
  return result.rows[0]?.response ?? null;
}

async function setCache(cacheKey, feature, response, ttlSec) {
  await pool.query(
    `INSERT INTO ai_cache (cache_key, feature, response, expires_at)
     VALUES ($1,$2,$3, NOW() + ($4 || ' seconds')::interval)
     ON CONFLICT (cache_key) DO UPDATE SET response=EXCLUDED.response, expires_at=EXCLUDED.expires_at`,
    [cacheKey, feature, JSON.stringify(response), String(ttlSec)],
  );
}

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function phashFile(filePath) {
  return new Promise((resolve, reject) => {
    imageHash(filePath, 16, true, (error, data) => {
      if (error) reject(error);
      else resolve(data);
    });
  });
}

function hammingDistance(a, b) {
  if (!a || !b || a.length !== b.length) return 999;
  let d = 0;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) d += 1;
  return d;
}

function fileToDataUrl(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
  const b64 = fs.readFileSync(filePath).toString("base64");
  return `data:${mime};base64,${b64}`;
}

async function verifyDuplicateWithApi(fileAPath, fileBPath, metadataHash) {
  const key = `fr11:${metadataHash}`;
  const cached = await getCache(key);
  if (cached) return { ...cached, source: "cache" };
  try {
    const fastModel = process.env.OPENAI_VISION_MODEL || "gpt-4.1-mini";
    const accurateModel = process.env.OPENAI_VISION_MODEL_ACCURATE || "gpt-4o";
    const escalateBelow = Number(process.env.DUPLICATE_CHECK_ESCALATE_CONFIDENCE || 0.7);

    const prompt =
      "Return strict JSON: {isDuplicate:boolean, confidence:number, reason:string}. Are these property images showing the same listing?";

    async function callVision(model) {
      const response = await openai.responses.create({
        model,
        input: [
          {
            role: "user",
            content: [
              { type: "input_text", text: prompt },
              { type: "input_image", image_url: fileToDataUrl(fileAPath) },
              { type: "input_image", image_url: fileToDataUrl(fileBPath) },
            ],
          },
        ],
      });

      const raw = response.output_text || '{"isDuplicate":false,"confidence":0.5,"reason":"undetermined"}';
      const parsed = JSON.parse(raw.replace(/```json|```/g, "").trim());
      return {
        isDuplicate: Boolean(parsed.isDuplicate),
        confidence: Number(parsed.confidence || 0),
        reason: String(parsed.reason || "vision-check"),
        source: "api",
      };
    }

    const fast = await callVision(fastModel);
    if (fast.confidence >= escalateBelow) {
      const result = { ...fast, source: "api-fast" };
      await setCache(key, "FR11", result, Number(process.env.DUPLICATE_CHECK_CACHE_TTL_SECONDS || 86400));
      return result;
    }

    const accurate = await callVision(accurateModel);
    const result = { ...accurate, source: "api-accurate" };
    if (result.confidence < escalateBelow) result.reason = "needs_review";
    await setCache(key, "FR11", result, Number(process.env.DUPLICATE_CHECK_CACHE_TTL_SECONDS || 86400));
    return result;
  } catch {
    return { isDuplicate: false, confidence: 0, reason: "needs_review", source: "fallback" };
  }
}

app.get("/health", async (_req, res) => {
  await pool.query("SELECT 1");
  res.json({ ok: true });
});

const registerSchema = z.object({
  role: z.enum(["TENANT", "OWNER"]),
  name: z.string().min(2),
  email: z.string().email(),
  phone: z.string().min(7),
  password: z.string().min(6),
});

app.post("/auth/register", async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const { role, name, email, phone, password } = parsed.data;
  const hash = await bcrypt.hash(password, 10);
  try {
    const result = await pool.query(
      "INSERT INTO users (role,name,email,phone,password_hash) VALUES ($1,$2,$3,$4,$5) RETURNING id,role,name,email,phone",
      [role, name, email, phone, hash],
    );
    await pool.query("INSERT INTO profiles (user_id) VALUES ($1)", [result.rows[0].id]);
    res.status(201).json({ user: result.rows[0], token: signToken(result.rows[0]) });
  } catch (error) {
    if (String(error).includes("users_email_key")) return res.status(409).json({ error: "Email exists" });
    return res.status(500).json({ error: "Registration failed" });
  }
});

app.post("/auth/login", async (req, res) => {
  const { email, password } = req.body;
  const result = await pool.query("SELECT * FROM users WHERE email=$1 LIMIT 1", [email]);
  const user = result.rows[0];
  if (!user) return res.status(401).json({ error: "Invalid credentials" });
  const ok = await bcrypt.compare(password, user.password_hash);
  if (!ok) return res.status(401).json({ error: "Invalid credentials" });
  res.json({
    user: { id: user.id, role: user.role, name: user.name, email: user.email, phone: user.phone },
    token: signToken(user),
  });
});

app.get("/me", auth(), async (req, res) => {
  const profile = await pool.query(
    `SELECT u.id, u.role, u.name, u.email, u.phone, p.avatar_url, p.bio
     FROM users u LEFT JOIN profiles p ON p.user_id=u.id WHERE u.id=$1`,
    [req.user.id],
  );
  const stats = await pool.query(
    `SELECT ROUND(AVG(rating)::numeric, 2) AS avg_rating, COUNT(*)::int AS cnt
     FROM reviews WHERE to_user_id = $1`,
    [req.user.id],
  );
  const received = await pool.query(
    `SELECT r.id, r.rating, r.text, r.sentiment_label, r.sentiment_score, r.created_at,
            u.name AS reviewer_name, u.role AS reviewer_role, p.title AS property_title
     FROM reviews r
     JOIN users u ON u.id = r.from_user_id
     LEFT JOIN properties p ON p.id = r.property_id
     WHERE r.to_user_id = $1
     ORDER BY r.created_at DESC
     LIMIT 30`,
    [req.user.id],
  );
  const row = profile.rows[0];
  const s = stats.rows[0];
  const cnt = Number(s.cnt || 0);
  res.json({
    ...row,
    reviewStats: { avgRating: cnt > 0 ? Number(s.avg_rating) : null, count: cnt },
    reviewsReceived: received.rows,
  });
});

app.put("/me", auth(), async (req, res) => {
  const { name, phone, avatar_url, bio } = req.body;
  await pool.query("UPDATE users SET name=COALESCE($2,name), phone=COALESCE($3,phone) WHERE id=$1", [req.user.id, name, phone]);
  await pool.query(
    "UPDATE profiles SET avatar_url=COALESCE($2,avatar_url), bio=COALESCE($3,bio) WHERE user_id=$1",
    [req.user.id, avatar_url, bio],
  );
  res.json({ ok: true });
});

app.post("/properties", auth("OWNER"), async (req, res) => {
  const { title, description, location, address, rent, rooms, amenities = [] } = req.body;
  const result = await pool.query(
    `INSERT INTO properties (owner_id,title,description,location,address,rent,rooms,amenities)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [req.user.id, title, description, location, address || null, rent, rooms, JSON.stringify(amenities)],
  );
  res.status(201).json(result.rows[0]);
});

app.get("/my-properties", auth("OWNER"), async (req, res) => {
  const result = await pool.query(
    "SELECT * FROM properties WHERE owner_id=$1 ORDER BY created_at DESC",
    [req.user.id],
  );
  res.json(result.rows);
});

app.get("/properties", async (req, res) => {
  const { location, minRent, maxRent, rooms, amenity } = req.query;
  const filters = ["p.status='ACTIVE'"];
  const params = [];
  if (location) { params.push(`%${location}%`); filters.push(`p.location ILIKE $${params.length}`); }
  if (minRent) { params.push(minRent); filters.push(`p.rent >= $${params.length}`); }
  if (maxRent) { params.push(maxRent); filters.push(`p.rent <= $${params.length}`); }
  if (rooms) { params.push(rooms); filters.push(`p.rooms = $${params.length}`); }
  if (amenity) { params.push(amenity); filters.push(`p.amenities ? $${params.length}`); }
  const sql = `SELECT p.*,
                      COALESCE(fl.flag_count, 0)::int AS flag_count,
                      fl.max_score AS flag_max_score,
                      fl.latest_reason AS flag_latest_reason,
                      fl.latest_source AS flag_latest_source
               FROM properties p
               LEFT JOIN LATERAL (
                 SELECT COUNT(*) AS flag_count,
                        MAX(score) AS max_score,
                        (ARRAY_AGG(reason ORDER BY created_at DESC))[1] AS latest_reason,
                        (ARRAY_AGG(source ORDER BY created_at DESC))[1] AS latest_source
                 FROM flagged_listings
                 WHERE property_id = p.id
               ) fl ON TRUE
               WHERE ${filters.join(" AND ")}
               ORDER BY p.created_at DESC`;
  const result = await pool.query(sql, params);
  const rows = result.rows.map((row) => {
    const flagCount = Number(row.flag_count || 0);
    const {
      flag_count,
      flag_max_score,
      flag_latest_reason,
      flag_latest_source,
      ...propertyRow
    } = row;
    return {
      ...propertyRow,
      flagSummary: flagCount > 0
        ? {
            count: flagCount,
            maxScore: flag_max_score != null ? Number(flag_max_score) : null,
            latestReason: flag_latest_reason || null,
            latestSource: flag_latest_source || null,
          }
        : null,
    };
  });
  res.json(rows);
});

app.get("/properties/:id", async (req, res) => {
  const property = await pool.query(
    `SELECT p.*,
            COALESCE(fl.flag_count, 0)::int AS flag_count,
            fl.max_score AS flag_max_score,
            fl.latest_reason AS flag_latest_reason,
            fl.latest_source AS flag_latest_source,
            u.id AS owner_user_id, u.role AS owner_role,
            u.name AS owner_name, u.email AS owner_email, u.phone AS owner_phone,
            pr.avatar_url AS owner_avatar_url, pr.bio AS owner_bio
     FROM properties p
     LEFT JOIN LATERAL (
       SELECT COUNT(*) AS flag_count,
              MAX(score) AS max_score,
              (ARRAY_AGG(reason ORDER BY created_at DESC))[1] AS latest_reason,
              (ARRAY_AGG(source ORDER BY created_at DESC))[1] AS latest_source
       FROM flagged_listings
       WHERE property_id = p.id
     ) fl ON TRUE
     JOIN users u ON u.id = p.owner_id
     LEFT JOIN profiles pr ON pr.user_id = u.id
     WHERE p.id=$1`,
    [req.params.id],
  );
  if (!property.rows[0]) return res.status(404).json({ error: "Not found" });
  const {
    owner_user_id,
    owner_role,
    owner_name,
    owner_email,
    owner_phone,
    owner_avatar_url,
    owner_bio,
    flag_count,
    flag_max_score,
    flag_latest_reason,
    flag_latest_source,
    ...propRow
  } = property.rows[0];
  const flagCount = Number(flag_count || 0);
  const flagSummary = flagCount > 0
    ? {
        count: flagCount,
        maxScore: flag_max_score != null ? Number(flag_max_score) : null,
        latestReason: flag_latest_reason || null,
        latestSource: flag_latest_source || null,
      }
    : null;
  const [stats, received] = await Promise.all([
    pool.query(
      `SELECT ROUND(AVG(rating)::numeric, 2) AS avg_rating, COUNT(*)::int AS cnt
       FROM reviews WHERE to_user_id = $1`,
      [owner_user_id],
    ),
    pool.query(
      `SELECT r.id, r.rating, r.text, r.sentiment_label, r.sentiment_score, r.created_at,
              u.name AS reviewer_name, u.role AS reviewer_role, p.title AS property_title
       FROM reviews r
       JOIN users u ON u.id = r.from_user_id
       LEFT JOIN properties p ON p.id = r.property_id
       WHERE r.to_user_id = $1
       ORDER BY r.created_at DESC
       LIMIT 30`,
      [owner_user_id],
    ),
  ]);
  const s = stats.rows[0];
  const cnt = Number(s.cnt || 0);
  const owner = {
    id: owner_user_id,
    role: owner_role,
    name: owner_name,
    email: owner_email,
    phone: owner_phone,
    avatar_url: owner_avatar_url,
    bio: owner_bio,
    reviewStats: { avgRating: cnt > 0 ? Number(s.avg_rating) : null, count: cnt },
    reviewsReceived: received.rows,
  };
  const images = await pool.query("SELECT * FROM property_images WHERE property_id=$1 ORDER BY created_at DESC", [req.params.id]);
  const area = await pool.query(
    `SELECT ROUND(AVG(crime)::numeric,2) AS crime, ROUND(AVG(cleanliness)::numeric,2) AS cleanliness,
     ROUND(AVG(noise)::numeric,2) AS noise, ROUND(AVG(traffic)::numeric,2) AS traffic, ROUND(AVG(water)::numeric,2) AS water
     FROM area_ratings WHERE property_id=$1`,
    [req.params.id],
  );
  const ar = area.rows[0];
  let areaOverall = null;
  if (ar) {
    const vals = [ar.crime, ar.cleanliness, ar.noise, ar.traffic, ar.water]
      .filter((v) => v != null)
      .map((v) => Number(v));
    if (vals.length > 0) {
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      let label = "Average";
      if (avg >= 4) label = "Good";
      else if (avg < 3) label = "Poor";
      areaOverall = { average: Math.round(avg * 10) / 10, label };
    }
  }
  res.json({ ...propRow, owner, flagSummary, images: images.rows, areaRating: ar, areaOverall });
});

app.put("/properties/:id", auth("OWNER"), async (req, res) => {
  const { title, description, location, address, rent, rooms, amenities, status } = req.body;
  const result = await pool.query(
    `UPDATE properties SET
      title=COALESCE($2,title), description=COALESCE($3,description), location=COALESCE($4,location),
      address=COALESCE($5,address), rent=COALESCE($6,rent), rooms=COALESCE($7,rooms),
      amenities=COALESCE($8,amenities), status=COALESCE($9,status)
     WHERE id=$1 AND owner_id=$10 RETURNING *`,
    [req.params.id, title, description, location, address ?? null, rent, rooms, amenities ? JSON.stringify(amenities) : null, status, req.user.id],
  );
  if (!result.rows[0]) return res.status(404).json({ error: "Not found" });
  return res.json(result.rows[0]);
});

app.delete("/properties/:id", auth("OWNER"), async (req, res) => {
  const result = await pool.query("DELETE FROM properties WHERE id=$1 AND owner_id=$2 RETURNING id", [req.params.id, req.user.id]);
  if (!result.rows[0]) return res.status(404).json({ error: "Not found" });
  return res.json({ ok: true });
});

app.post("/properties/:id/images", auth("OWNER"), upload.array("images", 5), async (req, res) => {
  const property = await pool.query("SELECT * FROM properties WHERE id=$1 AND owner_id=$2", [req.params.id, req.user.id]);
  if (!property.rows[0]) return res.status(404).json({ error: "Property not found" });
  const flagged = [];
  const files = req.files || [];
  for (const file of files) {
    const filePath = `/uploads/${path.basename(file.path)}`;
    const absolutePath = path.join(uploadsDir, path.basename(file.path));
    const sha256 = sha256File(absolutePath);
    let phash;
    try {
      phash = await phashFile(absolutePath);
    } catch {
      // Not a valid image or unsupported format — skip duplicate detection for this file
      await pool.query(
        "INSERT INTO property_images (property_id,file_path,sha256,phash) VALUES ($1,$2,$3,$4)",
        [req.params.id, filePath, sha256, null],
      );
      continue;
    }
    await pool.query(
      "INSERT INTO property_images (property_id,file_path,sha256,phash) VALUES ($1,$2,$3,$4)",
      [req.params.id, filePath, sha256, phash],
    );
    const similar = await pool.query(
      "SELECT pi.*, p.id AS property_listing_id FROM property_images pi JOIN properties p ON p.id=pi.property_id WHERE pi.property_id <> $1 AND pi.file_path IS NOT NULL",
      [req.params.id],
    );
    for (const existing of similar.rows) {
      const distance = hammingDistance(phash, existing.phash);
      const likelyHashDuplicate = sha256 === existing.sha256 || distance < 10;
      const borderline = distance >= 10 && distance <= 16;
      let shouldFlag = likelyHashDuplicate;
      let score = sha256 === existing.sha256 ? 0.99 : Math.max(0.7, 1 - distance / 64);
      let source = "hash-check";
      let reason = "Potential duplicate image";
      if (!shouldFlag && borderline) {
        const existingPath = path.join(uploadsDir, path.basename(existing.file_path));
        const verify = await verifyDuplicateWithApi(
          absolutePath,
          existingPath,
          crypto.createHash("sha1").update(`${sha256}:${existing.sha256}:${req.params.id}:${existing.property_listing_id}`).digest("hex"),
        );
        if (verify.isDuplicate && verify.confidence >= 0.7) {
          shouldFlag = true;
          score = verify.confidence;
          source = verify.source;
          reason = verify.reason || "Vision duplicate verification";
        } else if (verify.source === "fallback" || verify.reason === "needs_review") {
          await pool.query(
            "INSERT INTO flagged_listings (property_id, reason, score, source) VALUES ($1,$2,$3,$4)",
            [req.params.id, "needs_review", 0.5, "needs_review"],
          );
        }
      }
      if (shouldFlag) {
        await pool.query(
          "INSERT INTO flagged_listings (property_id, reason, score, source) VALUES ($1,$2,$3,$4)",
          [req.params.id, reason, score, source],
        );
        flagged.push({ againstProperty: existing.property_listing_id, score });
      }
    }
  }
  res.status(201).json({ uploaded: files.length, flagged });
});

app.post("/bookings", auth("TENANT"), async (req, res) => {
  const { property_id, message } = req.body;

  // Prevent duplicate bookings from same tenant
  const existing = await pool.query(
    "SELECT id FROM booking_requests WHERE property_id=$1 AND tenant_id=$2 AND status='PENDING'",
    [property_id, req.user.id],
  );
  if (existing.rows[0]) return res.status(409).json({ error: "You already have a pending booking for this property." });

  // Prevent booking an inactive (rented out) property
  const prop = await pool.query("SELECT owner_id, status FROM properties WHERE id=$1", [property_id]);
  if (!prop.rows[0]) return res.status(404).json({ error: "Property not found." });
  if (prop.rows[0].status !== "ACTIVE") return res.status(409).json({ error: "This property is no longer available." });

  const inserted = await pool.query(
    "INSERT INTO booking_requests (property_id,tenant_id,message) VALUES ($1,$2,$3) RETURNING *",
    [property_id, req.user.id, message],
  );
  await addNotification(prop.rows[0].owner_id, "BOOKING_REQUEST", { bookingId: inserted.rows[0].id, propertyId: property_id });
  res.status(201).json(inserted.rows[0]);
});

app.get("/bookings", auth(), async (req, res) => {
  if (req.user.role === "OWNER") {
    const rows = await pool.query(
      `SELECT b.*, p.title, u.name AS tenant_name
       FROM booking_requests b
       JOIN properties p ON p.id=b.property_id
       JOIN users u ON u.id=b.tenant_id
       WHERE p.owner_id=$1 ORDER BY b.created_at DESC`,
      [req.user.id],
    );
    return res.json(rows.rows);
  }
  const rows = await pool.query(
    `SELECT b.*, p.title
     FROM booking_requests b
     JOIN properties p ON p.id=b.property_id
     WHERE b.tenant_id=$1 ORDER BY b.created_at DESC`,
    [req.user.id],
  );
  return res.json(rows.rows);
});

app.patch("/bookings/:id", auth("OWNER"), async (req, res) => {
  const { status } = req.body;
  if (!["ACCEPTED", "REJECTED"].includes(status)) return res.status(400).json({ error: "Invalid status" });
  const booking = await pool.query(
    `UPDATE booking_requests b SET status=$2, updated_at=NOW()
     FROM properties p
     WHERE b.id=$1 AND p.id=b.property_id AND p.owner_id=$3
     RETURNING b.*`,
    [req.params.id, status, req.user.id],
  );
  if (!booking.rows[0]) return res.status(404).json({ error: "Booking not found" });
  const b = booking.rows[0];

  await addNotification(b.tenant_id, "BOOKING_STATUS", { bookingId: req.params.id, status });

  if (status === "ACCEPTED") {
    // Mark property as inactive so it disappears from listings
    await pool.query("UPDATE properties SET status='INACTIVE' WHERE id=$1", [b.property_id]);

    // Auto-reject every other pending booking for this property and notify those tenants
    const rejected = await pool.query(
      `UPDATE booking_requests SET status='REJECTED', updated_at=NOW()
       WHERE property_id=$1 AND id <> $2 AND status='PENDING'
       RETURNING tenant_id`,
      [b.property_id, req.params.id],
    );
    for (const row of rejected.rows) {
      await addNotification(row.tenant_id, "BOOKING_STATUS", { bookingId: null, status: "REJECTED", propertyId: b.property_id });
    }
  }

  return res.json(b);
});

app.get("/notifications", auth(), async (req, res) => {
  const rows = await pool.query("SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50", [req.user.id]);
  res.json(rows.rows);
});

app.patch("/notifications/read-all", auth(), async (req, res) => {
  await pool.query("UPDATE notifications SET read_at=NOW() WHERE user_id=$1 AND read_at IS NULL", [req.user.id]);
  res.json({ ok: true });
});

app.get("/reviews/property/:id", async (req, res) => {
  const rows = await pool.query(
    `SELECT r.*, u.name AS reviewer_name, u.role AS reviewer_role
     FROM reviews r JOIN users u ON u.id = r.from_user_id
     WHERE r.property_id = $1
     ORDER BY r.created_at DESC`,
    [req.params.id],
  );
  res.json(rows.rows);
});

app.post("/reviews", auth(), async (req, res) => {
  const { to_user_id, property_id, rating, text } = req.body;
  const key = `fr13:${crypto.createHash("sha1").update(text.trim().toLowerCase()).digest("hex")}`;
  const cached = await getCache(key);
  let sentiment = cached;
  if (!sentiment) {
    try {
      const completion = await openai.responses.create({
        model: process.env.OPENAI_SENTIMENT_MODEL || "gpt-4.1-mini",
        input: `Classify sentiment as JSON: {label: positive|neutral|negative, score:0..1}. Text: ${text}`,
      });
      const raw = completion.output_text || '{"label":"neutral","score":0.5}';
      sentiment = JSON.parse(raw.replace(/```json|```/g, "").trim());
      await setCache(
        key,
        "FR13",
        sentiment,
        Number(process.env.SENTIMENT_CACHE_TTL_SECONDS || 259200),
      );
    } catch {
      sentiment = { label: "pending_analysis", score: 0 };
    }
  }
  try {
    const saved = await pool.query(
      `INSERT INTO reviews (from_user_id,to_user_id,property_id,rating,text,sentiment_label,sentiment_score)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [req.user.id, to_user_id, property_id, rating, text, sentiment.label, sentiment.score],
    );
    res.status(201).json(saved.rows[0]);
  } catch (err) {
    if (String(err).includes("reviews_tenant_property_unique")) {
      return res.status(409).json({ error: "You have already reviewed this property." });
    }
    throw err;
  }
});

app.post("/area-ratings", auth("TENANT"), async (req, res) => {
  const { property_id, crime, cleanliness, noise, traffic, water } = req.body;
  // Upsert — one area rating per tenant per property
  const saved = await pool.query(
    `INSERT INTO area_ratings (tenant_id,property_id,crime,cleanliness,noise,traffic,water)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (tenant_id, property_id)
     DO UPDATE SET crime=$3, cleanliness=$4, noise=$5, traffic=$6, water=$7
     RETURNING *`,
    [req.user.id, property_id, crime, cleanliness, noise, traffic, water],
  );
  res.status(201).json(saved.rows[0]);
});

app.post("/signals", auth("TENANT"), async (req, res) => {
  const { property_id, signal_type, signal_payload = {} } = req.body;
  await pool.query(
    "INSERT INTO recommendation_signals (tenant_id,property_id,signal_type,signal_payload) VALUES ($1,$2,$3,$4)",
    [req.user.id, property_id, signal_type, JSON.stringify(signal_payload)],
  );
  res.json({ ok: true });
});

app.get("/recommendations", auth("TENANT"), async (req, res) => {
  const props = await pool.query("SELECT id,title,description,location,rent,rooms,amenities FROM properties WHERE status='ACTIVE' LIMIT 100");
  if (props.rows.length === 0) return res.json({ source: "empty", items: [] });
  const signals = await pool.query(
    "SELECT signal_type, signal_payload, property_id FROM recommendation_signals WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 50",
    [req.user.id],
  );
  const profileText = `Recent behavior: ${signals.rows.map((s) => `${s.signal_type}:${JSON.stringify(s.signal_payload)}`).join(" | ")}`;
  const snapshotHash = crypto.createHash("sha1").update(props.rows.map((p) => p.id).join(",")).digest("hex");
  const key = `fr10:${req.user.id}:${crypto.createHash("sha1").update(profileText).digest("hex")}:${snapshotHash}`;
  const cached = await getCache(key);
  if (cached) return res.json({ source: "cache", items: cached.items });
  try {
    const propTexts = props.rows.map((p) => `${p.title}. ${p.description}. ${p.location}. rooms:${p.rooms}. rent:${p.rent}. amenities:${JSON.stringify(p.amenities)}`);
    const [userEmb, propEmb] = await Promise.all([
      openai.embeddings.create({ model: process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small", input: profileText }),
      openai.embeddings.create({ model: process.env.OPENAI_EMBEDDING_MODEL || "text-embedding-3-small", input: propTexts }),
    ]);
    const u = userEmb.data[0].embedding;
    const scored = props.rows.map((p, i) => {
      const v = propEmb.data[i].embedding;
      let dot = 0; let nu = 0; let nv = 0;
      for (let k = 0; k < u.length; k += 1) {
        dot += u[k] * v[k];
        nu += u[k] * u[k];
        nv += v[k] * v[k];
      }
      const score = dot / ((Math.sqrt(nu) * Math.sqrt(nv)) || 1);
      return { ...p, score };
    }).sort((a, b) => b.score - a.score).slice(0, 20);
    await setCache(
      key,
      "FR10",
      { items: scored },
      Number(process.env.RECOMMENDATIONS_CACHE_TTL_SECONDS || 900),
    );
    return res.json({ source: "api", items: scored });
  } catch {
    const fallback = props.rows
      .map((p) => {
        let score = 0;
        score += Number(p.rooms || 0) * 0.3;
        score += 100000 / (Number(p.rent || 1) + 1);
        const amenityCount = Array.isArray(p.amenities) ? p.amenities.length : 0;
        score += amenityCount * 0.2;
        return { ...p, score };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 20);
    return res.json({ source: "fallback", items: fallback });
  }
});

app.get("/flagged-listings", auth("OWNER"), async (req, res) => {
  const rows = await pool.query(
    `SELECT fl.*, p.title AS property_title FROM flagged_listings fl
     JOIN properties p ON p.id = fl.property_id
     WHERE p.owner_id = $1
     ORDER BY fl.created_at DESC LIMIT 100`,
    [req.user.id],
  );
  res.json(rows.rows);
});

// Global error handler — catches any unhandled async errors thrown in route handlers
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  // eslint-disable-next-line no-console
  console.error("Unhandled error:", err);
  res.status(500).json({ error: "Internal server error" });
});

app.listen(PORT, () => {
  // eslint-disable-next-line no-console
  console.log(`Rental Hub backend running on http://localhost:${PORT}`);
});
