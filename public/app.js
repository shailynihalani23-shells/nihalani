"use strict";
const CATS = [
  { id: "identity",     name: "Identity Cards" },
  { id: "certificates", name: "Certificates" },
  { id: "insurance",    name: "Insurance" },
  { id: "vehicle",      name: "Vehicle Documents" },
  { id: "financial",    name: "Audit & Financial Reports" },
  { id: "tax",          name: "Tax" },
  { id: "property",     name: "Property" },
  { id: "medical",      name: "Medical" },
  { id: "legal",        name: "Legal" },
  { id: "other",        name: "Other" },
];
const DATE_LABEL = { valid: "Valid till", renewal: "Renewal due", issued: "Issued on" };
const DEFAULT_MEMBERS = []; // family members are added from the app (Manage) or by bulk import, never kept in the code
const catOf = (id) => CATS.find((c) => c.id === id) || CATS[CATS.length - 1];
const $ = (id) => document.getElementById(id);

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "class") e.className = v;
    else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k);
  return e;
}

const state = { docs: [], members: [], cat: "all", member: "all", q: "", editing: null };

/* ---------- API (an in-memory demo is used only when previewing on localhost without the backend) ---------- */
const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);
let demo = null;
function makeDemo() {
  const mk = (title, category, member, idnumber, date, dateType) => ({
    id: crypto.randomUUID(), title, category, member, idnumber: idnumber || "", date: date || "", dateType: date ? dateType : "",
    notes: "", filename: title + ".pdf", type: "application/pdf", size: 120000, added: new Date().toISOString(),
  });
  return { authed: false, members: ["Member One", "Member Two"], docs: [
    mk("Aadhaar Card", "identity", "Member One", "XXXX XXXX 1234"),
    mk("PAN Card", "identity", "Member One", "ABCDE1234F"),
    mk("Passport", "identity", "Member Two", "Z1234567", "2031-03-14", "valid"),
    mk("Health Insurance Policy", "insurance", "Member Two", "POL-45821-77", "2027-01-05", "renewal"),
    mk("Car RC Book", "vehicle", "", "GJ 01 AB 1234", "2026-12-30", "valid"),
    mk("Audit Report FY 2024-25", "financial", "", "", "2025-09-30", "issued"),
  ] };
}
async function api(path, opts = {}) {
  if (demo) return demoApi(path, opts);
  let res;
  try { res = await fetch("/api" + path, { credentials: "same-origin", ...opts }); }
  catch (e) { if (isLocal) { demo = makeDemo(); return demoApi(path, opts); } throw e; }
  if (isLocal && res.status === 404 && path === "/session") { demo = makeDemo(); return demoApi(path, opts); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) { const err = new Error(data.error || res.statusText); err.status = res.status; throw err; }
  return data;
}
async function demoApi(path, opts) {
  const m = opts.method || "GET";
  if (path === "/session") return { authed: demo.authed };
  if (path === "/login") { demo.authed = true; return { ok: true }; }
  if (path === "/logout") { demo.authed = false; return { ok: true }; }
  if (path === "/settings") { if (m === "PUT") demo.members = JSON.parse(opts.body).members; return { members: demo.members }; }
  if (path === "/docs" && m === "GET") return demo.docs;
  if (path === "/docs" && m === "POST") {
    const meta = JSON.parse(decodeURIComponent(opts.headers["x-meta"]));
    const doc = { id: crypto.randomUUID(), ...meta, size: opts.body.size, added: new Date().toISOString() };
    demo.docs.push(doc); return doc;
  }
  if (path.startsWith("/docs/chunk")) return { ok: true };
  if (path === "/docs/finish") { const meta = JSON.parse(opts.body); const doc = { ...meta, added: new Date().toISOString() }; demo.docs.push(doc); return doc; }
  const id = path.split("/")[2], doc = demo.docs.find((x) => x.id === id);
  if (m === "PATCH") { Object.assign(doc, JSON.parse(opts.body)); return doc; }
  if (m === "DELETE") { demo.docs = demo.docs.filter((x) => x.id !== id); return { ok: true }; }
  return {};
}

/* ---------- large-file support: upload and download in pieces ---------- */
const PART = 3 * 1024 * 1024, SINGLE_MAX = 3 * 1024 * 1024, TOTAL_MAX = 40 * 1024 * 1024;
async function uploadDoc(file, meta) {
  if (file.size > TOTAL_MAX) throw new Error("File is larger than 40 MB.");
  const type = file.type || guessType(file.name);
  if (file.size <= SINGLE_MAX) {
    return api("/docs", { method: "POST", body: file,
      headers: { "x-meta": encodeURIComponent(JSON.stringify({ ...meta, filename: file.name, type })), "content-type": "application/octet-stream" } });
  }
  const id = crypto.randomUUID(), n = Math.ceil(file.size / PART);
  for (let i = 0; i < n; i++) {
    const piece = file.slice(i * PART, (i + 1) * PART);
    for (let attempt = 1; ; attempt++) {
      try { await api(`/docs/chunk?id=${id}&i=${i}`, { method: "POST", body: piece, headers: { "content-type": "application/octet-stream" } }); break; }
      catch (e) { if (attempt >= 5) throw e; await new Promise((r) => setTimeout(r, 1000 * attempt)); }
    }
  }
  for (let attempt = 1; ; attempt++) {
    try {
      return await api("/docs/finish", { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...meta, id, chunks: n, size: file.size, filename: file.name, type }) });
    } catch (e) { if (attempt >= 3) throw e; await new Promise((r) => setTimeout(r, 800 * attempt)); }
  }
}
function guessType(name) {
  const e = name.split(".").pop().toLowerCase();
  return { pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp" }[e] || "application/octet-stream";
}
const previewable = (t) => /^(application\/pdf|image\/(png|jpe?g|gif|webp))$/.test(t);
const fileUrl = (d, dl) => `/api/docs/${d.id}/file${dl ? "?download=1" : ""}`;
async function assemble(d) {
  const parts = [];
  for (let i = 0; i < d.chunks; i++) {
    const r = await fetch(`/api/docs/${d.id}/file?part=${i}`, { credentials: "same-origin" });
    if (!r.ok) throw new Error("Could not load the file. Please try again.");
    parts.push(await r.arrayBuffer());
  }
  return new Blob(parts, { type: previewable(d.type) ? d.type : "application/octet-stream" });
}
async function saveFile(d) {
  try {
    toast("Preparing download…");
    const url = URL.createObjectURL(await assemble(d));
    const a = el("a", { href: url, download: d.filename }); document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (err) { toast(err.message); }
}

/* ---------- helpers ---------- */
function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.classList.add("show");
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove("show"), 2600);
}
const fmtDate = (s) => new Date(s + "T00:00:00").toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
const daysLeft = (s) => Math.ceil((new Date(s + "T00:00:00") - new Date().setHours(0, 0, 0, 0)) / 86400000);
const dash = () => el("span", { class: "dash" }, "—");
const watches = (d) => d.date && d.dateType !== "issued";

/* ---------- boot / auth ---------- */
async function boot() {
  try {
    const s = await api("/session");
    state.open = !!s.open;
    if (state.open) $("logoutBtn").classList.add("hidden");
    s.authed ? await enter() : $("login").classList.remove("hidden");
  } catch { $("login").classList.remove("hidden"); $("loginErr").textContent = "Cannot reach the server."; }
}
$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault(); $("loginErr").textContent = "";
  try {
    await api("/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password: $("pw").value }) });
    $("pw").value = ""; await enter();
  } catch (err) { $("loginErr").textContent = err.message; }
});
$("logoutBtn").addEventListener("click", async () => { await api("/logout", { method: "POST" }).catch(() => {}); location.reload(); });
async function enter() { $("login").classList.add("hidden"); $("app").classList.remove("hidden"); await load(); }
async function load() {
  try {
    const [docs, settings] = await Promise.all([api("/docs"), api("/settings")]);
    state.docs = docs; state.members = settings.members?.length ? settings.members : DEFAULT_MEMBERS;
    render();
  } catch (err) { if (err.status === 401) return location.reload(); toast(err.message); }
}

/* ---------- render ---------- */
function matches(d) {
  const q = state.q.toLowerCase();
  return (state.cat === "all" || d.category === state.cat) &&
    (state.member === "all" || d.member === state.member) &&
    (!q || [d.title, d.idnumber, d.member, d.notes, d.filename].join(" ").toLowerCase().includes(q));
}
function navBtn(label, count, on, fn) {
  return el("button", { class: on ? "on" : "", onclick: fn }, label, el("span", { class: "n" }, String(count)));
}
function render() {
  $("cats").replaceChildren(
    navBtn("All documents", state.docs.length, state.cat === "all", () => pick("cat", "all")),
    ...CATS.map((c) => navBtn(c.name, state.docs.filter((d) => d.category === c.id).length, state.cat === c.id, () => pick("cat", c.id))));
  $("members").replaceChildren(
    navBtn("Everyone", state.docs.length, state.member === "all", () => pick("member", "all")),
    ...state.members.map((m) => navBtn(m, state.docs.filter((d) => d.member === m).length, state.member === m, () => pick("member", m))));

  const list = state.docs.filter(matches).sort((a, b) => a.title.localeCompare(b.title));
  const groups = CATS.filter((c) => state.cat === "all" ? list.some((d) => d.category === c.id) : c.id === state.cat);
  const blocks = groups.map((c) => {
    const rows = list.filter((d) => d.category === c.id);
    return el("section", { class: "group" },
      el("h2", {}, c.name, el("small", {}, `${rows.length} document${rows.length === 1 ? "" : "s"}`)),
      rows.length ? table(rows) : el("p", { class: "empty" }, "No documents in this category yet."));
  });
  $("register").replaceChildren(...blocks);
  $("empty").classList.toggle("hidden", blocks.length > 0);

  $("banner").replaceChildren(
    ...(state.open && !demo ? [el("div", { class: "alert" }, "No password is set. Anyone with this link can view, download and delete these documents. Set APP_PASSWORD in Netlify to protect them.")] : []));
}
function pick(key, val) { state[key] = val; $("side").classList.remove("open"); $("scrim").classList.remove("on"); render(); }

function table(rows) {
  return el("table", {},
    el("thead", {}, el("tr", {}, ...["Document", "ID number", "Member", "Date", ""].map((h) => el("th", {}, h)))),
    el("tbody", {}, ...rows.map(row)));
}
function row(d) {
  const left = watches(d) ? daysLeft(d.date) : null;
  const cls = left === null ? "" : left < 0 ? " bad" : left <= 45 ? " warn" : "";
  return el("tr", {},
    el("td", { class: "name" }, d.title, d.notes ? el("span", { class: "note" }, d.notes) : null),
    el("td", { class: "idn", "data-l": "ID number" }, d.idnumber || dash()),
    el("td", { "data-l": "Member" }, d.member || dash()),
    el("td", { class: "date" + cls, "data-l": "Date" }, d.date ? [el("span", { class: "dl" }, DATE_LABEL[d.dateType] || "Date"), fmtDate(d.date)] : dash()),
    el("td", { class: "act" },
      ib("View", ICON.view, { onclick: () => view(d), class: "ib primary" }), 
      d.chunks
        ? ib("Download", ICON.down, { onclick: () => saveFile(d), class: "ib" })
        : ib("Download", ICON.down, { href: fileUrl(d, true), download: d.filename, class: "ib" }, "a"),
      ib("Edit", ICON.edit, { onclick: () => openForm(d), class: "ib" }),
      ib("Delete", ICON.del, { onclick: () => remove(d), class: "ib danger" })));
}
const ICON = {
  view: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  down: '<path d="M12 4v11m0 0l-4.5-4.5M12 15l4.5-4.5M5 19h14"/>',
  edit: '<path d="M4 20h4L19 9a2.1 2.1 0 00-3-3L5 17v3zM14 7l3 3"/>',
  del: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10 11v5M14 11v5"/>',
};
function ib(label, path, props, tag = "button") {
  const n = el(tag, { ...props, title: label, "aria-label": label });
  n.innerHTML = `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
  return n;
}

/* ---------- view ---------- */
let viewUrl = null;
async function view(d) {
  $("viewTitle").textContent = d.title;
  const dl = $("viewDownload");
  dl.onclick = d.chunks ? (e) => { e.preventDefault(); saveFile(d); } : null;
  dl.href = d.chunks ? "#" : fileUrl(d, true);
  dl.setAttribute("download", d.filename);
  const body = $("viewBody");
  if (viewUrl) { URL.revokeObjectURL(viewUrl); viewUrl = null; }
  let src = fileUrl(d);
  if (demo) { body.replaceChildren(el("p", { class: "empty" }, "Preview works once deployed (demo mode stores no files).")); $("viewDialog").showModal(); return; }
  if (!previewable(d.type)) { body.replaceChildren(el("p", { class: "empty" }, "No preview for this file type. Use Download.")); $("viewDialog").showModal(); return; }
  $("viewDialog").showModal();
  if (d.chunks) {
    body.replaceChildren(el("p", { class: "empty" }, "Loading…"));
    try { viewUrl = src = URL.createObjectURL(await assemble(d)); }
    catch (err) { body.replaceChildren(el("p", { class: "empty" }, err.message)); return; }
  }
  body.replaceChildren(d.type === "application/pdf" ? el("iframe", { src, title: d.title }) : el("img", { src, alt: d.title }));
}

/* ---------- add / edit ---------- */
function fillSelects() {
  $("f_cat").replaceChildren(...CATS.map((c) => el("option", { value: c.id }, c.name)));
  $("f_member").replaceChildren(el("option", { value: "" }, "Not applicable"), ...state.members.map((m) => el("option", { value: m }, m)));
}
function openForm(doc = null) {
  state.editing = doc; fillSelects(); $("formErr").textContent = "";
  $("docDialogTitle").textContent = doc ? "Edit details" : "Add document";
  $("fileRow").classList.toggle("hidden", !!doc);
  $("f_file").value = "";
  $("f_title").value = doc?.title || "";
  $("f_id").value = doc?.idnumber || "";
  $("f_cat").value = doc?.category || (state.cat !== "all" ? state.cat : "identity");
  $("f_member").value = doc?.member ?? (state.member !== "all" ? state.member : "");
  $("f_dtype").value = doc?.dateType || "valid";
  $("f_date").value = doc?.date || "";
  $("f_notes").value = doc?.notes || "";
  $("docDialog").showModal();
}
$("addBtn").addEventListener("click", () => openForm());
$("f_file").addEventListener("change", () => {
  const f = $("f_file").files[0];
  if (f && !$("f_title").value) $("f_title").value = f.name.replace(/\.[^.]+$/, "");
});
$("docForm").addEventListener("submit", async (e) => {
  e.preventDefault(); $("formErr").textContent = "";
  const meta = { title: $("f_title").value, idnumber: $("f_id").value, category: $("f_cat").value, member: $("f_member").value,
    date: $("f_date").value, dateType: $("f_dtype").value, notes: $("f_notes").value };
  const btn = $("saveBtn"); btn.disabled = true;
  try {
    if (state.editing) {
      await api("/docs/" + state.editing.id, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(meta) });
    } else {
      const f = $("f_file").files[0];
      if (!f) throw new Error("Please choose a file.");
      await uploadDoc(f, meta);
    }
    $("docDialog").close(); toast("Saved"); await load();
  } catch (err) { $("formErr").textContent = err.message; }
  finally { btn.disabled = false; }
});
async function remove(d) {
  if (!confirm(`Delete "${d.title}" permanently? This cannot be undone.`)) return;
  try { await api("/docs/" + d.id, { method: "DELETE" }); toast("Deleted"); await load(); }
  catch (err) { toast(err.message); }
}

/* ---------- bulk import: a manifest.json (details) plus the files it names ---------- */
$("bulkBtn").addEventListener("click", () => { $("bulkLog").replaceChildren(); $("bulkErr").textContent = ""; $("bulkManifest").value = ""; $("bulkFiles").value = ""; $("bulkDialog").showModal(); });
$("bulkForm").addEventListener("submit", async (e) => {
  e.preventDefault(); $("bulkErr").textContent = "";
  const mf = $("bulkManifest").files[0], picked = [...$("bulkFiles").files];
  if (!mf || !picked.length) { $("bulkErr").textContent = "Choose the manifest file and the documents."; return; }
  let list;
  try { list = JSON.parse(await mf.text()); if (!Array.isArray(list)) throw 0; } catch { $("bulkErr").textContent = "That manifest file is not valid."; return; }
  const wanted = [...new Set(list.map((m) => (m.member || "").trim()).filter(Boolean))];
  const missingMembers = wanted.filter((n) => !state.members.includes(n));
  if (missingMembers.length) await saveMembers([...state.members, ...missingMembers]);
  const byName = new Map(picked.map((f) => [f.name, f]));
  const have = new Set(state.docs.map((d) => [d.filename, d.title, d.member].join("|")));
  const btn = $("bulkStart"); btn.disabled = true;
  const log = $("bulkLog"); let ok = 0, skipped = 0, failed = 0;
  const line = (cls, text) => { const li = el("li", { class: cls }, text); log.append(li); li.scrollIntoView({ block: "nearest" }); return li; };
  for (const [i, m] of list.entries()) {
    const label = `${i + 1}/${list.length}  ${m.title}${m.member ? " – " + m.member : ""}`;
    const f = byName.get(m.file);
    if (!f) { failed++; line("bad", `${label}: file "${m.file}" was not selected`); continue; }
    if (have.has([f.name, m.title, m.member || ""].join("|"))) { skipped++; line("skip", `${label}: already added`); continue; }
    const li = line("", `${label} …`);
    try {
      await uploadDoc(f, { title: m.title, idnumber: m.idnumber, category: m.category, member: m.member, date: m.date, dateType: m.dateType, notes: m.notes });
      ok++; li.className = "ok"; li.textContent = `${label}: added`;
    } catch (err) { failed++; li.className = "bad"; li.textContent = `${label}: ${err.message}`; }
  }
  line("", `Finished. ${ok} added, ${skipped} already there, ${failed} failed.`);
  btn.disabled = false; await load();
});

/* ---------- members ---------- */
async function saveMembers(list) {
  const r = await api("/settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ members: list }) });
  state.members = r.members; renderMembers(); render();
}
function renderMembers() {
  $("memList").replaceChildren(...state.members.map((m) => el("li", {}, m,
    el("button", { class: "btn quiet", onclick: () => confirm(`Remove ${m}? Their documents are kept.`) && saveMembers(state.members.filter((x) => x !== m)) }, "Remove"))));
}
$("manageBtn").addEventListener("click", () => { renderMembers(); $("memDialog").showModal(); });
$("memForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const n = $("memName").value.trim(); if (!n) return;
  await saveMembers([...state.members, n]); $("memName").value = "";
});

/* ---------- misc ---------- */
$("search").addEventListener("input", (e) => { state.q = e.target.value; render(); });
const closeSide = () => { $("side").classList.remove("open"); $("scrim").classList.remove("on"); };
$("menuBtn").addEventListener("click", () => { const o = $("side").classList.toggle("open"); $("scrim").classList.toggle("on", o); });
$("scrim").addEventListener("click", closeSide);
$("bulkBtn2").addEventListener("click", () => { closeSide(); $("bulkBtn").click(); });
document.addEventListener("click", (e) => { if (e.target.matches("[data-close]")) e.target.closest("dialog").close(); });
boot();
