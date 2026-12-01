// UI helpers shared by every screen.
import { AIR_STATUS, POSTING_STATE } from "./core/logic.js";

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];
export const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/* ---------- formatting ---------- */
export function toDate(v) {
  if (!v) return null;
  if (v.toDate) return v.toDate();
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) { const [y, m, d] = v.split("-").map(Number); return new Date(y, m - 1, d); }
  const d = new Date(v); return isNaN(d) ? null : d;
}
const MANILA = { timeZone: "Asia/Manila" };
export function fmtDate(v) {
  const d = toDate(v); if (!d) return "—";
  return d.toLocaleDateString("en-PH", { year: "numeric", month: "short", day: "numeric", ...(typeof v === "string" && v.length === 10 ? {} : MANILA) });
}
export function fmtDateTime(v) {
  const d = toDate(v); if (!d) return "—";
  return d.toLocaleString("en-PH", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...MANILA });
}
export const money = n => "₱" + (Number(n) || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** An amount as it may be typed in a search box: 67398, 67398.00, 67,398.00 or ₱67,398.00 (for searchText). */
export const amountText = n => { const v = Number(n); return v ? `${v} ${v.toFixed(2)} ${money(v)}` : ""; };
export const num = n => (Number(n) || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const qty = n => (Number(n) || 0).toLocaleString("en-PH", { maximumFractionDigits: 2 });
export const manilaToday = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
export function initials(s) {
  const words = String(s?.displayName || s?.email || "?").split(/[\s@.]+/).filter(Boolean);
  return words.slice(0, 2).map(w => w[0]).join("").toUpperCase();
}
export function avatar(person, size = "") {
  if (person?.photoURL) return `<img class="avatar ${size}" src="${esc(person.photoURL)}" alt="" referrerpolicy="no-referrer">`;
  return `<span class="avatar ${size}" aria-hidden="true">${esc(initials(person))}</span>`;
}

/* ---------- badges ---------- */
export const B = (txt, cls = "") => `<span class="badge ${cls}">${esc(txt)}</span>`;
export const airBadge = s => B(AIR_STATUS[s] || s, { draft: "", submitted: "b-info", returned: "b-bad", approved: "b-gold", issued: "b-ok", cancelled: "b-dark", ccar: "b-info" }[s] || "");
export const postBadge = s => B(POSTING_STATE[s] || s, { none: "", unposted: "b-warn", partial: "b-info", posted: "b-ok" }[s] || "");
export const docStatusBadge = d => d.status === "cancelled" ? B("Cancelled", "b-dark") : d.posting?.posted ? B("Posted", "b-ok") : B("For Posting", "b-warn");
export const userBadge = s => B({ pending: "Pending approval", active: "Active", declined: "Declined", disabled: "Disabled" }[s] || s, { pending: "b-warn", active: "b-ok", declined: "b-bad", disabled: "" }[s] || "");
export const catBadge = c => B({ ppe: "PPE", sx: "Semi-Exp.", cons: "Supplies", noninv: "Non-inventoriable" }[c] || "Unclassified", { ppe: "b-dark", sx: "b-gold", cons: "b-info", noninv: "b-warn" }[c] || "");

/* ---------- toast, modal, confirm ---------- */
/**
 * A date box that redraws the page when it changes: typing the year fires "change" at every digit (0002, 0020, 0202…),
 * and redrawing then cuts the typing short. The date is applied only once it is a whole date with a 4-digit year
 * (1900 or later), a moment after the last key; or at once on Enter, on leaving the box, or when it is cleared.
 */
export function onDateSet(input, apply) {
  if (!input) return;
  let timer = 0, last = input.value;
  const ok = v => !v || (/^\d{4}-\d{2}-\d{2}$/.test(v) && +v.slice(0, 4) >= 1900);
  const fire = () => { clearTimeout(timer); timer = 0; const v = input.value; if (v === last || !ok(v)) return; last = v; apply(v); };
  input.addEventListener("change", () => { clearTimeout(timer); if (ok(input.value)) timer = setTimeout(fire, input.value ? 700 : 900); });
  input.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); fire(); } });
  input.addEventListener("blur", () => { if (timer) fire(); });
}

export function toast(msg, kind = "") {
  const d = document.createElement("div");
  d.textContent = msg; if (kind) d.className = kind;
  // errors are announced at once and stay until closed; other messages pause while pointed at or focused
  if (kind === "err") { d.setAttribute("role", "alert"); d.insertAdjacentHTML("beforeend", `<button class="tx" aria-label="Close this message">×</button>`); d.querySelector(".tx").onclick = () => d.remove(); }
  const box = $("#toasts"); box.appendChild(d);
  while (box.querySelectorAll("div.err").length > 3) box.querySelector("div.err").remove();
  if (kind === "err") return;
  let left = 4000, t0 = Date.now(), timer = setTimeout(() => d.remove(), left);
  d.addEventListener("mouseenter", () => { clearTimeout(timer); left -= Date.now() - t0; });
  d.addEventListener("mouseleave", () => { t0 = Date.now(); timer = setTimeout(() => d.remove(), Math.max(1200, left)); });
}

export function openModal(html, { size = "", onClose } = {}) {
  const root = $("#modal-root");
  const wrap = document.createElement("div");
  wrap.className = "modal-back";
  wrap.innerHTML = `<div class="modal ${size}" role="dialog" aria-modal="true"><button class="x" aria-label="Close">×</button>${html}</div>`;
  const opener = document.activeElement;
  root.appendChild(wrap);
  const m = $(".modal", wrap);
  // the dialog is named by its title; focus stays inside it and returns to what opened it
  const h = m.querySelector("h2, h3"); if (h) { h.id ||= `dlg-${Math.random().toString(36).slice(2, 8)}`; m.setAttribute("aria-labelledby", h.id); h.tabIndex = -1; }
  m.addEventListener("keydown", e => {
    if (e.key !== "Tab") return;
    const f = [...m.querySelectorAll("a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1']), summary")].filter(x => x.offsetParent || x === document.activeElement);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
    else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
  });
  const close = () => { wrap.remove(); onClose && onClose(); if (opener?.isConnected && opener.focus) opener.focus(); };
  $(".x", wrap).onclick = close;
  wrap.addEventListener("mousedown", e => { if (e.target === wrap) close(); });
  m.close = close;
  // focus the first field, unless the user has already moved into one
  const first = m.querySelector("input:not([type=hidden]):not([disabled]),select:not([disabled]),textarea:not([disabled])");
  setTimeout(() => { if (!m.contains(document.activeElement)) (first || h || $(".x", m)).focus(); }, 30);
  return m;
}
// an error line in a dialog clears as soon as a field is changed (it no longer describes what is on screen)
document.addEventListener("input", e => { const m = e.target.closest?.(".modal"); if (m) m.querySelectorAll(".form-msg.err").forEach(x => { x.textContent = ""; }); }, true);
document.addEventListener("change", e => { const m = e.target.closest?.(".modal"); if (m) m.querySelectorAll(".form-msg.err").forEach(x => { x.textContent = ""; }); }, true);
export function closeModals() { $("#modal-root").innerHTML = ""; }
document.addEventListener("keydown", e => { if (e.key === "Escape") { const last = $$("#modal-root .modal-back").at(-1); last && $(".x", last).click(); } });

/** Confirmation dialog with optional fields. Resolves to the values ({} if none) or null when cancelled. */
export function confirmBox({ title, body = "", confirmText = "Confirm", danger = false, fields = [] }) {
  return new Promise(resolve => {
    let done = false;
    const m = openModal(`
      <h2>${esc(title)}</h2>${body ? `<div class="muted" style="margin-bottom:.8rem">${body}</div>` : ""}
      <form class="grid">${fields.map(fieldHtml).join("")}<div class="form-msg err" id="cb-msg"></div>
      <div class="modal-actions"><button type="button" class="btn" data-cancel>Cancel</button><button type="submit" class="btn ${danger ? "danger solid" : "primary"}">${esc(confirmText)}</button></div></form>`,
      { size: "narrow", onClose: () => { if (!done) resolve(null); } });
    $("[data-cancel]", m).onclick = () => m.close();
    $("form", m).onsubmit = e => {
      e.preventDefault();
      const values = Object.fromEntries(new FormData(e.target).entries());
      const missing = fields.filter(f => f.required && !String(values[f.name] || "").trim());
      if (missing.length) { $("#cb-msg", m).textContent = `${missing[0].label} is required.`; return; }
      done = true; m.close(); resolve(values);
    };
  });
}
export function fieldHtml(f) {
  const id = `f_${f.name}_${Math.random().toString(36).slice(2, 7)}`;
  const lab = `<label for="${id}" class="${f.required ? "req" : ""}">${esc(f.label)}</label>`;
  const common = `id="${id}" name="${esc(f.name)}" ${f.required ? "required" : ""}`;
  let input;
  if (f.type === "select") input = `<select ${common}>${opts(f.options || [], f.value)}</select>`;
  else if (f.type === "textarea") input = `<textarea ${common} placeholder="${esc(f.placeholder || "")}">${esc(f.value || "")}</textarea>`;
  else input = `<input type="${f.type || "text"}" ${common} value="${esc(f.value ?? "")}" placeholder="${esc(f.placeholder || "")}">`;
  return `<div class="${f.span || ""}">${lab}${input}${f.hint ? `<div class="xs muted" style="margin-top:.2rem">${esc(f.hint)}</div>` : ""}</div>`;
}
export const opts = (list, selected, blank) => (blank !== undefined ? `<option value="">${esc(blank)}</option>` : "") +
  list.map(o => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${String(v) === String(selected ?? "") ? "selected" : ""}>${esc(l)}</option>`; }).join("");
/** <option>s for account catalog rows [group, code, name], grouped by <optgroup>. */
export function accountOpts(rows, selected, blank = "Choose account") {
  const groups = [...new Set(rows.map(r => r[0]))];
  return `<option value="">${esc(blank)}</option>` + groups.map(g => `<optgroup label="${esc(g)}">${rows.filter(r => r[0] === g).map(r =>
    `<option value="${r[1]}" ${r[1] === String(selected || "") ? "selected" : ""}>${r[1]} — ${esc(r[2])}</option>`).join("")}</optgroup>`).join("");
}
export const datalist = (id, list) => `<datalist id="${esc(id)}">${list.map(v => `<option value="${esc(v)}">`).join("")}</datalist>`;

/** Runs an async action with the button disabled; shows errors as toasts. */
export async function busy(btn, fn, okMsg) {
  const label = btn?.innerHTML;
  if (btn) { btn.disabled = true; btn.innerHTML = "Working…"; }
  try { const r = await fn(); if (okMsg) toast(okMsg, "ok"); return r; }
  catch (e) {
    // inside a dialog with its own error line, the message goes there only (not again as a toast)
    const line = btn?.closest?.(".modal")?.querySelector(".form-msg.err");
    if (line) { line.textContent = e.message || String(e); line.setAttribute("role", "alert"); } else toast(e.message || String(e), "err");
    throw e;
  }
  finally { if (btn && btn.isConnected) { btn.disabled = false; btn.innerHTML = label; } }
}

/* ---------- data table ---------- */
/**
 * renderTable(el, { id, columns:[{label,render(row),sort(row),cls,headCls}], rows, searchText(row),
 *   filters:[{key,label,options,test(row,val),value}], pageSize, onRow(row), empty, tools, footer(rows) })
 */
const tableState = new Map();
export function renderTable(el, cfg) {
  const fresh = !cfg.id || !tableState.has(cfg.id);
  const st = (cfg.id && tableState.get(cfg.id)) || { q: "", sort: cfg.defaultSort ?? null, dir: cfg.defaultDir || 1, page: 0, filters: {} };
  if (cfg.id) tableState.set(cfg.id, st);
  const pageSize = cfg.pageSize || 25;
  // cfg.showFilters: how many filters stay in view; the rest fold behind "More filters".
  // cfg.card: on a phone, each row as a card (filters and sorting behind two buttons) instead of the wide table.
  const shown = cfg.showFilters ?? Infinity, folded = Math.max(0, (cfg.filters || []).length - shown);
  const sortable = cfg.columns.some(c => c.sort), nFilters = (cfg.filters || []).length;
  el.classList.toggle("has-cards", !!cfg.card); el.classList.toggle("ptools", !!(nFilters || sortable)); el.classList.toggle("more-open", !!st.moreOpen); el.classList.toggle("filters-open", !!st.filtersOpen);
  if (cfg.cls) el.classList.add(...cfg.cls.split(" "));
  el.innerHTML = `
    <div class="table-tools">
      ${cfg.searchText ? `<div class="grow"><label>Search</label><input type="search" data-q data-nodirty placeholder="${esc(cfg.searchPlaceholder || "Search")}"></div>` : ""}
      ${(cfg.filters || []).map((f, i) => `<div class="tf${i >= shown ? " f-more" : ""}"><label>${esc(f.label)}</label><select data-f="${esc(f.key)}" data-nodirty>${opts(f.options, f.value ?? "", "All")}</select></div>`).join("")}
      ${folded ? `<button type="button" class="btn more-f" data-more aria-expanded="${!!st.moreOpen}"></button>` : ""}
      ${nFilters || sortable ? `<div class="phone-tools">${nFilters ? `<button type="button" class="btn" data-fbtn></button>` : ""}${sortable ? `<select data-sortsel data-nodirty aria-label="Sort by">${st.sort == null ? `<option value="">Sort…</option>` : ""}${cfg.columns.map((c, i) => c.sort ? `<option value="${i}">Sort · ${esc(c.label)}</option>` : "").join("")}</select>` : ""}</div>` : ""}
      ${cfg.tools || ""}
    </div>
    <div class="table-wrap"><table><thead><tr>${cfg.columns.map((c, i) => `<th class="${c.sort ? "sortable" : ""} ${c.headCls || ""}" data-i="${i}">${esc(c.label)}</th>`).join("")}</tr></thead><tbody></tbody><tfoot></tfoot></table></div>
    ${cfg.card ? `<div class="mcards"></div>` : ""}
    <div class="pager"></div>`;
  if (fresh) (cfg.filters || []).forEach(f => { if (f.value) st.filters[f.key] = f.value; });
  const q0 = $("[data-q]", el); if (q0) q0.value = st.qText ?? st.q;
  $$("[data-f]", el).forEach(s => { if (st.filters[s.dataset.f] !== undefined) s.value = st.filters[s.dataset.f]; });
  const rows = cfg.rows || [];
  const draw = () => {
    let list = rows.filter(r => (!st.q || cfg.searchText(r).toLowerCase().includes(st.q)) &&
      (cfg.filters || []).every(f => !st.filters[f.key] || f.test(r, st.filters[f.key])));
    if (st.sort != null) {
      const c = cfg.columns[st.sort];
      list = [...list].sort((a, b) => { const x = c.sort(a), y = c.sort(b); return (x > y ? 1 : x < y ? -1 : 0) * st.dir; });
    }
    const pages = Math.max(1, Math.ceil(list.length / pageSize));
    st.page = Math.min(st.page, pages - 1);
    const view = list.slice(st.page * pageSize, (st.page + 1) * pageSize);
    $("tbody", el).innerHTML = view.length ? view.map((r, i) => `<tr data-r="${i}" class="${cfg.onRow ? "click" : ""}">${cfg.columns.map(c => `<td class="${c.cls || ""}">${c.render ? c.render(r) : esc(r[c.key])}</td>`).join("")}</tr>`).join("")
      : `<tr><td colspan="${cfg.columns.length}" class="empty">${esc(rows.length ? "No records match these filters." : cfg.empty || "No records yet.")}</td></tr>`;
    $("tfoot", el).innerHTML = cfg.footer && list.length ? cfg.footer(list) : "";
    if (cfg.card) {
      $(".mcards", el).innerHTML = view.length ? view.map((r, i) => `<div class="mcard${cfg.onRow ? " click" : ""}" data-r="${i}">${cfg.card(r)}</div>`).join("")
        : `<p class="empty muted">${esc(rows.length ? "No records match these filters." : cfg.empty || "No records yet.")}</p>`;
      if (cfg.onRow) $$(".mcard[data-r]", el).forEach(c => c.onclick = e => { if (!e.target.closest("button,a,input,select,label")) cfg.onRow(view[+c.dataset.r]); });
    }
    { const on = (cfg.filters || []).filter(f => st.filters[f.key]).length, fb = $("[data-fbtn]", el);
      if (fb) fb.textContent = st.filtersOpen ? "Hide filters" : `Filters${on ? ` · ${on} on` : ""}`;
      const ss = $("[data-sortsel]", el); if (ss && st.sort != null) ss.value = String(st.sort); }
    const mb = $("[data-more]", el);
    if (mb) { const on = (cfg.filters || []).slice(shown).filter(f => st.filters[f.key]).length; mb.textContent = st.moreOpen ? "Fewer filters" : `More filters · ${folded}${on ? ` (${on} on)` : ""}`; mb.setAttribute("aria-expanded", String(!!st.moreOpen)); }
    $$("th", el).forEach((th, i) => { th.classList.toggle("asc", st.sort === i && st.dir === 1); th.classList.toggle("desc", st.sort === i && st.dir === -1); });
    if (cfg.onRow) $$("tbody tr[data-r]", el).forEach(tr => tr.onclick = e => { if (!e.target.closest("button,a,input,select")) cfg.onRow(view[+tr.dataset.r]); });
    $(".pager", el).innerHTML = list.length > pageSize
      ? `<span>${st.page * pageSize + 1}–${Math.min(list.length, (st.page + 1) * pageSize)} of ${list.length}</span><span class="btn-row"><button class="btn sm" data-p="-1" ${st.page ? "" : "disabled"}>Previous</button><button class="btn sm" data-p="1" ${st.page < pages - 1 ? "" : "disabled"}>Next</button></span>`
      : `<span>${list.length} record${list.length === 1 ? "" : "s"}</span>`;
    $$(".pager [data-p]", el).forEach(b => b.onclick = () => { st.page += +b.dataset.p; draw(); });
    el.currentRows = list;
  };
  const q = $("[data-q]", el); if (q) q.oninput = () => { st.qText = q.value; st.q = q.value.trim().toLowerCase(); st.page = 0; draw(); };
  $$("[data-f]", el).forEach(s => s.onchange = () => { st.filters[s.dataset.f] = s.value; st.page = 0; draw(); });
  $$("th.sortable", el).forEach(th => th.onclick = () => { const i = +th.dataset.i; st.dir = st.sort === i ? -st.dir : 1; st.sort = i; draw(); });
  const mb = $("[data-more]", el); if (mb) mb.onclick = () => { st.moreOpen = !st.moreOpen; el.classList.toggle("more-open", st.moreOpen); draw(); };
  const fb = $("[data-fbtn]", el); if (fb) fb.onclick = () => { st.filtersOpen = !st.filtersOpen; el.classList.toggle("filters-open", st.filtersOpen); draw(); };
  const ss = $("[data-sortsel]", el); if (ss) ss.onchange = () => { if (ss.value === "") return; st.sort = +ss.value; st.dir = 1; draw(); };
  draw();
  return { rows: () => el.currentRows || [] };
}

/* ---------- export ---------- */
export function downloadCSV(name, headers, rows) {
  const q = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = [headers.map(q).join(","), ...rows.map(r => r.map(q).join(","))].join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv" }));
  a.download = name.endsWith(".csv") ? name : name + ".csv"; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}

/* ---------- spreadsheets (SheetJS, loaded only when needed) ---------- */
let xlsxLoading = null;
export function loadXLSX() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  xlsxLoading ||= new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js";
    s.onload = () => res(window.XLSX); s.onerror = () => { xlsxLoading = null; rej(new Error("Could not load the spreadsheet reader. Check your internet connection.")); };
    document.head.appendChild(s);
  });
  return xlsxLoading;
}
/** First sheet of an Excel/CSV file as objects keyed by header (dates as YYYY-MM-DD), or JSON arrays as they are. */
export async function readRows(file) {
  if (/\.json$/i.test(file.name)) { const d = JSON.parse(await file.text()); return Array.isArray(d) ? d : Object.values(d.assets || d.items || d); }
  const X = await loadXLSX();
  const isCsv = /\.csv$/i.test(file.name);
  const wb = isCsv ? X.read(await file.text(), { type: "string", raw: true }) : X.read(await file.arrayBuffer(), { type: "array", cellDates: true });
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: "", raw: true })
    .map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v instanceof Date ? ymd(v) : typeof v === "number" ? String(v) : v])));
}
/** First sheet as tab-separated text (for the Trial Balance box). */
export async function sheetAsText(file) {
  if (/\.csv$/i.test(file.name) || /\.txt$/i.test(file.name)) return file.text();
  const X = await loadXLSX();
  const wb = X.read(await file.arrayBuffer(), { type: "array" });
  return X.utils.sheet_to_csv(wb.Sheets[wb.SheetNames[0]], { FS: "\t" });
}
/** Only http(s) links are rendered as links; anything else (e.g. javascript:) is dropped. */
export const safeLink = u => (/^https?:\/\/[^\s"'<>]+$/i.test(String(u || "")) ? String(u) : "");
/** Office dropdown from the standard list; a value not in the list (older records) is kept as an extra choice. */
export function officeSelect(name, value, offices, { required = false, blank = "Choose office" } = {}) {
  const list = value && !offices.includes(value) ? [[value, `${value} (not in the list)`], ...offices] : offices;
  return `<select name="${esc(name)}" ${required ? "required" : ""}>${opts(list, value || "", blank)}</select>`;
}

/* ---------- Skeleton loading (the user's choice): grey blocks in the shape of what is coming, with a soft shimmer ---------- */
/** The whole app while it starts or the account loads: sidebar, top bar, tabs and a page. */
export function shellSkeleton(label = "Loading PIMS…") {
  return `<div class="skel-shell" aria-busy="true"><span class="sr-only">${esc(label)}</span><div class="skel-side"><div class="skel-brand"><span class="skel sq"></span><span class="skel w60"></span></div><span class="skel bar"></span><span class="skel item"></span><span class="skel item"></span><span class="skel item"></span><span class="skel item"></span><span class="skel item"></span><span class="skel item"></span><span class="skel item"></span><span class="skel item"></span></div><div class="skel-body"><div class="skel-top"><span class="skel w30"></span><span class="skel pill"></span></div><div class="skel-tabs"><span class="skel tab"></span><span class="skel tab"></span><span class="skel tab"></span></div><div class="skel-main"><span class="skel title"></span><div class="skel-card"><span class="skel w100"></span><span class="skel w90"></span><span class="skel w95"></span><span class="skel w80"></span><span class="skel w90"></span><span class="skel w70"></span></div></div></div></div>`;
}
/** A page whose records are still arriving: its title, a filter row and a table. */
export function pageSkeleton() {
  const row = w => `<div class="skel-row"><span class="skel w15"></span><span class="skel ${w}"></span><span class="skel w15"></span><span class="skel w10"></span></div>`;
  return `<div aria-busy="true"><span class="sr-only">Loading…</span><div class="page-head"><span class="skel title"></span><span class="skel bt"></span></div>
    <div class="card"><div class="skel-filters"><span class="skel field"></span><span class="skel field"></span><span class="skel field"></span></div>
    ${["w40", "w30", "w45", "w35", "w40", "w25", "w35", "w30"].map(row).join("")}</div></div>`;
}
/** A few lines of text still loading (inside a card). */
export const lineSkeleton = (n = 3) => `<div aria-busy="true"><span class="sr-only">Loading…</span>${Array.from({ length: n }, (_, i) => `<span class="skel ${["w90", "w70", "w80", "w60"][i % 4]}"></span>`).join("")}</div>`;

/* ---------- On a phone, every table stacks each row into a labelled card ---------- */
/** Labels each cell with its column heading (data-label), so CSS can show a row as "Heading  value" lines on a phone. */
export function labelTables(root = document) {
  root.querySelectorAll("table:not(.pt):not([data-nostack])").forEach(t => {
    if (t.closest("#print-area")) return;
    const heads = [...t.querySelectorAll("thead tr:last-child th")].map(th => th.innerText.replace(/\s+/g, " ").trim());
    t.classList.add("stk");
    t.querySelectorAll("tbody tr, tfoot tr").forEach(tr => {
      let i = 0;
      [...tr.children].forEach(td => { const span = Number(td.colSpan) || 1; const h = span > 1 ? "" : (heads[i] || ""); if (td.dataset.label !== h) td.dataset.label = h; i += span; });
    });
  });
}
let labelTimer = 0;
new MutationObserver(() => { clearTimeout(labelTimer); labelTimer = setTimeout(() => labelTables(), 60); }).observe(document.documentElement, { childList: true, subtree: true });

/* ---------- One action bar on every record page ---------- */
/**
 * Moves a record page's buttons (already wired) into one bar under the title: the next step as the only filled
 * button, the everyday ones outlined, rare or destructive ones under "More". `from` is the element holding them;
 * `next` / `rare` are selectors, tried in order (the first present next step wins).
 */
export function actionBar(main, from, { next = [], rare = [] } = {}) {
  const box = typeof from === "string" ? $(from, main) : from;
  const head = $(".page-head", main);
  if (!box || !head) return;
  const all = [...box.querySelectorAll(".btn")].filter(b => !b.closest("details.more"));
  if (!all.length) return;
  const nextBtn = next.map(sel => all.find(b => b.matches(sel))).find(Boolean);
  const rareBtns = all.filter(b => b !== nextBtn && rare.some(sel => b.matches(sel)));
  const bar = document.createElement("div"); bar.className = "abar"; bar.setAttribute("role", "group"); bar.setAttribute("aria-label", "Actions");
  if (nextBtn) { bar.insertAdjacentHTML("beforeend", `<span class="abar-next">Next step</span>`); }
  // the next step first, right after its label; then the others in their own order
  for (const b of nextBtn ? [nextBtn, ...all.filter(x => x !== nextBtn)] : all) {
    if (rareBtns.includes(b)) continue;
    b.classList.remove("sm");
    if (b === nextBtn) b.classList.add("primary"); else if (!b.classList.contains("danger")) b.classList.remove("primary");
    bar.appendChild(b);
  }
  if (rareBtns.length) {
    const more = document.createElement("details"); more.className = "more";
    more.innerHTML = `<summary class="btn">More</summary><div class="menu" role="menu"></div>`;
    const menu = $(".menu", more);
    for (const b of rareBtns) { b.classList.remove("sm", "primary"); b.setAttribute("role", "menuitem"); menu.appendChild(b); }
    menu.addEventListener("click", () => { more.open = false; });
    document.addEventListener("click", e => { if (!more.contains(e.target)) more.open = false; });
    more.addEventListener("keydown", e => { if (e.key === "Escape" && more.open) { more.open = false; $("summary", more).focus(); e.stopPropagation(); } });
    bar.appendChild(more);
  }
  head.insertAdjacentElement("afterend", bar);
  if (!box.querySelector(".btn, a, input, select") && !box.textContent.trim()) box.remove();
}

/** A short "what's next" checklist: steps as [text, done]. */
export function nextSteps(title, steps) {
  return `<div class="notice info nextsteps"><b>${esc(title)}</b><ol>${steps.map(([t, done]) => `<li class="${done ? "ok" : ""}">${done ? `<span class="sr-only">Done: </span>` : ""}${t}</li>`).join("")}</ol></div>`;
}
