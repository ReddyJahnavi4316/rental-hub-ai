"use client";

import { useEffect, useRef, useState } from "react";

const API = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

/* ── Types ──────────────────────────────────────────── */
type Role = "TENANT" | "OWNER";
type Auth = { token: string; role: Role; id: string; name: string };
type ReceivedReview = {
  id: string; rating: number; text: string; sentiment_label?: string; created_at: string;
  reviewer_name: string; reviewer_role: string; property_title?: string | null;
};
type PropertyOwner = {
  id: string;
  role: Role;
  name: string;
  email: string;
  phone: string;
  avatar_url?: string | null;
  bio?: string | null;
  reviewStats: { avgRating: number | null; count: number };
  reviewsReceived: ReceivedReview[];
};
type Property = {
  id: string; owner_id?: string; title: string; location: string;
  rent: number; rooms: number; description: string; status?: string;
  amenities?: string[]; address?: string;
  images?: { id: string; file_path: string }[];
  flagSummary?: { count: number; maxScore: number | null; latestReason: string | null; latestSource: string | null } | null;
  areaRating?: Record<string, number | null>;
  areaOverall?: { average: number; label: string };
  owner?: PropertyOwner;
};
type Booking = {
  id: string; property_id: string; title: string; tenant_id: string; tenant_name?: string;
  message?: string; status: "PENDING" | "ACCEPTED" | "REJECTED"; created_at: string;
};
type Notif  = { id: string; type: string; payload: Record<string, unknown>; read_at?: string; created_at: string };
type Flag   = { id: string; property_id: string; property_title?: string; reason: string; score: number; source: string; created_at: string };
type Review = { id: string; from_user_id: string; reviewer_name: string; reviewer_role: string; rating: number; text: string; sentiment_label?: string; sentiment_score?: number; created_at: string };

/* ── Helpers ─────────────────────────────────────────── */
async function apiFetch(path: string, method = "GET", body?: unknown, token?: string) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

async function uploadImages(propertyId: string, files: File[], token: string) {
  const fd = new FormData();
  files.forEach((f) => fd.append("images", f));
  const res = await fetch(`${API}/properties/${propertyId}/images`, {
    method: "POST", headers: { Authorization: `Bearer ${token}` }, body: fd,
  });
  if (!res.ok) throw new Error(await res.text());
  return res.json();
}

function fmtRent(n: number | string) {
  return `₹${Number(n).toLocaleString("en-IN")}`;
}

function timeAgo(s: string) {
  const d = (Date.now() - new Date(s).getTime()) / 1000;
  if (d < 60) return "just now";
  if (d < 3600) return `${Math.floor(d / 60)}m ago`;
  if (d < 86400) return `${Math.floor(d / 3600)}h ago`;
  return `${Math.floor(d / 86400)}d ago`;
}

function absoluteMediaUrl(path: string | null | undefined) {
  if (!path) return null;
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  return `${API}${path.startsWith("/") ? path : `/${path}`}`;
}

/* ── Standalone components ───────────────────────────── */
function ScoreBar({ label, value }: { label: string; value: number | string | null | undefined }) {
  const n = value == null || value === "" ? null : Number(value);
  const safe = n != null && !Number.isNaN(n) ? n : null;
  const pct = safe != null ? (safe / 5) * 100 : 0;
  return (
    <div className="flex items-center gap-3">
      <span className="w-28 text-[11px] text-[var(--muted)] shrink-0">{label}</span>
      <div className="score-track flex-1">
        <div className="score-fill" style={{ width: `${pct}%` }} />
      </div>
      <span className="w-7 text-right text-[11px] font-semibold text-[var(--ink)]">
        {safe != null ? safe.toFixed(1) : "–"}
      </span>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  return <span className={`badge badge-${status.toLowerCase()}`}>{status}</span>;
}

function Label({ children }: { children: React.ReactNode }) {
  return (
    <label className="text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--muted)] block mb-1.5">
      {children}
    </label>
  );
}

/* ── Main page ───────────────────────────────────────── */
export default function Home() {
  /* auth */
  const [auth, setAuth]           = useState<Auth | null>(null);
  const [authTab, setAuthTab]     = useState<"login" | "register">("login");
  const [loginForm, setLoginForm] = useState({ email: "", password: "" });
  const [regForm, setRegForm]     = useState<{ role: Role; name: string; email: string; phone: string; password: string }>(
    { role: "TENANT", name: "", email: "", phone: "", password: "" }
  );

  /* tabs */
  const [tenantTab, setTenantTab] = useState<"browse" | "bookings" | "recs">("browse");
  const [ownerTab,  setOwnerTab]  = useState<"listings" | "bookings" | "flagged">("listings");

  /* data */
  const [properties, setProperties]   = useState<Property[]>([]);
  const [selected,   setSelected]     = useState<Property | null>(null);
  const [bookings,   setBookings]     = useState<Booking[]>([]);
  const [recs,       setRecs]         = useState<(Property & { score?: number })[]>([]);
  const [recSource,  setRecSource]    = useState("");
  const [notifs,     setNotifs]       = useState<Notif[]>([]);
  const [flagged,    setFlagged]      = useState<Flag[]>([]);

  /* search */
  const [filters, setFilters] = useState({ location: "", minRent: "", maxRent: "", rooms: "" });

  /* add property */
  const [showAdd, setShowAdd] = useState(false);
  const [newProp, setNewProp] = useState({
    title: "", description: "", location: "", rent: "", rooms: "1",
    amenities: "", address: "",
  });

  /* image upload — new listing form + inline per card */
  const [newPropFiles,    setNewPropFiles]    = useState<File[]>([]);
  const [newPropPreviews, setNewPropPreviews] = useState<string[]>([]);
  const [uploadPropId,    setUploadPropId]    = useState<string | null>(null);
  const [inlineFiles,     setInlineFiles]     = useState<File[]>([]);
  const [inlinePreviews,  setInlinePreviews]  = useState<string[]>([]);
  const newPropInputRef  = useRef<HTMLInputElement>(null);
  const inlineInputRef   = useRef<HTMLInputElement>(null);

  /* owner's own properties (includes inactive) */
  const [ownerProps, setOwnerProps] = useState<Property[]>([]);

  /* review */
  const [reviewText,      setReviewText]      = useState("");
  const [reviewRating,    setReviewRating]    = useState(5);
  const [areaRatings,     setAreaRatings]     = useState({ crime: 3, cleanliness: 3, noise: 3, traffic: 3, water: 3 });
  const [propReviews,     setPropReviews]     = useState<Review[]>([]);

  /* profile modal */
  const [showProfile,  setShowProfile]  = useState(false);
  const [profileForm,  setProfileForm]  = useState({ name: "", phone: "", bio: "" });
  const [profileInsight, setProfileInsight] = useState<{
    reviewStats: { avgRating: number | null; count: number };
    reviewsReceived: ReceivedReview[];
  } | null>(null);

  /* edit property */
  const [editPropId,   setEditPropId]   = useState<string | null>(null);
  const [editProp,     setEditProp]     = useState({ title: "", description: "", location: "", rent: "", rooms: "1", amenities: "", address: "" });

  /* booking message */
  const [bookingMessage, setBookingMessage] = useState("");

  /* owner reviewing a tenant (from accepted bookings) */
  const [reviewingTenantId,   setReviewingTenantId]   = useState<string | null>(null);
  const [tenantReviewText,    setTenantReviewText]    = useState("");
  const [tenantReviewRating,  setTenantReviewRating]  = useState(5);

  /* ui */
  const [loading,     setLoading]     = useState("");
  const [toast,       setToast]       = useState({ msg: "", err: false });
  const [showNotifs,  setShowNotifs]  = useState(false);

  function flash(msg: string, err = false) {
    setToast({ msg, err });
    setTimeout(() => setToast({ msg: "", err: false }), 3600);
  }

  async function run(key: string, fn: () => Promise<void>) {
    setLoading(key);
    try { await fn(); }
    catch (e: unknown) {
      const raw = e instanceof Error ? e.message : "";
      let readable = "Something went wrong. Please try again.";
      try { const parsed = JSON.parse(raw); readable = parsed?.error?.formErrors?.[0] ?? parsed?.error ?? raw; } catch { readable = raw || readable; }
      flash(readable.length < 100 ? readable : "Something went wrong.", true);
    }
    finally { setLoading(""); }
  }

  async function refreshNotifs(token: string) {
    apiFetch("/notifications", "GET", undefined, token).then(setNotifs).catch(() => {});
  }

  /* restore session on mount */
  useEffect(() => {
    apiFetch("/properties").then(setProperties).catch(() => {});
    try {
      const stored = localStorage.getItem("rh_auth");
      if (stored) {
        const parsed: Auth = JSON.parse(stored);
        // Validate the token is still alive before restoring
        apiFetch("/me", "GET", undefined, parsed.token)
          .then(() => setAuth(parsed))
          .catch(() => localStorage.removeItem("rh_auth"));
      }
    } catch {
      localStorage.removeItem("rh_auth");
    }
  }, []);

  /* load on auth */
  useEffect(() => {
    if (!auth) return;
    apiFetch("/notifications", "GET", undefined, auth.token).then(setNotifs).catch(() => {});
    apiFetch("/bookings",      "GET", undefined, auth.token).then(setBookings).catch(() => {});
    if (auth.role === "OWNER") {
      apiFetch("/my-properties",    "GET", undefined, auth.token).then(setOwnerProps).catch(() => {});
      apiFetch("/flagged-listings", "GET", undefined, auth.token).then(setFlagged).catch(() => {});
    }
  }, [auth]);

  /* handlers */
  async function handleLogin() {
    await run("login", async () => {
      const r = await apiFetch("/auth/login", "POST", loginForm);
      const session: Auth = { token: r.token, role: r.user.role, id: r.user.id, name: r.user.name };
      localStorage.setItem("rh_auth", JSON.stringify(session));
      setAuth(session);
      flash(`Welcome back, ${r.user.name}!`);
    });
  }

  async function handleRegister() {
    await run("register", async () => {
      const r = await apiFetch("/auth/register", "POST", regForm);
      const session: Auth = { token: r.token, role: r.user.role, id: r.user.id, name: r.user.name };
      localStorage.setItem("rh_auth", JSON.stringify(session));
      setAuth(session);
      flash(`Account created. Welcome, ${r.user.name}!`);
    });
  }

  async function handleSearch() {
    await run("search", async () => {
      const p = new URLSearchParams();
      if (filters.location) p.set("location", filters.location);
      if (filters.minRent)  p.set("minRent",  filters.minRent);
      if (filters.maxRent)  p.set("maxRent",  filters.maxRent);
      if (filters.rooms)    p.set("rooms",    filters.rooms);
      setProperties(await apiFetch(`/properties?${p}`));
    });
  }

  async function handleSelectProperty(id: string) {
    await run(`sel-${id}`, async () => {
      const [detail, reviews] = await Promise.all([
        apiFetch(`/properties/${id}`),
        apiFetch(`/reviews/property/${id}`),
      ]);
      setSelected(detail);
      setPropReviews(reviews);
      setReviewText("");
      setReviewRating(5);
      setAreaRatings({ crime: 3, cleanliness: 3, noise: 3, traffic: 3, water: 3 });
      if (auth?.role === "TENANT") {
        apiFetch("/signals", "POST", { property_id: id, signal_type: "property_view" }, auth.token).catch(() => {});
      }
    });
  }

  async function handleOpenProfile() {
    if (!auth) return;
    await run("profile-load", async () => {
      const me = await apiFetch("/me", "GET", undefined, auth.token);
      setProfileForm({ name: me.name || "", phone: me.phone || "", bio: me.bio || "" });
      setProfileInsight({
        reviewStats: me.reviewStats ?? { avgRating: null, count: 0 },
        reviewsReceived: me.reviewsReceived ?? [],
      });
      setShowProfile(true);
    });
  }

  async function handleSaveProfile() {
    if (!auth) return;
    await run("profile-save", async () => {
      await apiFetch("/me", "PUT", profileForm, auth.token);
      // Update the name shown in the header immediately and keep localStorage in sync
      if (profileForm.name && profileForm.name !== auth.name) {
        const updated = { ...auth, name: profileForm.name };
        setAuth(updated);
        localStorage.setItem("rh_auth", JSON.stringify(updated));
      }
      const me = await apiFetch("/me", "GET", undefined, auth.token);
      setProfileInsight({
        reviewStats: me.reviewStats ?? { avgRating: null, count: 0 },
        reviewsReceived: me.reviewsReceived ?? [],
      });
      flash("Profile updated.");
    });
  }

  async function handleEditProperty(p: Property) {
    setEditPropId(p.id);
    setEditProp({
      title: p.title, description: p.description, location: p.location,
      rent: String(p.rent), rooms: String(p.rooms),
      amenities: (p.amenities || []).join(", "), address: p.address || "",
    });
  }

  async function handleSaveEdit() {
    if (!auth || !editPropId) return;
    if (!editProp.title.trim() || !editProp.description.trim() || !editProp.location.trim() || !editProp.rent) {
      flash("Please fill in all required fields (title, description, location, rent).", true);
      return;
    }
    await run("editprop", async () => {
      await apiFetch(`/properties/${editPropId}`, "PUT", {
        title:       editProp.title,
        description: editProp.description,
        location:    editProp.location,
        address:     editProp.address || null,
        rent:        Number(editProp.rent),
        rooms:       Number(editProp.rooms),
        amenities:   editProp.amenities.split(",").map((s) => s.trim()).filter(Boolean),
      }, auth.token);
      setOwnerProps(await apiFetch("/my-properties", "GET", undefined, auth.token));
      setEditPropId(null);
      flash("Property updated.");
    });
  }

  async function handleOwnerReviewTenant(tenantId: string, propertyId: string) {
    if (!auth) return;
    await run("owner-review", async () => {
      await apiFetch("/reviews", "POST", {
        to_user_id: tenantId, property_id: propertyId,
        rating: tenantReviewRating, text: tenantReviewText,
      }, auth.token);
      setReviewingTenantId(null);
      setTenantReviewText("");
      setTenantReviewRating(5);
      flash("Review submitted.");
    });
  }

  async function handleBook(propertyId: string) {
    if (!auth) return;
    await run(`book-${propertyId}`, async () => {
      await apiFetch("/bookings", "POST", { property_id: propertyId, message: bookingMessage.trim() || "Interested in viewing this property." }, auth.token);
      setBookingMessage("");
      apiFetch("/signals", "POST", { property_id: propertyId, signal_type: "booking_request" }, auth.token).catch(() => {});
      setBookings(await apiFetch("/bookings", "GET", undefined, auth.token));
      refreshNotifs(auth.token);
      flash("Booking request sent to owner.");
    });
  }

  async function handleUpdateBooking(id: string, status: "ACCEPTED" | "REJECTED") {
    if (!auth) return;
    await run(`bk-${id}`, async () => {
      await apiFetch(`/bookings/${id}`, "PATCH", { status }, auth.token);
      const [freshBookings] = await Promise.all([
        apiFetch("/bookings", "GET", undefined, auth.token),
        status === "ACCEPTED" ? apiFetch("/my-properties", "GET", undefined, auth.token).then(setOwnerProps) : Promise.resolve(),
        refreshNotifs(auth.token),
      ]);
      setBookings(freshBookings);
      flash(status === "ACCEPTED" ? "Booking accepted. Property taken off listings and other requests auto-rejected." : "Booking rejected.");
    });
  }

  async function handleLoadRecs() {
    if (!auth || auth.role !== "TENANT") return;
    await run("recs", async () => {
      const r = await apiFetch("/recommendations", "GET", undefined, auth.token);
      setRecs(r.items || []);
      setRecSource(r.source);
      flash(`Recommendations loaded (${r.source}).`);
    });
  }

  async function handleCreateProperty() {
    if (!auth) return;
    if (!newProp.title.trim() || !newProp.description.trim() || !newProp.location.trim() || !newProp.rent) {
      flash("Please fill in all required fields (title, description, location, rent).", true);
      return;
    }
    await run("createprop", async () => {
      const created = await apiFetch("/properties", "POST", {
        title:       newProp.title,
        description: newProp.description,
        location:    newProp.location,
        address:     newProp.address || null,
        rent:        Number(newProp.rent),
        rooms:       Number(newProp.rooms),
        amenities:   newProp.amenities.split(",").map((s) => s.trim()).filter(Boolean),
      }, auth.token);

      // Upload images immediately if the owner selected any
      if (newPropFiles.length > 0) {
        const r = await uploadImages(created.id, newPropFiles, auth.token);
        setFlagged(await apiFetch("/flagged-listings", "GET", undefined, auth.token));
        flash(`Property listed. ${r.uploaded} image(s) uploaded. ${r.flagged?.length ?? 0} flag(s) raised.`);
      } else {
        flash("Property listed successfully.");
      }

      setOwnerProps(await apiFetch("/my-properties", "GET", undefined, auth.token));
      setShowAdd(false);
      setNewProp({ title: "", description: "", location: "", rent: "", rooms: "1", amenities: "", address: "" });
      newPropPreviews.forEach((u) => URL.revokeObjectURL(u));
      setNewPropFiles([]);
      setNewPropPreviews([]);
    });
  }

  async function handleInlineUpload(propId: string) {
    if (!auth || inlineFiles.length === 0) return;
    await run(`upload-${propId}`, async () => {
      const r = await uploadImages(propId, inlineFiles, auth.token);
      flash(`${r.uploaded} image(s) uploaded. ${r.flagged?.length ?? 0} flag(s) raised.`);
      setFlagged(await apiFetch("/flagged-listings", "GET", undefined, auth.token));
      inlinePreviews.forEach((u) => URL.revokeObjectURL(u));
      setInlineFiles([]);
      setInlinePreviews([]);
      setUploadPropId(null);
    });
  }

  async function handleDeleteProperty(id: string) {
    if (!auth) return;
    await run(`del-${id}`, async () => {
      await apiFetch(`/properties/${id}`, "DELETE", undefined, auth.token);
      setOwnerProps(await apiFetch("/my-properties", "GET", undefined, auth.token));
      if (selected?.id === id) setSelected(null);
      flash("Property deleted.");
    });
  }

  async function handleSubmitReview() {
    if (!auth || !selected?.owner_id) return;
    if (!reviewText.trim()) { flash("Write your review first.", true); return; }
    await run("review", async () => {
      await apiFetch("/reviews", "POST", {
        to_user_id: selected.owner_id, property_id: selected.id,
        rating: reviewRating, text: reviewText,
      }, auth.token);
      await apiFetch("/area-ratings", "POST", { property_id: selected.id, ...areaRatings }, auth.token);
      // Refresh reviews + property aggregates (area scores, overall label, sentiment on list)
      const [detail, reviews] = await Promise.all([
        apiFetch(`/properties/${selected.id}`),
        apiFetch(`/reviews/property/${selected.id}`),
      ]);
      setSelected(detail);
      setPropReviews(reviews);
      setReviewText("");
      setReviewRating(5);
      flash("Review saved. Area ratings updated. AI sentiment appears on the listing’s review list.");
    });
  }

  /* computed */
  const myProps = ownerProps;   // only consumed inside owner-only renders
  const unread  = notifs.filter((n) => !n.read_at).length;
  const pending = bookings.filter((b) => b.status === "PENDING").length;

  /* ── Landing ───────────────────────────────────────── */
  const renderLanding = () => (
    <div className="min-h-screen grid lg:grid-cols-[1fr_420px]">
      {/* left hero */}
      <div className="flex flex-col justify-between p-10 lg:p-16" style={{ background: "var(--surface-2)" }}>
        <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-[var(--accent)]">Rental Hub</p>

        <div className="slide-up">
          <h1 className="serif text-5xl lg:text-6xl xl:text-[5.5rem] text-[var(--ink)] leading-[1.08] mb-6">
            Find the right<br />home, without<br />the noise.
          </h1>
          <p className="text-[var(--muted)] text-lg max-w-lg leading-relaxed">
            A smart platform connecting tenants with trusted property owners. AI-powered matching, area intelligence, and verified listings in one place.
          </p>
        </div>

        <div className="grid grid-cols-3 gap-6 pt-8 border-t border-[var(--line)]">
          {[
            { t: "Smart\nMatching",     d: "AI recommends properties based on your browsing." },
            { t: "Area\nInsights",      d: "Community ratings on safety, cleanliness, and more." },
            { t: "Trusted\nListings",   d: "Duplicate listings detected automatically." },
          ].map((f, i) => (
            <div key={f.t} className={`slide-up delay-${i + 1}`}>
              <div className="w-6 h-0.5 mb-3" style={{ background: "var(--accent)" }} />
              <p className="font-semibold text-[var(--ink)] text-sm whitespace-pre-line leading-snug mb-1.5">{f.t}</p>
              <p className="text-xs text-[var(--muted)] leading-relaxed">{f.d}</p>
            </div>
          ))}
        </div>
      </div>

      {/* right auth */}
      <div className="flex items-center justify-center p-8 lg:p-12" style={{ background: "var(--bg)" }}>
        <div className="card p-8 w-full max-w-sm slide-up delay-2">

          <div className="tab-bar mb-6">
            <button className={`tab ${authTab === "login" ? "active" : ""}`} onClick={() => setAuthTab("login")}>Sign in</button>
            <button className={`tab ${authTab === "register" ? "active" : ""}`} onClick={() => setAuthTab("register")}>Register</button>
          </div>

          {authTab === "login" ? (
            <div className="space-y-4">
              <div>
                <Label>Email</Label>
                <input className="field" type="email" placeholder="you@email.com"
                  value={loginForm.email}
                  onChange={(e) => setLoginForm({ ...loginForm, email: e.target.value })}
                  onKeyDown={(e) => e.key === "Enter" && handleLogin()}
                />
              </div>
              <div>
                <Label>Password</Label>
                <input className="field" type="password" placeholder="••••••••"
                  value={loginForm.password}
                  onChange={(e) => setLoginForm({ ...loginForm, password: e.target.value })}
                  onKeyDown={(e) => e.key === "Enter" && handleLogin()}
                />
              </div>
              <button className="btn btn-primary w-full mt-1" onClick={handleLogin} disabled={loading === "login"}>
                {loading === "login" ? "Signing in…" : "Sign In"}
              </button>
            </div>
          ) : (
            <div className="space-y-4">
              <div>
                <Label>I am a</Label>
                <div className="tab-bar">
                  <button className={`tab ${regForm.role === "TENANT" ? "active" : ""}`} onClick={() => setRegForm({ ...regForm, role: "TENANT" })}>Tenant</button>
                  <button className={`tab ${regForm.role === "OWNER" ? "active" : ""}`} onClick={() => setRegForm({ ...regForm, role: "OWNER" })}>Owner</button>
                </div>
              </div>
              <div>
                <Label>Full name</Label>
                <input className="field" placeholder="Your name" value={regForm.name} onChange={(e) => setRegForm({ ...regForm, name: e.target.value })} />
              </div>
              <div>
                <Label>Email</Label>
                <input className="field" type="email" placeholder="you@email.com" value={regForm.email} onChange={(e) => setRegForm({ ...regForm, email: e.target.value })} />
              </div>
              <div>
                <Label>Phone</Label>
                <input className="field" type="tel" placeholder="+91 98765 43210" value={regForm.phone} onChange={(e) => setRegForm({ ...regForm, phone: e.target.value })} />
              </div>
              <div>
                <Label>Password</Label>
                <input className="field" type="password" placeholder="Min. 6 characters"
                  value={regForm.password}
                  onChange={(e) => setRegForm({ ...regForm, password: e.target.value })}
                  onKeyDown={(e) => e.key === "Enter" && handleRegister()}
                />
              </div>
              <button className="btn btn-primary w-full mt-1" onClick={handleRegister} disabled={loading === "register"}>
                {loading === "register" ? "Creating account…" : "Create Account"}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  /* ── Header ────────────────────────────────────────── */
  const renderHeader = () => (
    <header className="sticky top-0 z-30 border-b border-[var(--line)]" style={{ background: "var(--surface)" }}>
      <div className="max-w-7xl mx-auto px-6 lg:px-10 flex items-center justify-between h-16">
        <div className="flex items-center gap-3">
          <span className="serif text-xl font-semibold text-[var(--ink)]">Rental Hub</span>
          <span className={`badge ${auth?.role === "TENANT" ? "badge-tenant" : "badge-owner"}`}>{auth?.role}</span>
        </div>
        <div className="flex items-center gap-4">
          {/* Notification bell */}
          <div className="relative">
            <button
              className="relative flex items-center gap-1.5 text-xs text-[var(--muted)] hover:text-[var(--ink)] transition-colors"
              onClick={() => {
                const next = !showNotifs;
                setShowNotifs(next);
                if (next && unread > 0 && auth) {
                  apiFetch("/notifications/read-all", "PATCH", undefined, auth.token)
                    .then(() => refreshNotifs(auth.token))
                    .catch(() => {});
                }
              }}
            >
              {unread > 0 && <span className="notif-dot">{unread}</span>}
              <span>{unread > 0 ? `${unread} new` : "Notifications"}</span>
            </button>

            {showNotifs && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setShowNotifs(false)} />
                <div className="absolute right-0 top-8 z-50 w-80 card shadow-2xl p-0 overflow-hidden slide-up">
                  <div className="px-4 py-3 border-b border-[var(--line)] flex items-center justify-between">
                    <p className="text-xs font-bold uppercase tracking-widest text-[var(--muted)]">Notifications</p>
                    <button className="text-xs text-[var(--muted)] hover:text-[var(--ink)]" onClick={() => setShowNotifs(false)}>✕</button>
                  </div>
                  {notifs.length === 0 ? (
                    <p className="text-sm text-[var(--muted)] text-center py-8">No notifications yet</p>
                  ) : (
                    <div className="max-h-80 overflow-y-auto divide-y divide-[var(--line)]">
                      {notifs.map((n) => {
                        const pl = n.payload as Record<string, unknown>;
                        let msg = "";
                        if (n.type === "BOOKING_REQUEST") msg = "A tenant requested to book your property.";
                        else if (n.type === "BOOKING_STATUS") {
                          if (pl.status === "ACCEPTED") msg = "Your booking request was accepted!";
                          else if (pl.status === "REJECTED") msg = "Your booking request was not accepted.";
                          else msg = `Booking update: ${pl.status}`;
                        } else msg = n.type.replace(/_/g, " ").toLowerCase();
                        return (
                          <div key={n.id} className={`px-4 py-3 ${!n.read_at ? "bg-[var(--surface-2)]" : ""}`}>
                            <p className="text-sm text-[var(--ink)]">{msg}</p>
                            <p className="text-[10px] text-[var(--muted)] mt-0.5">{timeAgo(n.created_at)}</p>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          <button className="text-sm text-[var(--muted)] hidden sm:block hover:text-[var(--ink)] transition-colors underline-offset-2 hover:underline"
            onClick={handleOpenProfile}>{auth?.name}</button>
          <button className="btn btn-stone btn-sm" onClick={() => {
            localStorage.removeItem("rh_auth");
            setAuth(null); setSelected(null); setProperties([]); setBookings([]);
            setRecs([]); setRecSource(""); setFlagged([]); setNotifs([]); setOwnerProps([]);
            setShowNotifs(false); setPropReviews([]);
            setReviewingTenantId(null); setShowProfile(false); setProfileInsight(null); setEditPropId(null); setBookingMessage("");
            setUploadPropId(null); setInlineFiles([]); setInlinePreviews([]);
            setNewPropFiles([]); setNewPropPreviews([]); setShowAdd(false);
            setFilters({ location: "", minRent: "", maxRent: "", rooms: "" });
          }}>Sign out</button>
        </div>
      </div>
    </header>
  );

  /* ── Property card ─────────────────────────────────── */
  const renderPropCard = (p: Property, idx: number) => (
    <button
      key={p.id}
      className={`card prop-card w-full text-left p-5 slide-up delay-${Math.min(idx + 1, 4)}`}
      onClick={() => handleSelectProperty(p.id)}
    >
      <div className="flex items-start justify-between gap-2 mb-3">
        <div className="min-w-0">
          <p className="text-[11px] text-[var(--muted)] mb-0.5 truncate">{p.location}</p>
          <p className="font-semibold text-[var(--ink)] leading-tight line-clamp-2">{p.title}</p>
        </div>
        <span className="badge badge-tenant shrink-0">{p.rooms} BR</span>
      </div>
      <p className="serif text-xl font-semibold text-[var(--accent)]">
        {fmtRent(p.rent)}<span className="text-xs text-[var(--muted)] font-normal font-sans">/mo</span>
      </p>
      {p.flagSummary && (
        <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-2.5 py-2">
          <p className="text-[11px] font-semibold text-red-700">Potential fake listing flagged</p>
          <p className="text-[10px] text-red-600 mt-0.5 leading-relaxed">
            {p.flagSummary.latestReason || "This listing has been flagged for possible impersonation or duplicate content."}
          </p>
        </div>
      )}
      {p.amenities && p.amenities.length > 0 && (
        <div className="mt-3 flex flex-wrap gap-1">
          {p.amenities.slice(0, 3).map((a) => (
            <span key={a} className="text-[10px] px-2 py-0.5 rounded-full border border-[var(--line)] text-[var(--muted)]">{a}</span>
          ))}
          {p.amenities.length > 3 && (
            <span className="text-[10px] px-2 py-0.5 text-[var(--muted)]">+{p.amenities.length - 3}</span>
          )}
        </div>
      )}
    </button>
  );

  /* ── TENANT: Browse ────────────────────────────────── */
  const renderTenantBrowse = () => (
    <div>
      <div className="card p-5 mb-6">
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <Label>Location</Label>
            <input className="field" placeholder="City or area…" value={filters.location}
              onChange={(e) => setFilters({ ...filters, location: e.target.value })}
              onKeyDown={(e) => e.key === "Enter" && handleSearch()}
            />
          </div>
          <div>
            <Label>Min Rent (₹)</Label>
            <input className="field" type="number" placeholder="e.g. 5000" value={filters.minRent}
              onChange={(e) => setFilters({ ...filters, minRent: e.target.value })} />
          </div>
          <div>
            <Label>Max Rent (₹)</Label>
            <input className="field" type="number" placeholder="e.g. 30000" value={filters.maxRent}
              onChange={(e) => setFilters({ ...filters, maxRent: e.target.value })} />
          </div>
          <div>
            <Label>Rooms</Label>
            <select className="field" value={filters.rooms} onChange={(e) => setFilters({ ...filters, rooms: e.target.value })}>
              <option value="">Any</option>
              <option value="1">1 BHK</option>
              <option value="2">2 BHK</option>
              <option value="3">3 BHK</option>
              <option value="4">4 BHK</option>
            </select>
          </div>
        </div>
        <div className="flex justify-end mt-4 pt-4 border-t border-[var(--line)]">
          <button className="btn btn-primary" onClick={handleSearch} disabled={loading === "search"}>
            {loading === "search" ? "Searching…" : "Search"}
          </button>
        </div>
      </div>

      {properties.length === 0 ? (
        <div className="card empty-state">
          <p className="serif text-2xl text-[var(--ink)] mb-2">No properties found</p>
          <p className="text-[var(--muted)] text-sm">Try adjusting or clearing your search filters.</p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {properties.map((p, i) => renderPropCard(p, i))}
        </div>
      )}
    </div>
  );

  /* ── TENANT: Bookings ──────────────────────────────── */
  const renderTenantBookings = () => (
    <div>
      {bookings.length === 0 ? (
        <div className="card empty-state">
          <p className="serif text-2xl text-[var(--ink)] mb-2">No bookings yet</p>
          <p className="text-[var(--muted)] text-sm">Browse properties and send requests to owners.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {bookings.map((b) => (
            <div key={b.id} className="card p-5 flex items-center justify-between gap-4">
              <div>
                <button
                  className="font-semibold text-[var(--ink)] text-left hover:text-[var(--accent)] transition-colors underline-offset-2 hover:underline"
                  onClick={() => handleSelectProperty(b.property_id)}
                  title="View property listing"
                >
                  {b.title}
                </button>
                <p className="text-xs text-[var(--muted)] mt-0.5">{timeAgo(b.created_at)}</p>
              </div>
              <StatusBadge status={b.status} />
            </div>
          ))}
        </div>
      )}
    </div>
  );

  /* ── TENANT: Recommendations ───────────────────────── */
  const renderTenantRecs = () => (
    <div>
      <div className="flex items-start justify-between gap-4 mb-6">
        <div>
          <h2 className="serif text-2xl text-[var(--ink)]">Recommended for you</h2>
          <p className="text-sm text-[var(--muted)] mt-0.5">Matched using your browsing and booking activity</p>
        </div>
        <button className="btn btn-primary shrink-0" onClick={handleLoadRecs} disabled={loading === "recs"}>
          {loading === "recs" ? "Loading…" : recs.length > 0 ? "Refresh" : "Load Recommendations"}
        </button>
      </div>

      {recs.length === 0 ? (
        <div className="card empty-state">
          <p className="serif text-xl text-[var(--ink)] mb-2">No recommendations yet</p>
          <p className="text-[var(--muted)] text-sm mb-5">Browse and interact with properties, then load recommendations.</p>
        </div>
      ) : (
        <>
          {recSource && <p className="text-xs text-[var(--muted)] mb-4">Source: <span className="font-medium">{recSource}</span></p>}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {recs.map((p, i) => (
              <div key={p.id} className="relative">
                <div className="absolute -top-2 -right-2 z-10">
                  <span className="badge badge-ai">AI Match</span>
                </div>
                {renderPropCard(p, i)}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );

  /* ── OWNER: Listings ───────────────────────────────── */
  const renderOwnerListings = () => (
    <div>
      <div className="flex items-center justify-between mb-5">
        <div>
          <h2 className="serif text-2xl text-[var(--ink)]">Your listings</h2>
          <p className="text-sm text-[var(--muted)]">
            {myProps.length} {myProps.length === 1 ? "property" : "properties"} · {myProps.filter(p => p.status !== "INACTIVE").length} active
          </p>
        </div>
        <button className="btn btn-primary" onClick={() => setShowAdd((s) => !s)}>
          {showAdd ? "Cancel" : "+ Add property"}
        </button>
      </div>

      {showAdd && (
        <div className="card p-6 mb-6 slide-up">
          <h3 className="serif text-xl text-[var(--ink)] mb-5">New listing</h3>
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <Label>Title *</Label>
              <input className="field" placeholder="e.g. Sunny 2BHK near Metro"
                value={newProp.title} onChange={(e) => setNewProp({ ...newProp, title: e.target.value })} />
            </div>
            <div>
              <Label>Location *</Label>
              <input className="field" placeholder="e.g. Koramangala, Bangalore"
                value={newProp.location} onChange={(e) => setNewProp({ ...newProp, location: e.target.value })} />
            </div>
            <div>
              <Label>Monthly Rent (₹) *</Label>
              <input className="field" type="number" placeholder="e.g. 18000"
                value={newProp.rent} onChange={(e) => setNewProp({ ...newProp, rent: e.target.value })} />
            </div>
            <div>
              <Label>Rooms *</Label>
              <select className="field" value={newProp.rooms} onChange={(e) => setNewProp({ ...newProp, rooms: e.target.value })}>
                <option value="1">1 BHK</option>
                <option value="2">2 BHK</option>
                <option value="3">3 BHK</option>
                <option value="4">4 BHK</option>
              </select>
            </div>
            <div className="sm:col-span-2">
              <Label>Description *</Label>
              <textarea className="field" rows={3} placeholder="Describe the property, nearby facilities…"
                value={newProp.description} onChange={(e) => setNewProp({ ...newProp, description: e.target.value })} />
            </div>
            <div className="sm:col-span-2">
              <Label>Amenities (comma-separated)</Label>
              <input className="field" placeholder="e.g. wifi, parking, gym, 24/7 water"
                value={newProp.amenities} onChange={(e) => setNewProp({ ...newProp, amenities: e.target.value })} />
            </div>
            <div className="sm:col-span-2">
              <Label>Street address (for map)</Label>
              <input className="field" placeholder="e.g. 12 MG Road, Koramangala, Bangalore"
                value={newProp.address} onChange={(e) => setNewProp({ ...newProp, address: e.target.value })} />
            </div>
            <div className="sm:col-span-2">
              <Label>Property images</Label>
              {/* Hidden native input — avoids "No file chosen" text and double-onChange bugs */}
              <input ref={newPropInputRef} type="file" multiple accept="image/*" className="hidden"
                onChange={(e) => {
                  if (!e.target.files || e.target.files.length === 0) return;
                  const added = Array.from(e.target.files);
                  setNewPropFiles((prev) => [...prev, ...added]);
                  setNewPropPreviews((prev) => [...prev, ...added.map((f) => URL.createObjectURL(f))]);
                  e.target.value = "";
                }} />
              <button type="button" className="btn btn-stone w-full"
                onClick={() => newPropInputRef.current?.click()}>
                + Add images {newPropFiles.length > 0 && `(${newPropFiles.length} selected)`}
              </button>
              {newPropPreviews.length > 0 && (
                <div className="flex flex-wrap gap-2 mt-3">
                  {newPropPreviews.map((src, i) => (
                    <div key={i} className="relative w-20 h-20 rounded-lg overflow-hidden border border-[var(--line)] shrink-0 group">
                      <img src={src} alt={`preview-${i}`} className="w-full h-full object-cover" />
                      <button type="button"
                        className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/60 text-white text-[10px] flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                        onClick={() => {
                          URL.revokeObjectURL(src);
                          setNewPropFiles((prev) => prev.filter((_, j) => j !== i));
                          setNewPropPreviews((prev) => prev.filter((_, j) => j !== i));
                        }}>✕</button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
          <div className="flex justify-end gap-3 mt-5 pt-5 border-t border-[var(--line)]">
            <button className="btn btn-stone" onClick={() => {
              setShowAdd(false);
              setNewProp({ title: "", description: "", location: "", rent: "", rooms: "1", amenities: "", address: "" });
              newPropPreviews.forEach((u) => URL.revokeObjectURL(u));
              setNewPropFiles([]); setNewPropPreviews([]);
            }}>Cancel</button>
            <button className="btn btn-primary" onClick={handleCreateProperty} disabled={loading === "createprop"}>
              {loading === "createprop" ? "Saving…" : "Save listing"}
            </button>
          </div>
        </div>
      )}

      {myProps.length === 0 && !showAdd ? (
        <div className="card empty-state">
          <p className="serif text-2xl text-[var(--ink)] mb-2">No listings yet</p>
          <p className="text-[var(--muted)] text-sm mb-5">Start by adding your first property.</p>
          <button className="btn btn-primary" onClick={() => setShowAdd(true)}>+ Add property</button>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {myProps.map((p, i) => (
            <div key={p.id} className="flex flex-col gap-0">
              <div className="relative">
                {renderPropCard(p, i)}
                {p.status === "INACTIVE" && (
                  <div className="absolute inset-0 rounded-2xl bg-white/70 flex items-center justify-center pointer-events-none">
                    <span className="badge badge-rejected text-sm px-3 py-1">Rented Out</span>
                  </div>
                )}
                <div className="absolute bottom-4 right-4 flex gap-1.5">
                  <button className="btn btn-xs btn-stone"
                    disabled={p.status === "INACTIVE"}
                    title={p.status === "INACTIVE" ? "Cannot edit a rented-out property" : undefined}
                    onClick={(e) => { e.stopPropagation(); handleEditProperty(p); }}>Edit</button>
                  <button
                    className="btn btn-xs btn-stone"
                    disabled={p.status === "INACTIVE"}
                    title={p.status === "INACTIVE" ? "Property is rented out" : undefined}
                    onClick={(e) => { e.stopPropagation(); setUploadPropId(uploadPropId === p.id ? null : p.id); setInlineFiles([]); setInlinePreviews([]); }}>
                    {uploadPropId === p.id ? "Cancel" : "Upload"}
                  </button>
                  <button className="btn btn-xs btn-danger" onClick={(e) => { e.stopPropagation(); handleDeleteProperty(p.id); }}>Delete</button>
                </div>
              </div>

              {/* Inline image upload — expands when owner clicks Upload Images */}
              {uploadPropId === p.id && p.status !== "INACTIVE" && (
                <div className="card rounded-t-none border-t-0 p-4 slide-up" style={{ borderTopLeftRadius: 0, borderTopRightRadius: 0 }}>
                  <p className="text-[11px] text-[var(--muted)] mb-2 font-semibold uppercase tracking-widest">Upload Property Images</p>
                  {/* Hidden native input */}
                  <input ref={inlineInputRef} type="file" multiple accept="image/*" className="hidden"
                    onChange={(e) => {
                      if (!e.target.files || e.target.files.length === 0) return;
                      const added = Array.from(e.target.files);
                      setInlineFiles((prev) => [...prev, ...added]);
                      setInlinePreviews((prev) => [...prev, ...added.map((f) => URL.createObjectURL(f))]);
                      e.target.value = "";
                    }} />
                  <button type="button" className="btn btn-stone w-full mb-3"
                    onClick={() => inlineInputRef.current?.click()}>
                    + Add images {inlineFiles.length > 0 && `(${inlineFiles.length} selected)`}
                  </button>
                  {inlinePreviews.length > 0 && (
                    <div className="flex flex-wrap gap-2 mb-3">
                      {inlinePreviews.map((src, i) => (
                        <div key={i} className="relative w-16 h-16 rounded-lg overflow-hidden border border-[var(--line)] shrink-0 group">
                          <img src={src} alt={`preview-${i}`} className="w-full h-full object-cover" />
                          <button type="button"
                            className="absolute top-1 right-1 w-5 h-5 rounded-full bg-black/60 text-white text-[10px] flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity"
                            onClick={() => {
                              URL.revokeObjectURL(src);
                              setInlineFiles((prev) => prev.filter((_, j) => j !== i));
                              setInlinePreviews((prev) => prev.filter((_, j) => j !== i));
                            }}>✕</button>
                        </div>
                      ))}
                    </div>
                  )}
                  <button className="btn btn-primary w-full"
                    onClick={() => handleInlineUpload(p.id)}
                    disabled={loading === `upload-${p.id}` || inlineFiles.length === 0}>
                    {loading === `upload-${p.id}` ? "Uploading & scanning…" : "Upload & Run Detection"}
                  </button>
                  <p className="text-[10px] text-[var(--muted)] mt-2">Images are shown to tenants and automatically checked for duplicates using perceptual hashing and AI vision.</p>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  /* ── OWNER: Booking requests ───────────────────────── */
  const renderOwnerBookings = () => (
    <div>
      <div className="mb-5">
        <h2 className="serif text-2xl text-[var(--ink)]">Booking requests</h2>
        <p className="text-sm text-[var(--muted)]">{pending} pending</p>
      </div>
      {bookings.length === 0 ? (
        <div className="card empty-state">
          <p className="serif text-xl text-[var(--ink)] mb-2">No requests yet</p>
          <p className="text-[var(--muted)] text-sm">Tenant requests will appear here once submitted.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {bookings.map((b) => (
            <div key={b.id} className="card p-5">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <button
                    className="font-semibold text-[var(--ink)] text-left hover:text-[var(--accent)] transition-colors underline-offset-2 hover:underline"
                    onClick={() => handleSelectProperty(b.property_id)}
                    title="View property listing"
                  >
                    {b.title}
                  </button>
                  <p className="text-sm text-[var(--muted)]">Tenant: {b.tenant_name ?? "—"}</p>
                  {b.message && <p className="text-xs text-[var(--body)] mt-1 italic">"{b.message}"</p>}
                  <p className="text-xs text-[var(--muted)] mt-0.5">{timeAgo(b.created_at)}</p>
                </div>
                <StatusBadge status={b.status} />
              </div>
              {b.status === "PENDING" && (
                <div className="flex gap-2 mt-4 pt-4 border-t border-[var(--line)]">
                  <button className="btn btn-sm btn-success" onClick={() => handleUpdateBooking(b.id, "ACCEPTED")} disabled={loading === `bk-${b.id}`}>Accept</button>
                  <button className="btn btn-sm btn-stone"   onClick={() => handleUpdateBooking(b.id, "REJECTED")} disabled={loading === `bk-${b.id}`}>Reject</button>
                </div>
              )}
              {b.status === "ACCEPTED" && (
                <div className="mt-4 pt-4 border-t border-[var(--line)]">
                  {reviewingTenantId === b.tenant_id ? (
                    <div className="space-y-3">
                      <div className="flex items-center gap-2">
                        <span className="text-[10px] font-bold uppercase tracking-[0.1em] text-[var(--muted)]">Rating</span>
                        {[1,2,3,4,5].map((n) => (
                          <button key={n} className={`text-lg ${n <= tenantReviewRating ? "text-[var(--accent)]" : "text-[var(--line)]"}`}
                            onClick={() => setTenantReviewRating(n)}>★</button>
                        ))}
                      </div>
                      <textarea className="field text-sm" rows={2} placeholder="Write your review…"
                        value={tenantReviewText} onChange={(e) => setTenantReviewText(e.target.value)} />
                      <div className="flex gap-2">
                        <button className="btn btn-sm btn-primary" disabled={!tenantReviewText.trim() || loading === "owner-review"}
                          onClick={() => handleOwnerReviewTenant(b.tenant_id, b.property_id)}>
                          {loading === "owner-review" ? "Submitting…" : "Submit review"}
                        </button>
                        <button className="btn btn-sm btn-stone" onClick={() => setReviewingTenantId(null)}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <button className="btn btn-sm btn-stone" onClick={() => { setReviewingTenantId(b.tenant_id); setTenantReviewText(""); setTenantReviewRating(5); }}>
                      Review tenant
                    </button>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );

  /* ── OWNER: Flagged listings ───────────────────────── */
  const renderOwnerFlagged = () => (
    <div>
      <div className="mb-5">
        <h2 className="serif text-2xl text-[var(--ink)]">Flagged listings</h2>
        <p className="text-sm text-[var(--muted)]">Potential duplicate or suspicious images detected by the system</p>
      </div>
      {flagged.length === 0 ? (
        <div className="card empty-state">
          <p className="serif text-xl text-[var(--ink)] mb-2">No flags raised</p>
          <p className="text-[var(--muted)] text-sm">All uploaded images passed duplicate detection checks.</p>
        </div>
      ) : (
        <div className="space-y-3">
          {flagged.map((f) => (
            <div key={f.id} className="card p-5" style={{ borderLeft: "3px solid var(--red)" }}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-semibold text-[var(--ink)] text-sm">{f.reason}</p>
                  <p className="text-xs text-[var(--muted)] mt-0.5">Property: {f.property_title ?? f.property_id.slice(0, 8) + "…"}</p>
                  <p className="text-xs text-[var(--muted)]">Source: {f.source} · {timeAgo(f.created_at)}</p>
                </div>
                <div className="text-right shrink-0">
                  <p className="text-2xl font-bold" style={{ color: "var(--red)" }}>{Math.round(f.score * 100)}%</p>
                  <p className="text-[10px] text-[var(--muted)]">confidence</p>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  /* ── Property detail panel ─────────────────────────── */
  const renderPanel = () => {
    if (!selected) return null;
    return (
      <>
        <div className="panel-backdrop" onClick={() => setSelected(null)} />
        <aside className="panel">
          {/* Panel header */}
          <div className="p-6 border-b border-[var(--line)] flex items-start justify-between gap-4 sticky top-0 z-10 bg-white">
            <div>
              <p className="text-[11px] text-[var(--muted)] mb-1">{selected.location}</p>
              <h2 className="serif text-2xl text-[var(--ink)] leading-tight">{selected.title}</h2>
              <p className="serif text-3xl font-semibold mt-2" style={{ color: "var(--accent)" }}>
                {fmtRent(selected.rent)}
                <span className="text-sm font-normal text-[var(--muted)] ml-1">/mo</span>
              </p>
            </div>
            <button className="btn btn-ghost btn-sm mt-1 shrink-0" onClick={() => setSelected(null)}>✕</button>
          </div>

          {/* Image gallery */}
          {selected.images && selected.images.length > 0 ? (
            <div className="relative">
              <div className="flex overflow-x-auto gap-2 p-4 snap-x snap-mandatory" style={{ scrollbarWidth: "none" }}>
                {selected.images.map((img) => (
                  <img
                    key={img.id}
                    src={`${API}${img.file_path}`}
                    alt={selected.title}
                    className="h-56 w-auto max-w-[85%] object-cover rounded-xl shrink-0 snap-start border border-[var(--line)]"
                  />
                ))}
              </div>
              {selected.images.length > 1 && (
                <p className="text-[10px] text-[var(--muted)] text-center pb-1">
                  {selected.images.length} photos — scroll to see more
                </p>
              )}
            </div>
          ) : (
            <div className="mx-4 mt-4 h-44 rounded-xl border border-dashed border-[var(--line)] flex items-center justify-center"
              style={{ background: "var(--surface-2)" }}>
              <p className="text-sm text-[var(--muted)]">No photos uploaded yet</p>
            </div>
          )}

          {/* Panel content */}
          <div className="p-6 space-y-7">

            {/* Basics */}
            <div>
              <div className="flex gap-2 mb-3">
                <span className="badge badge-tenant">{selected.rooms} BHK</span>
              </div>
              {selected.flagSummary && (
                <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 mb-3">
                  <p className="text-sm font-semibold text-red-700">Safety warning: this listing was flagged</p>
                  <p className="text-xs text-red-700 mt-1 leading-relaxed">
                    {selected.flagSummary.latestReason || "This seller/listing may be impersonating another listing. Please verify ownership before paying any amount."}
                  </p>
                  <p className="text-[11px] text-red-600 mt-1.5">
                    {selected.flagSummary.count} flag{selected.flagSummary.count === 1 ? "" : "s"} raised
                    {selected.flagSummary.maxScore != null ? ` · confidence ${Math.round(Number(selected.flagSummary.maxScore) * 100)}%` : ""}
                  </p>
                </div>
              )}
              <p className="text-sm text-[var(--body)] leading-relaxed">{selected.description}</p>
            </div>

            {/* Full owner profile (contact + reputation + reviews about owner) */}
            {selected.owner && (
              <div className="rounded-xl border border-[var(--line)] p-4 space-y-5" style={{ background: "var(--surface-2)" }}>
                <div>
                  <Label>Owner profile</Label>
                  <p className="text-[11px] text-[var(--muted)] mt-1 mb-3">Listed by — contact details and reputation from other users on the platform.</p>
                  <div className="flex gap-4">
                    {absoluteMediaUrl(selected.owner.avatar_url) ? (
                      <img
                        src={absoluteMediaUrl(selected.owner.avatar_url)!}
                        alt={selected.owner.name}
                        className="w-16 h-16 rounded-full object-cover border border-[var(--line)] shrink-0"
                      />
                    ) : (
                      <div
                        className="w-16 h-16 rounded-full border border-[var(--line)] shrink-0 flex items-center justify-center text-xl font-semibold text-[var(--muted)]"
                        style={{ background: "var(--surface)" }}
                        aria-hidden
                      >
                        {selected.owner.name.trim().charAt(0).toUpperCase() || "?"}
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 mb-1">
                        <p className="text-base font-semibold text-[var(--ink)]">{selected.owner.name}</p>
                        <span className="badge badge-owner text-[10px]">Owner</span>
                      </div>
                      {selected.owner.bio ? (
                        <p className="text-sm text-[var(--body)] leading-relaxed mb-3">{selected.owner.bio}</p>
                      ) : (
                        <p className="text-xs text-[var(--muted)] mb-3 italic">No bio yet.</p>
                      )}
                      <div className="flex flex-col sm:flex-row sm:flex-wrap gap-2 text-sm">
                        <a className="text-[var(--accent)] font-medium hover:underline break-all" href={`mailto:${selected.owner.email}`}>
                          {selected.owner.email}
                        </a>
                        <span className="hidden sm:inline text-[var(--line)]">·</span>
                        <a className="text-[var(--accent)] font-medium hover:underline whitespace-nowrap" href={`tel:${selected.owner.phone.replace(/\s/g, "")}`}>
                          {selected.owner.phone}
                        </a>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-[var(--line)] p-4" style={{ background: "var(--surface)" }}>
                  <Label>Reputation</Label>
                  <p className="text-xs text-[var(--muted)] mt-1 mb-3">Average star rating and reviews others have written about this owner (or about them as a tenant elsewhere on the platform).</p>
                  {(selected.owner.reviewStats?.count ?? 0) > 0 && selected.owner.reviewStats.avgRating != null ? (
                    <div className="flex flex-wrap items-baseline gap-3">
                      <span className="serif text-3xl font-semibold text-[var(--accent)]">
                        {Number(selected.owner.reviewStats.avgRating).toFixed(1)}
                      </span>
                      <span className="text-sm text-[var(--muted)]">
                        / 5 · {selected.owner.reviewStats.count} review{selected.owner.reviewStats.count === 1 ? "" : "s"}
                      </span>
                      <span className="text-lg text-[var(--accent)]">
                        {"★".repeat(Math.round(Number(selected.owner.reviewStats.avgRating)))}
                      </span>
                    </div>
                  ) : (
                    <p className="text-sm text-[var(--muted)]">No reviews yet for this owner.</p>
                  )}
                </div>

                {(selected.owner.reviewsReceived?.length ?? 0) > 0 && (
                  <div>
                    <Label>Reviews about this owner</Label>
                    <p className="text-[11px] text-[var(--muted)] mt-1 mb-2">
                      Each review may include AI sentiment (positive, neutral, or negative) when analysis has completed.
                    </p>
                    <div className="space-y-3 mt-2 max-h-64 overflow-y-auto pr-1">
                      {selected.owner.reviewsReceived.map((r) => (
                        <div key={r.id} className="rounded-lg border border-[var(--line)] p-3 text-xs" style={{ background: "var(--surface)" }}>
                          <div className="flex items-start justify-between gap-2 mb-1">
                            <div>
                              <span className="font-semibold text-[var(--ink)]">{r.reviewer_name}</span>
                              <span className="text-[10px] text-[var(--muted)] ml-2">{r.reviewer_role === "TENANT" ? "Tenant" : "Owner"}</span>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <span className="text-[var(--accent)]">{"★".repeat(r.rating)}{"☆".repeat(5 - r.rating)}</span>
                              {r.sentiment_label && r.sentiment_label !== "pending_analysis" && (
                                <span className={`badge text-[9px] ${
                                  r.sentiment_label === "positive" ? "badge-accepted"
                                    : r.sentiment_label === "negative" ? "badge-rejected" : "badge-pending"
                                }`}>{r.sentiment_label}</span>
                              )}
                            </div>
                          </div>
                          {r.property_title && (
                            <p className="text-[10px] text-[var(--muted)] mb-1">Re: {r.property_title}</p>
                          )}
                          <p className="text-[var(--body)] leading-relaxed">{r.text}</p>
                          <p className="text-[10px] text-[var(--muted)] mt-2">{timeAgo(r.created_at)}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Amenities */}
            {selected.amenities && selected.amenities.length > 0 && (
              <div>
                <Label>Amenities</Label>
                <div className="flex flex-wrap gap-2 mt-1">
                  {selected.amenities.map((a) => (
                    <span key={a} className="text-xs px-3 py-1 rounded-full border border-[var(--line)] text-[var(--body)]">{a}</span>
                  ))}
                </div>
              </div>
            )}

            {/* Area ratings — only show when at least one value exists */}
            {selected.areaRating && Object.values(selected.areaRating).some((v) => v != null) && (
              <div>
                <Label>Neighbourhood area score</Label>
                {selected.areaOverall && (
                  <div className="flex flex-wrap items-center gap-3 mt-2 mb-3 p-3 rounded-xl border border-[var(--line)]" style={{ background: "var(--surface-2)" }}>
                    <span className="text-sm text-[var(--muted)]">Overall:</span>
                    <span className={`badge text-xs ${
                      selected.areaOverall.label === "Good" ? "badge-accepted"
                        : selected.areaOverall.label === "Poor" ? "badge-rejected" : "badge-pending"
                    }`}>
                      {selected.areaOverall.label}
                    </span>
                    <span className="text-sm font-semibold text-[var(--ink)]">
                      {Number(selected.areaOverall.average).toFixed(1)} / 5
                    </span>
                    <span className="text-[11px] text-[var(--muted)]">(average of all factor ratings from tenants)</span>
                  </div>
                )}
                <p className="text-[11px] text-[var(--muted)] mb-2">Individual factors (1–5). Each bar is the average of all tenant ratings for this listing.</p>
                <div className="space-y-2.5 mt-1">
                  <ScoreBar label="Crime safety"  value={selected.areaRating.crime} />
                  <ScoreBar label="Cleanliness"   value={selected.areaRating.cleanliness} />
                  <ScoreBar label="Noise level"   value={selected.areaRating.noise} />
                  <ScoreBar label="Traffic"       value={selected.areaRating.traffic} />
                  <ScoreBar label="Water supply"  value={selected.areaRating.water} />
                </div>
              </div>
            )}

            {/* Map */}
            {selected.address ? (
              <div>
                <Label>Location map</Label>
                <iframe
                  className="w-full h-52 rounded-xl border border-[var(--line)] mt-1"
                  src={`https://maps.google.com/maps?q=${encodeURIComponent(selected.address)}&z=15&output=embed`}
                  loading="lazy"
                  title="Property map"
                />
              </div>
            ) : null}

            {/* Reviews */}
            {propReviews.length > 0 && (
              <div>
                <Label>Reviews ({propReviews.length})</Label>
                <p className="text-[11px] text-[var(--muted)] mb-2 leading-relaxed">
                  Each review is analysed automatically for <strong>sentiment</strong> (positive, neutral, or negative) using AI — look for the coloured label next to the star rating.
                </p>
                <div className="space-y-3 mt-2">
                  {propReviews.map((r) => (
                    <div key={r.id} className="rounded-xl border border-[var(--line)] p-3" style={{ background: "var(--surface-2)" }}>
                      <div className="flex items-start justify-between gap-2 mb-1">
                        <div>
                          <span className="text-sm font-semibold text-[var(--ink)]">{r.reviewer_name}</span>
                          <span className="text-[10px] text-[var(--muted)] ml-2">{timeAgo(r.created_at)}</span>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <span className="text-xs font-semibold text-[var(--accent)]">{"★".repeat(r.rating)}{"☆".repeat(5 - r.rating)}</span>
                          {r.sentiment_label && r.sentiment_label !== "pending_analysis" && (
                            <span className={`badge text-[10px] ${r.sentiment_label === "positive" ? "badge-accepted" : r.sentiment_label === "negative" ? "badge-rejected" : "badge-pending"}`}>
                              {r.sentiment_label}
                            </span>
                          )}
                        </div>
                      </div>
                      <p className="text-xs text-[var(--body)] leading-relaxed">{r.text}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <hr className="divider" />

            {/* Tenant actions */}
            {auth?.role === "TENANT" && (() => {
              const myBooking = bookings.find((b) => b.property_id === selected.id);
              return (
              <>
                {myBooking ? (
                  <div className="card p-4 text-center" style={{ background: "var(--surface-2)" }}>
                    <p className="text-sm text-[var(--muted)] mb-1.5">Your booking request</p>
                    <StatusBadge status={myBooking.status} />
                    {myBooking.status === "ACCEPTED" && (
                      <p className="text-xs text-[var(--muted)] mt-2">The owner has accepted your request. Expect a call soon.</p>
                    )}
                    {myBooking.status === "REJECTED" && (
                      <p className="text-xs text-[var(--muted)] mt-2">This request was not accepted. You can browse other listings.</p>
                    )}
                    {myBooking.status === "PENDING" && (
                      <p className="text-xs text-[var(--muted)] mt-2">Awaiting owner response.</p>
                    )}
                  </div>
                ) : selected.status === "INACTIVE" ? (
                  <div className="card p-4 text-center" style={{ background: "var(--surface-2)" }}>
                    <span className="badge badge-rejected mb-2">Rented Out</span>
                    <p className="text-xs text-[var(--muted)] mt-2">This property is no longer available for booking.</p>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div>
                      <Label>Message to owner (optional)</Label>
                      <textarea className="field text-sm" rows={2}
                        placeholder="E.g. I'd like to schedule a visit this weekend…"
                        value={bookingMessage}
                        onChange={(e) => setBookingMessage(e.target.value)} />
                    </div>
                    <button className="btn btn-primary w-full"
                      onClick={() => handleBook(selected.id)}
                      disabled={loading === `book-${selected.id}`}>
                      {loading === `book-${selected.id}` ? "Sending request…" : "Request Booking"}
                    </button>
                  </div>
                )}

                <div>
                  <Label>Leave a review</Label>
                  <div className="space-y-3 mt-1">
                    <div className="flex gap-2">
                      {[1, 2, 3, 4, 5].map((n) => (
                        <button key={n}
                          className={`text-2xl transition-transform hover:scale-110 leading-none ${reviewRating >= n ? "opacity-100" : "opacity-25"}`}
                          style={{ color: "var(--accent)" }}
                          onClick={() => setReviewRating(n)}>★</button>
                      ))}
                    </div>
                    <textarea className="field" rows={3} placeholder="Share your experience with this property…"
                      value={reviewText} onChange={(e) => setReviewText(e.target.value)} />

                    <div>
                      <Label>Rate the area</Label>
                      <div className="grid grid-cols-5 gap-2 mt-1">
                        {(Object.keys(areaRatings) as (keyof typeof areaRatings)[]).map((k) => (
                          <div key={k} className="text-center">
                            <p className="text-[10px] text-[var(--muted)] capitalize mb-1">{k}</p>
                            <select className="field text-xs px-1 py-1 text-center"
                              value={areaRatings[k]}
                              onChange={(e) => setAreaRatings({ ...areaRatings, [k]: Number(e.target.value) })}>
                              {[1,2,3,4,5].map((n) => <option key={n} value={n}>{n}</option>)}
                            </select>
                          </div>
                        ))}
                      </div>
                    </div>

                    <button className="btn btn-stone w-full"
                      onClick={handleSubmitReview}
                      disabled={loading === "review"}>
                      {loading === "review" ? "Submitting…" : "Submit Review & Area Rating"}
                    </button>
                  </div>
                </div>
              </>
            );
            })()}

            {/* Owner: quick view info in panel */}
            {auth?.role === "OWNER" && (
              <div className="card p-4" style={{ background: "var(--surface-2)" }}>
                <p className="text-xs text-[var(--muted)]">
                  To upload images for duplicate detection, use the <strong>Upload Images</strong> button on the property card in your listings.
                </p>
              </div>
            )}
          </div>
        </aside>
      </>
    );
  };

  /* ── Main render ─────────────────────────────────────── */
  return (
    <div style={{ minHeight: "100vh", background: "var(--bg)" }}>

      {/* Toast */}
      {toast.msg && (
        <div className={`fixed bottom-6 right-6 z-[100] max-w-xs px-5 py-3.5 rounded-xl shadow-xl text-sm font-medium fade-in ${toast.err ? "text-white" : "text-white"}`}
          style={{ background: toast.err ? "var(--red)" : "var(--ink)" }}>
          {toast.msg}
        </div>
      )}

      {!auth ? renderLanding() : (
        <>
          {renderHeader()}

          <main className="max-w-7xl mx-auto px-6 lg:px-10 py-8">

            {auth.role === "TENANT" ? (
              <>
                <div className="mb-7 slide-up">
                  <h1 className="serif text-3xl text-[var(--ink)]">Good day, {auth.name.split(" ")[0]}.</h1>
                  <p className="text-[var(--muted)] text-sm mt-1">Browse listings, manage your bookings, or see your personalised matches.</p>
                </div>

                <div className="tab-bar max-w-xs mb-8">
                  <button className={`tab ${tenantTab === "browse" ? "active" : ""}`} onClick={() => setTenantTab("browse")}>Browse</button>
                  <button className={`tab ${tenantTab === "bookings" ? "active" : ""}`} onClick={() => setTenantTab("bookings")}>
                    Bookings {bookings.length > 0 ? `(${bookings.length})` : ""}
                  </button>
                  <button className={`tab ${tenantTab === "recs" ? "active" : ""}`} onClick={() => setTenantTab("recs")}>For You</button>
                </div>

                {tenantTab === "browse"   && renderTenantBrowse()}
                {tenantTab === "bookings" && renderTenantBookings()}
                {tenantTab === "recs"     && renderTenantRecs()}
              </>
            ) : (
              <>
                <div className="mb-7 slide-up">
                  <h1 className="serif text-3xl text-[var(--ink)]">Owner Dashboard</h1>
                  <p className="text-[var(--muted)] text-sm mt-1">Manage your listings, review booking requests, and monitor flagged images.</p>
                </div>

                <div className="tab-bar max-w-xs mb-8">
                  <button className={`tab ${ownerTab === "listings" ? "active" : ""}`} onClick={() => setOwnerTab("listings")}>
                    Listings {myProps.length > 0 ? `(${myProps.length})` : ""}
                  </button>
                  <button className={`tab ${ownerTab === "bookings" ? "active" : ""}`} onClick={() => setOwnerTab("bookings")}>
                    Requests {pending > 0 ? `(${pending})` : ""}
                  </button>
                  <button className={`tab ${ownerTab === "flagged" ? "active" : ""}`} onClick={() => setOwnerTab("flagged")}>
                    Flagged {flagged.length > 0 ? `(${flagged.length})` : ""}
                  </button>
                </div>

                {ownerTab === "listings" && renderOwnerListings()}
                {ownerTab === "bookings" && renderOwnerBookings()}
                {ownerTab === "flagged"  && renderOwnerFlagged()}
              </>
            )}
          </main>
        </>
      )}

      {renderPanel()}

      {/* ── Profile modal ── */}
      {showProfile && profileInsight && (
        <>
          <div className="fixed inset-0 z-40 bg-black/30" onClick={() => setShowProfile(false)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="card w-full max-w-lg max-h-[90vh] overflow-y-auto p-6 slide-up">
              <div className="flex items-center justify-between mb-5">
                <h2 className="serif text-xl text-[var(--ink)]">My Profile</h2>
                <button className="btn btn-ghost btn-sm" onClick={() => setShowProfile(false)}>✕</button>
              </div>

              <div className="rounded-xl border border-[var(--line)] p-4 mb-5" style={{ background: "var(--surface-2)" }}>
                <Label>Your reputation</Label>
                <p className="text-xs text-[var(--muted)] mt-1 mb-3">Average star rating and reviews others have written about you (as owner or tenant).</p>
                {profileInsight.reviewStats.count > 0 ? (
                  <div className="flex flex-wrap items-baseline gap-3">
                    <span className="serif text-3xl font-semibold text-[var(--accent)]">
                      {Number(profileInsight.reviewStats.avgRating).toFixed(1)}
                    </span>
                    <span className="text-sm text-[var(--muted)]">/ 5 · {profileInsight.reviewStats.count} review{profileInsight.reviewStats.count === 1 ? "" : "s"}</span>
                    <span className="text-lg text-[var(--accent)]">{"★".repeat(Math.round(Number(profileInsight.reviewStats.avgRating)))}</span>
                  </div>
                ) : (
                  <p className="text-sm text-[var(--muted)]">No reviews yet. When someone rates you, it will show here.</p>
                )}
              </div>

              {profileInsight.reviewsReceived.length > 0 && (
                <div className="mb-5">
                  <Label>Reviews about you</Label>
                  <div className="space-y-2 mt-2 max-h-48 overflow-y-auto pr-1">
                    {profileInsight.reviewsReceived.map((r) => (
                      <div key={r.id} className="rounded-lg border border-[var(--line)] p-3 text-xs" style={{ background: "var(--surface)" }}>
                        <div className="flex items-start justify-between gap-2 mb-1">
                          <span className="font-semibold text-[var(--ink)]">{r.reviewer_name}</span>
                          <span className="text-[var(--accent)] shrink-0">{"★".repeat(r.rating)}{"☆".repeat(5 - r.rating)}</span>
                        </div>
                        {r.property_title && (
                          <p className="text-[10px] text-[var(--muted)] mb-1">Re: {r.property_title}</p>
                        )}
                        <p className="text-[var(--body)] leading-relaxed">{r.text}</p>
                        <div className="flex items-center justify-between mt-2">
                          <span className="text-[10px] text-[var(--muted)]">{timeAgo(r.created_at)}</span>
                          {r.sentiment_label && r.sentiment_label !== "pending_analysis" && (
                            <span className={`badge text-[9px] ${
                              r.sentiment_label === "positive" ? "badge-accepted" : r.sentiment_label === "negative" ? "badge-rejected" : "badge-pending"
                            }`}>{r.sentiment_label}</span>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div className="space-y-4 pt-2 border-t border-[var(--line)]">
                <div><Label>Name</Label>
                  <input className="field" value={profileForm.name} onChange={(e) => setProfileForm({ ...profileForm, name: e.target.value })} />
                </div>
                <div><Label>Phone</Label>
                  <input className="field" type="tel" value={profileForm.phone} onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })} />
                </div>
                <div><Label>Bio</Label>
                  <textarea className="field" rows={3} placeholder="A short bio…" value={profileForm.bio} onChange={(e) => setProfileForm({ ...profileForm, bio: e.target.value })} />
                </div>
              </div>
              <div className="flex justify-end gap-3 mt-5 pt-5 border-t border-[var(--line)]">
                <button className="btn btn-stone" onClick={() => setShowProfile(false)}>Close</button>
                <button className="btn btn-primary" onClick={handleSaveProfile} disabled={loading === "profile-save"}>
                  {loading === "profile-save" ? "Saving…" : "Save changes"}
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* ── Edit property modal ── */}
      {editPropId && (
        <>
          <div className="fixed inset-0 z-40 bg-black/30" onClick={() => setEditPropId(null)} />
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto">
            <div className="card w-full max-w-2xl p-6 slide-up my-8">
              <div className="flex items-center justify-between mb-5">
                <h2 className="serif text-xl text-[var(--ink)]">Edit listing</h2>
                <button className="btn btn-ghost btn-sm" onClick={() => setEditPropId(null)}>✕</button>
              </div>
              <div className="grid sm:grid-cols-2 gap-4">
                <div><Label>Title *</Label>
                  <input className="field" value={editProp.title} onChange={(e) => setEditProp({ ...editProp, title: e.target.value })} />
                </div>
                <div><Label>Location *</Label>
                  <input className="field" value={editProp.location} onChange={(e) => setEditProp({ ...editProp, location: e.target.value })} />
                </div>
                <div><Label>Monthly Rent (₹) *</Label>
                  <input className="field" type="number" value={editProp.rent} onChange={(e) => setEditProp({ ...editProp, rent: e.target.value })} />
                </div>
                <div><Label>Rooms *</Label>
                  <select className="field" value={editProp.rooms} onChange={(e) => setEditProp({ ...editProp, rooms: e.target.value })}>
                    <option value="1">1 BHK</option><option value="2">2 BHK</option>
                    <option value="3">3 BHK</option><option value="4">4 BHK</option>
                  </select>
                </div>
                <div className="sm:col-span-2"><Label>Description *</Label>
                  <textarea className="field" rows={3} value={editProp.description} onChange={(e) => setEditProp({ ...editProp, description: e.target.value })} />
                </div>
                <div className="sm:col-span-2"><Label>Amenities (comma-separated)</Label>
                  <input className="field" value={editProp.amenities} onChange={(e) => setEditProp({ ...editProp, amenities: e.target.value })} />
                </div>
                <div className="sm:col-span-2"><Label>Street address (for map)</Label>
                  <input className="field" value={editProp.address} onChange={(e) => setEditProp({ ...editProp, address: e.target.value })} />
                </div>
              </div>
              <div className="flex justify-end gap-3 mt-5 pt-5 border-t border-[var(--line)]">
                <button className="btn btn-stone" onClick={() => setEditPropId(null)}>Cancel</button>
                <button className="btn btn-primary" onClick={handleSaveEdit} disabled={loading === "editprop"}>
                  {loading === "editprop" ? "Saving…" : "Save changes"}
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
