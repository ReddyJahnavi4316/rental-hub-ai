# Rental Hub Demo Checklist

## Setup
1. Create Postgres database `rental_hub`.
2. Copy `backend/.env.example` to `backend/.env` and fill values.
3. Copy `frontend/.env.example` to `frontend/.env.local`.
4. Run:
   - `npm run db:init`
   - `npm run db:seed`
   - `npm run dev`

## Demo Flow (FR coverage)
- FR-01/FR-02: Register owner + tenant, then login.
- FR-03: Update profile with `PUT /me` (via API client/postman).
- FR-04/FR-05/FR-17: Owner creates property and uploads images.
- FR-06/FR-07: Tenant searches and opens property details.
- FR-08/FR-09: Tenant sends booking request, owner accepts/rejects.
- FR-10: Tenant clicks **Load Recommendations** (embedding ranking).
- FR-11: Upload duplicate image to trigger **flagged listing**.
- FR-12: Submit review.
- FR-13: Sentiment saved with review.
- FR-14: Area ratings submitted with review action.
- FR-15: Property detail displays map iframe when lat/lng exists.
- FR-16: Notifications panel shows booking updates.

## API outage simulation
- Temporarily set invalid `OPENAI_API_KEY`.
- Verify:
  - FR-10 returns fallback list or cached list.
  - FR-13 returns `pending_analysis` when uncached.
  - FR-11 still performs local hash/pHash checks and marks borderline cases as `needs_review`.
