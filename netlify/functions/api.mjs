// Nihalani's vault API. One Netlify Function, files + index kept in Netlify Blobs.
// Auth: single family password (APP_PASSWORD env var) -> signed HttpOnly cookie.
import { getStore } from "@netlify/blobs";
import crypto from "node:crypto";

export const config = { path: "/api/*" };

const MAX_BYTES = 5 * 1024 * 1024; // single request limit (Netlify Functions allow ~6 MB)
const MAX_CHUNKS = 12;             // larger files are uploaded in pieces of up to 4.5 MB
const MAX_PART = 4.5 * 1024 * 1024;
const UUID = /^[0-9a-f-]{36}$/;
const COOKIE = "nv_session";
const SESSION_DAYS = 30;
const CATEGORIES = [
  "identity", "certificates", "insurance", "vehicle", "financial",
  "tax", "property", "medical", "legal", "other",
];

const env = (k) => Netlify.env.get(k);
const secret = () => env("SESSION_SECRET") || env("APP_PASSWORD") || "";

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });

const sign = (payload) =>
  crypto.createHmac("sha256", secret()).update(payload).digest("base64url");

function makeToken() {
  const exp = Date.now() + SESSION_DAYS * 86400000;
  return `${exp}.${sign(String(exp))}`;
}

function isAuthed(req) {
  if (!env("APP_PASSWORD")) return true; // open mode: no password configured
  if (!secret()) return false;
  const m = (req.headers.get("cookie") || "").match(new RegExp(`${COOKIE}=([^;]+)`));
  if (!m) return false;
  const [exp, sig] = m[1].split(".");
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const good = sign(exp);
  const a = Buffer.from(sig), b = Buffer.from(good);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function safeEqual(a, b) {
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

const clean = (s, max) => String(s ?? "").trim().slice(0, max);

const DEFAULT_MEMBERS = []; // members are added from the app, not kept in the code
const DATE_TYPES = ["valid", "issued", "renewal"];

function cleanMeta(m) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(m.date || "") ? m.date : "";
  return {
    title: clean(m.title, 120) || "Untitled",
    idnumber: clean(m.idnumber, 80),
    member: clean(m.member, 60),
    category: CATEGORIES.includes(m.category) ? m.category : "other",
    date,
    dateType: date ? (DATE_TYPES.includes(m.dateType) ? m.dateType : "valid") : "",
    notes: clean(m.notes, 500),
  };
}

export default async (req) => {
  const url = new URL(req.url);
  const path = url.pathname.replace(/^\/api/, "").replace(/\/+$/, "") || "/";
  const method = req.method;

  const files = getStore({ name: "vault-files", consistency: "strong" });
  const meta = getStore({ name: "vault-meta", consistency: "strong" });

  // ---------- auth routes ----------
  if (path === "/login" && method === "POST") {
    if (!env("APP_PASSWORD")) return json({ error: "APP_PASSWORD is not set on the server." }, 500);
    const body = await req.json().catch(() => ({}));
    if (!safeEqual(body.password ?? "", env("APP_PASSWORD"))) {
      await new Promise((r) => setTimeout(r, 800)); // slow down guessing
      return json({ error: "Wrong password" }, 401);
    }
    return json({ ok: true }, 200, {
      "set-cookie": `${COOKIE}=${makeToken()}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86400}`,
    });
  }
  if (path === "/logout" && method === "POST") {
    return json({ ok: true }, 200, {
      "set-cookie": `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
    });
  }
  if (path === "/session") return json({ authed: isAuthed(req), open: !env("APP_PASSWORD") });

  if (!isAuthed(req)) return json({ error: "Not signed in" }, 401);

  const readIndex = async () => (await meta.get("index", { type: "json" })) || [];
  const readSettings = async () =>
    (await meta.get("settings", { type: "json" })) || { members: DEFAULT_MEMBERS };

  // ---------- settings (family members) ----------
  if (path === "/settings" && method === "GET") return json(await readSettings());
  if (path === "/settings" && method === "PUT") {
    const body = await req.json().catch(() => ({}));
    const members = [...new Set((body.members || []).map((m) => clean(m, 60)).filter(Boolean))].slice(0, 40);
    await meta.setJSON("settings", { members });
    return json({ members });
  }

  // ---------- documents ----------
  if (path === "/docs" && method === "GET") return json(await readIndex());

  if (path === "/docs" && method === "POST") {
    let m;
    try { m = JSON.parse(decodeURIComponent(req.headers.get("x-meta") || "{}")); }
    catch { return json({ error: "Bad metadata" }, 400); }
    const buf = await req.arrayBuffer();
    if (!buf.byteLength) return json({ error: "Empty file" }, 400);
    if (buf.byteLength > MAX_BYTES) return json({ error: "File is larger than 5 MB" }, 413);

    const id = crypto.randomUUID();
    const doc = {
      id,
      ...cleanMeta(m),
      filename: clean(m.filename, 160) || "document",
      type: clean(m.type, 100) || "application/octet-stream",
      size: buf.byteLength,
      added: new Date().toISOString(),
    };
    await files.set(id, buf);
    const index = await readIndex();
    index.push(doc);
    await meta.setJSON("index", index);
    return json(doc, 201);
  }

  // Large files: the browser sends numbered pieces, then asks us to finish the document.
  if (path === "/docs/chunk" && method === "POST") {
    const id = url.searchParams.get("id") || "", i = Number(url.searchParams.get("i"));
    if (!UUID.test(id) || !Number.isInteger(i) || i < 0 || i >= MAX_CHUNKS) return json({ error: "Bad chunk" }, 400);
    const buf = await req.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > MAX_PART) return json({ error: "Bad chunk size" }, 400);
    await files.set(`${id}.${i}`, buf);
    return json({ ok: true });
  }
  if (path === "/docs/finish" && method === "POST") {
    const m = await req.json().catch(() => null);
    const chunks = Number(m?.chunks);
    if (!m || !UUID.test(m.id || "") || !Number.isInteger(chunks) || chunks < 1 || chunks > MAX_CHUNKS) return json({ error: "Bad request" }, 400);
    let size = 0;
    for (let i = 0; i < chunks; i++) {
      const info = await files.getMetadata(`${m.id}.${i}`);
      if (!info) return json({ error: `Part ${i + 1} is missing; please retry` }, 400);
    }
    size = Math.max(0, Number(m.size) || 0);
    const doc = {
      id: m.id, ...cleanMeta(m), chunks,
      filename: clean(m.filename, 160) || "document",
      type: clean(m.type, 100) || "application/octet-stream",
      size, added: new Date().toISOString(),
    };
    const index = await readIndex();
    if (!index.some((d) => d.id === doc.id)) index.push(doc);
    await meta.setJSON("index", index);
    return json(doc, 201);
  }

  const mDoc = path.match(/^\/docs\/([0-9a-f-]{36})(\/file)?$/);
  if (mDoc) {
    const id = mDoc[1];
    const index = await readIndex();
    const doc = index.find((d) => d.id === id);
    if (!doc) return json({ error: "Not found" }, 404);

    if (mDoc[2] && method === "GET") {
      let key = id;
      if (doc.chunks) {
        const part = Number(url.searchParams.get("part"));
        if (!Number.isInteger(part) || part < 0 || part >= doc.chunks) return json({ error: "This file comes in parts; request ?part=N" }, 400);
        key = `${id}.${part}`;
      }
      const data = await files.get(key, { type: "arrayBuffer" });
      if (!data) return json({ error: "File missing" }, 404);
      const download = url.searchParams.get("download") === "1";
      const previewable = /^(application\/pdf|image\/(png|jpe?g|gif|webp))$/.test(doc.type);
      const inline = previewable && !download;
      const name = encodeURIComponent(doc.filename);
      const headers = {
        "content-type": previewable ? doc.type : "application/octet-stream",
        "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${name}`,
        "cache-control": "private, no-store",
        "x-content-type-options": "nosniff",
      };
      if (doc.type !== "application/pdf") headers["content-security-policy"] = "sandbox";
      return new Response(data, { headers });
    }

    if (!mDoc[2] && method === "PATCH") {
      const body = await req.json().catch(() => ({}));
      Object.assign(doc, cleanMeta({ ...doc, ...body }));
      await meta.setJSON("index", index);
      return json(doc);
    }

    if (!mDoc[2] && method === "DELETE") {
      if (doc.chunks) for (let i = 0; i < doc.chunks; i++) await files.delete(`${id}.${i}`);
      else await files.delete(id);
      await meta.setJSON("index", index.filter((d) => d.id !== id));
      return json({ ok: true });
    }
  }

  return json({ error: "Not found" }, 404);
};
