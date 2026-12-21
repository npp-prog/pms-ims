// Accounting: indicates whether each AIR's supply receipt and its PAR / ICS / RIS are posted in the registry.
import { S, can, fundAirs, docsOfAir, registeredAssets } from "../state.js";
import { $, $$, esc, busy, money, fmtDate, fmtDateTime, manilaToday, renderTable, openModal, confirmBox, postBadge, downloadCSV, toast, amountText, catBadge } from "../ui.js";
import { fundName, DOC_TYPES, accountName } from "../core/catalog.js";
import { postingSummary, POSTING_STATE } from "../core/logic.js";
import { registryCandidates } from "../core/assets.js";
import { setPosting, postSelected, addPostingNote, editPostingNote, resolvePostingNote, deletePostingNote, convertPostingNotes } from "../data.js";
import { postingItems } from "./common.js";

const REGISTRY = { air: "AIR — everything received", par: DOC_TYPES.par.registry, ics: DOC_TYPES.ics.registry, ris: DOC_TYPES.ris.registry,
  repair: "Repairs and maintenance — History of Repair", rsmi: "Supplies issued (RSMI) — expense and inventory", ccar: "Non-inventoriable goods and labor (CAR) — expense", dsp: "Derecognition — PPE / SE ledger (carrying amount)", ptr: "Derecognition — donated PPE (carrying amount)", itr: "Derecognition — donated semi-expendable", fund: "Fund transfer — Trust Fund property to the General Fund" };
const itemLabel = i => i.kind === "air" ? `AIR ${i.number}` : `${i.label} ${i.number || ""}`.trim();
/** Where a posting item's own page is, and whether its signed copy is attached. */
const itemHref = i => ({ air: "airs", doc: "issuances", movement: "movements", ccar: "car", repair: "repairs" })[i.kind] ? `#/${({ air: "airs", doc: "issuances", movement: "movements", ccar: "car", repair: "repairs" })[i.kind]}/${encodeURIComponent(i.id)}` : "";
const signedOn = i => (S.d.attachments || []).some(x => x.target?.id === i.id && /^signed/i.test(x.label || ""));
const regOf = i => REGISTRY[i.kind === "air" ? "air" : i.fundTransfer ? "fund" : i.docType];

async function unpost(i, btn) {
  if (!(await confirmBox({ title: `Unpost ${itemLabel(i)}?`, body: "Use this only to correct a posting made in error.", confirmText: "Unpost", danger: true }))) return;
  busy(btn, () => setPosting(i.kind, i.id, null), "Posting removed.").catch(() => {});
}

/* ---------------- For Posting ---------------- */
/** One row per AIR (the AIR and every PAR / ICS / RIS issued from it, posted together), plus disposals and
 *  PAR / ICS brought over from PMS, which have no AIR. */
function queueRows() {
  const open = postingItems().filter(i => !i.posting.posted), rows = [], byAir = new Map();
  for (const i of open) {
    if (!i.airId) { rows.push({ key: `${i.kind}:${i.id}`, items: [i], date: i.date, title: itemLabel(i), sub: regOf(i), office: i.office, recipient: i.recipient, amount: i.amount }); continue; }
    if (!byAir.has(i.airId)) {
      const a = S.d.airs.find(x => x.id === i.airId) || {};
      const r = { key: `air:${i.airId}`, airId: i.airId, items: [], date: a.acceptance?.dateReceived || a.date || i.date, title: `AIR ${a.airNo || i.airNo}`, office: a.office || i.office, amount: Number(a.total) || 0, air: a };
      byAir.set(i.airId, r); rows.push(r);
    }
    byAir.get(i.airId).items.push(i);
  }
  for (const r of byAir.values()) {
    const airOpen = r.items.some(i => i.kind === "air");
    r.sub = airOpen ? "AIR and its PAR / ICS" : "Issued after the AIR was posted";
    if (!airOpen) r.amount = r.items.reduce((t, i) => t + i.amount, 0);
  }
  return rows;
}
/** What is written inside an AIR / PAR / ICS / RIS (or other document to post), so a search finds it: supplier, PO / invoice,
 *  purpose, people, and every item's description, specs and numbers. */
function insideText(i) {
  const src = { air: S.d.airs, doc: S.d.docs, movement: S.d.movements, repair: S.d.repairs, rsmi: S.d.rsmis }[i.kind] || [];
  const d = src.find(x => x.id === i.id); if (!d) return "";
  const who = o => o ? [o.name, o.position, o.office].filter(Boolean).join(" ") : "";
  return [d.supplier, d.poNo, d.invNo, d.purpose, d.airNo, d.number, d.jobOrderNo, d.endUserName, d.endUser, who(d.recipient), who(d.issuedBy), who(d.from), who(d.to), d.remarks,
    ...(d.lines || []).map(l => [l.description, l.specs, l.propertyNo, l.stockNo, l.unit, amountText(l.amount), amountText(l.unitCost)].filter(Boolean).join(" ")),
    ...(d.parts || []).map(l => l.description)].filter(Boolean).join(" ");
}
const chip = i => `<span class="badge ${i.kind === "air" ? "b-gold" : "b-warn"}">${esc(i.kind === "air" ? "AIR" : `${i.label} ${i.number}`)}</span>`;

/** The PAR / ICS items of a For Posting row, each with the registry items it could be (exact Property / Item No. first). */
function rowLines(r, registered) {
  return r.items.filter(i => i.kind === "doc" && ["par", "ics"].includes(i.docType)).flatMap(i => {
    const d = S.d.docs.find(x => x.id === i.id);
    return (d?.lines || []).map(l => S.d.assets.find(a => a.id === l.assetId)).filter(a => a && a.status === "active")
      .map(a => ({ item: i, a, cands: registryCandidates(a, registered) }));
  });
}

export function queue(main, params = []) {
  const rows = queueRows();
  const registered = registeredAssets();
  // rows whose PAR / ICS items are already in the registry (same Property / Item No.)
  const inReg = new Map(rows.map(r => { const ls = rowLines(r, registered); return [r.key, ls.length ? (ls.every(x => x.cands[0]?.exact) ? "all" : ls.some(x => x.cands[0]?.exact) ? "some" : "none") : "none"]; }));
  // the GSO sees the list and its remarks (and adds remarks); Accounting posts
  const poster = can("post");
  main.innerHTML = `<div class="page-head"><div><h1>For Posting</h1></div>
    ${poster ? `<div class="btn-row"><button class="btn" id="tickall">Tick all listed</button><button class="btn" id="rec" disabled title="For documents Accounting recorded before PIMS">Already recorded</button><button class="btn primary" id="bulk" disabled>Post selected</button></div>` : ""}</div><div class="card" id="t"></div>`;
  const sel = new Set();
  const t = renderTable($("#t", main), {
    id: "posting", rows, pageSize: 50, defaultSort: 1,
    searchText: r => `${r.title} ${r.office} ${r.recipient || ""} ${amountText(r.amount)} ${r.items.map(i => `${i.number} ${amountText(i.amount)} ${insideText(i)}`).join(" ")} ${notesOf(r.key).map(n => `${n.text} ${n.name}${n.resolved ? " resolved" : ""}`).join(" ")}`,
    filters: [{ key: "reg", label: "Registry", options: [["all", "Items already in the registry"], ["some", "Some items already in the registry"], ["none", "Not in the registry"]], test: (r, v) => inReg.get(r.key) === v },
      { key: "k", label: "Type", options: [["air", "AIRs and their documents"], ...(rows.some(r => !r.airId && r.items[0].kind === "doc") ? [["register", "PAR / ICS without an AIR (from PMS)"]] : []), ["movement", "Disposal / donation / fund transfer"], ["repair", "Repairs"], ["rsmi", "RSMI (supplies issued)"]],
      test: (r, v) => v === "air" ? !!r.airId : ["movement", "repair", "rsmi"].includes(v) ? r.items[0].kind === v : !r.airId && r.items[0].kind === "doc" }],
    columns: [
      ...(poster ? [{ label: "", render: r => `<input type="checkbox" data-nodirty data-sel="${esc(r.key)}" ${sel.has(r.key) ? "checked" : ""}>` }] : []),
      { label: "Date", render: r => fmtDate(r.date), sort: r => r.date || "" },
      { label: "AIR / document", render: r => `<b>${r.airId ? `<a href="#/airs/${esc(r.airId)}">${esc(r.title)}</a>` : esc(r.title)}</b><div class="xs muted">${esc(r.sub)}</div>`, sort: r => r.title },
      { label: "To post", render: r => r.airId ? `<div class="chips">${r.items.map(chip).join("")}</div>` : r.items[0].kind === "movement" ? `<a href="#/movements/${esc(r.items[0].id)}">open</a>` : r.items[0].kind === "repair" ? `<a href="#/repairs/${esc(r.items[0].id)}">open</a>` : r.items[0].kind === "rsmi" ? `<a href="#/reports">open</a>` : r.items[0].kind === "ccar" ? `<a href="#/car/${esc(r.items[0].id)}">open</a>` : `<a href="#/issuances/${esc(r.items[0].id)}">open</a>` },
      { label: "Office / recipient", render: r => `${esc(r.office)}${r.recipient ? `<div class="xs muted">${esc(r.recipient)}</div>` : ""}` },
      { label: "Amount", render: r => money(r.amount), sort: r => r.amount, cls: "right", headCls: "right" },
      ...(poster ? [{ label: "", render: r => `<button class="btn sm primary" data-post="${esc(r.key)}">${r.items.length > 1 ? `Post all (${r.items.length})` : "Post"}</button>` }] : []),
      { label: "Remarks", render: r => notesCell(r.key), sort: r => notesOf(r.key).filter(n => !n.resolved).at(-1)?.at || "" }
    ],
    empty: "Everything in this fund is posted.",
    footer: list => `<tr><td colspan="${poster ? 5 : 4}" class="right">Total</td><td class="right">${money(list.reduce((t, r) => t + r.amount, 0))}</td><td></td>${poster ? "<td></td>" : ""}</tr>`
  });
  const find = k => rows.find(r => r.key === k);
  $("#t", main).addEventListener("click", e => {
    const n = e.target.closest("[data-notes]"); if (n) return notesDialog(find(n.dataset.notes));
    const b = e.target.closest("[data-post]"); if (b) return postRows([find(b.dataset.post)]);
    const c = e.target.closest("[data-sel]"); if (c) { c.checked ? sel.add(c.dataset.sel) : sel.delete(c.dataset.sel); syncSel(); }
  });
  const syncSel = () => {
    if (!poster) return;
    $("#bulk", main).disabled = $("#rec", main).disabled = !sel.size;
    $("#bulk", main).textContent = sel.size ? `Post selected (${sel.size})` : "Post selected";
    $("#rec", main).textContent = sel.size ? `Already recorded (${sel.size})` : "Already recorded";
    $("#tickall", main).textContent = sel.size ? "Untick all" : "Tick all listed";
  };
  if (!poster) return;
  $("#tickall", main).onclick = () => {
    if (sel.size) sel.clear(); else t.rows().forEach(r => sel.add(r.key));
    $$("#t [data-sel]", main).forEach(c => { c.checked = sel.has(c.dataset.sel); }); syncSel();
  };
  $("#bulk", main).onclick = () => postRows([...sel].map(find).filter(Boolean));
  $("#rec", main).onclick = () => alreadyRecorded([...sel].map(find).filter(Boolean), registered);
  // from "Go to posting" on an AIR / PAR / ICS / RIS page (#/posting/air:ID or doc:ID): its Post dialog opens at once
  const want = params[0];
  if (want && location.hash.startsWith("#/posting/")) {
    history.replaceState(null, "", "#/posting");
    const r = find(want) || rows.find(x => x.items.some(i => `${i.kind}:${i.id}` === want));
    if (r) postRows([r]); else toast("Nothing left to post for it: it is already posted.");
  }
}
queue.deps = ["r:airs", "r:docs", "r:movements", "r:repairs", "r:rsmis", "r:ccars", "r:postingNotes", "fund"];

/* ---------------- remarks on a For Posting row (GSO and Accounting) ---------------- */
// one document per remark; remarks saved earlier as a list per row are shown until they are moved over (once, in the background)
const converting = new Set();
function notesOf(key) {
  const all = S.d.postingNotes || [], out = [];
  for (const x of all) {
    if (x.key !== key || x.converted) continue;
    if (Array.isArray(x.notes)) {
      if (!converting.has(x.id)) { converting.add(x.id); convertPostingNotes(x); }
      x.notes.forEach((n, i) => out.push({ ...n, id: "", legacy: true, idx: i }));
    } else out.push(x);
  }
  return out.sort((p, q) => String(p.at).localeCompare(String(q.at)));
}
const roleName = r => ({ gso: "GSO", accounting: "Accounting", admin: "Admin", superadmin: "Admin" }[r] || "");
const byLine = n => `${esc(n.name)}${roleName(n.role) ? ` · ${roleName(n.role)}` : ""}`;
function notesCell(key) {
  const ns = notesOf(key), open = ns.filter(n => !n.resolved), last = open.at(-1);
  return `<div class="pnote">${last ? `<div class="pnote-text">${esc(last.text)}</div><div class="xs muted">${byLine(last)} · ${fmtDate(last.at)}${last.editedAt ? " · edited" : ""}</div>`
      : ns.length ? `<div class="xs muted">✓ All resolved</div>` : ""}
    <button class="btn sm" data-notes="${esc(key)}">${ns.length ? `Remarks (${ns.length})${open.length && open.length < ns.length ? ` · ${open.length} open` : ""}` : "Add remark"}</button></div>`;
}
function notesDialog(r) {
  if (!r) return;
  const m = openModal(`<h2>Remarks — ${esc(r.title)}</h2><div id="pnl"></div>
    <form id="pnf"><label for="pnt">Your remark</label><textarea id="pnt" name="text" rows="3" maxlength="500"></textarea>
      <div class="xs muted">Seen by the GSO and Accounting on For Posting. You can edit or delete your own remarks; anyone of the GSO or Accounting can mark a remark resolved.</div>
      <div class="form-msg err" id="pnm"></div>
      <div class="modal-actions"><button type="button" class="btn" data-x>Close</button><button class="btn primary" type="submit">Add remark</button></div></form>`);
  const uid = S.user.uid, msg = t => { $("#pnm", m).textContent = t || ""; };
  const list = () => {
    const ns = notesOf(r.key);
    $("#pnl", m).innerHTML = ns.length ? `<ul class="pnote-list">${ns.map(n => `<li class="${n.resolved ? "resolved" : ""}" data-id="${esc(n.id)}">
      <div class="pnote-text">${esc(n.text)}</div>
      <div class="xs muted">${byLine(n)} · ${fmtDateTime(n.at)}${n.editedAt ? ` · edited ${fmtDateTime(n.editedAt)}` : ""}</div>
      ${n.resolved ? `<div class="xs"><span class="badge b-ok">Resolved</span> by ${esc(n.resolved.name)} · ${fmtDateTime(n.resolved.at)}</div>` : ""}
      ${n.legacy ? `<div class="xs muted">Getting ready to edit… reopen this in a moment.</div>` : `<div class="btn-row pnote-acts">
        ${n.uid === uid && !n.resolved ? `<button type="button" class="btn sm" data-ed>Edit</button>` : ""}
        <button type="button" class="btn sm" data-rs="${n.resolved ? "" : "1"}">${n.resolved ? "Reopen" : "Mark resolved"}</button>
        ${n.uid === uid ? `<button type="button" class="btn sm danger" data-del>Delete</button>` : ""}</div>`}</li>`).join("")}</ul>` : `<p class="muted small">No remarks yet.</p>`;
  };
  list();
  const refresh = () => setTimeout(() => { if (document.body.contains(m)) list(); }, 400);
  $("#pnl", m).addEventListener("click", async e => {
    const li = e.target.closest("li[data-id]"); if (!li || !li.dataset.id) return;
    const id = li.dataset.id, n = notesOf(r.key).find(x => x.id === id); if (!n) return;
    msg();
    if (e.target.closest("[data-rs]")) return busy(e.target, () => resolvePostingNote(id, !!e.target.dataset.rs), e.target.dataset.rs ? "Marked resolved." : "Reopened.").then(refresh).catch(err => msg(err.message));
    if (e.target.closest("[data-del]")) {
      if (!(await confirmBox({ title: "Delete this remark?", body: "It is removed for everyone.", confirmText: "Delete", danger: true }))) return;
      return busy(null, () => deletePostingNote(id), "Remark deleted.").then(refresh).catch(err => msg(err.message));
    }
    if (e.target.closest("[data-ed]")) {
      li.innerHTML = `<label class="sr-only" for="pne">Edit your remark</label><textarea id="pne" rows="3" maxlength="500">${esc(n.text)}</textarea>
        <div class="btn-row pnote-acts"><button type="button" class="btn sm" data-cx>Cancel</button><button type="button" class="btn sm primary" data-sv>Save</button></div>`;
      $("#pne", li).focus();
      $("[data-cx]", li).onclick = ev => { ev.stopPropagation(); list(); };
      $("[data-sv]", li).onclick = ev => { ev.stopPropagation(); busy(ev.target, () => editPostingNote(id, $("#pne", li).value), "Remark saved.").then(refresh).catch(err => msg(err.message)); };
    }
  });
  $("[data-x]", m).onclick = () => m.close();
  $("#pnt", m).focus();
  $("#pnf", m).onsubmit = e => {
    e.preventDefault();
    busy(e.submitter, async () => { try { await addPostingNote(r.key, $("#pnt", m).value); $("#pnt", m).value = ""; refresh(); } catch (err) { msg(err.message); throw err; } }, "Remark added.").catch(() => {});
  };
}

/** Posting form for queue rows: a checklist of what goes under this JEV — the AIR and its PAR / ICS are ticked, RIS are
 *  not (they are usually posted on their own); other rows post their one document. */
function postRows(rows) {
  const items = rows.flatMap(r => r.items.map(i => ({ ...i, row: r })));
  // PAR / ICS lines that may already be in the registry, with the items they could be
  const registered = registeredAssets();
  const matchRows = items.flatMap((i, k) => {
    const d = i.kind === "doc" && ["par", "ics"].includes(i.docType) ? S.d.docs.find(x => x.id === i.id) : null;
    return (d?.lines || []).map(l => S.d.assets.find(a => a.id === l.assetId)).filter(a => a && a.status === "active")
      .map(a => ({ k, a, cands: registryCandidates(a, registered) })).filter(r => r.cands.length);
  });
  const ticked = i => i.kind !== "doc" || i.docType !== "ris" || (items.every(x => x.kind === "doc" && x.docType === "ris") && !!S.d.airs.find(a => a.id === i.airId)?.posting?.posted);
  const m = openModal(`<h2>Post ${rows.length === 1 ? esc(rows[0].title) : `${rows.length} rows`}</h2>
    <p class="muted small">Tick what is posted under this JEV. An RSMI posts every RIS on it; an RIS can be posted only once its AIR is posted (or with it).</p>
    <div class="table-wrap" style="margin-bottom:.8rem"><table><thead><tr><th></th><th>Document</th><th>Registry</th><th class="right">Amount</th></tr></thead><tbody>
      ${items.map((i, k) => `<tr><td><input type="checkbox" data-k="${k}" ${ticked(i) ? "checked" : ""}></td><td>${itemHref(i) ? `<a href="${itemHref(i)}" target="_blank" rel="noopener"><b>${esc(i.kind === "air" ? `AIR ${i.number}` : itemLabel(i))}</b></a>` : `<b>${esc(i.kind === "air" ? `AIR ${i.number}` : itemLabel(i))}</b>`}${i.kind === "doc" || i.kind === "movement" ? (signedOn(i) ? ` <span class="badge b-ok">Signed copy attached</span>` : ` <span class="xs muted">no signed copy attached</span>`) : ""}${rows.length > 1 && i.kind !== "air" && i.row.airId ? `<div class="xs muted">${esc(i.row.title)}</div>` : ""}</td>
        <td class="small">${esc(regOf(i))}</td><td class="right">${money(i.amount)}</td></tr>`).join("")}
    </tbody></table></div>
    ${matchRows.length ? `<h3 style="margin:.6rem 0 .2rem">Already in the registry?</h3>
      <p class="muted small" style="margin-top:0">These PAR / ICS lines look like items already in the registry (for example, brought over from PMS). Match a line to its item so it is not added twice: the item takes the PAR / ICS and its accountable officer, and the line adds nothing new. Unposting undoes the match.</p>
      <div class="table-wrap" style="margin-bottom:.8rem"><table><thead><tr><th>PAR / ICS line</th><th>Item in the registry</th></tr></thead><tbody>
        ${matchRows.map(r => `<tr><td><b>${esc(itemLabel(items[r.k]))}</b> · ${esc(r.a.description)}<div class="xs muted">${esc([r.a.propertyNo, money(r.a.cost), r.a.holder?.name].filter(Boolean).join(" · "))}</div></td>
          <td><select data-m="${esc(r.a.id)}" data-mk="${r.k}"><option value="">Add as a new item</option>${r.cands.map((c, n) => `<option value="${esc(c.asset.id)}" ${c.exact && n === 0 ? "selected" : ""}>Match: ${esc([c.asset.propertyNo || "no Property No.", c.asset.description, money(c.asset.cost), c.asset.holder?.name].filter(Boolean).join(" — "))}${c.exact ? " (same Property No.)" : ""}</option>`).join("")}</select></td></tr>`).join("")}
      </tbody></table></div>` : ""}
    <div id="psum"></div>
    <form class="grid g2" id="pf">
      <div><label class="req">Posting date</label><input type="date" name="date" value="${manilaToday()}"></div>
      <div><label class="req">JEV / reference no.</label><input name="ref" placeholder="e.g. JEV 2026-10-0123"></div>
      <div class="spanall"><label>Remarks</label><input name="remarks"></div>
      <div class="spanall form-msg err" id="pm"></div>
      <div class="spanall modal-actions"><button type="button" class="btn" data-x>Cancel</button><button class="btn primary" type="submit" id="pgo">Post</button></div></form>`, { size: "wide" });
  const boxes = () => $$("[data-k]", m).filter(b => b.checked).map(b => items[+b.dataset.k]);
  // an RIS needs its AIR posted, or ticked in this same posting
  const airPosted = id => !!S.d.airs.find(a => a.id === id)?.posting?.posted;
  const sync = () => $$("[data-k]", m).forEach(b => {
    const i = items[+b.dataset.k]; if (i.kind !== "doc" || i.docType !== "ris") return;
    const ok = airPosted(i.airId) || $$("[data-k]", m).some(x => x.checked && items[+x.dataset.k].kind === "air" && items[+x.dataset.k].id === i.airId);
    b.disabled = !ok; if (!ok) b.checked = false; b.title = ok ? "" : "Post the AIR first (or tick it too)";
  });
  const syncMatches = () => $$("[data-m]", m).forEach(sl => { sl.disabled = !$(`[data-k="${sl.dataset.mk}"]`, m).checked; });
  const label = () => { sync(); syncMatches(); $("#psum", m).innerHTML = entrySummary(boxes()); const n = boxes().length; $("#pgo", m).textContent = n === 1 ? "Post 1 document" : `Post ${n} documents`; $("#pgo", m).disabled = !n; };
  m.addEventListener("change", e => { if (e.target.matches("[data-k]")) label(); }); label();
  $("[data-x]", m).onclick = () => m.close();
  $("#pf", m).onsubmit = e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target).entries()), list = boxes();
    if (!v.date || !v.ref.trim()) { $("#pm", m).textContent = "Enter the posting date and the JEV / reference number."; return; }
    const matches = Object.fromEntries($$("[data-m]", m).filter(sl => !sl.disabled && sl.value).map(sl => [sl.dataset.m, sl.value]));
    const names = list.map(i => i.kind === "air" ? `AIR ${i.number}` : itemLabel(i));
    busy(e.submitter, async () => { await postSelected(list.map(i => ({ kind: i.kind, id: i.id })), v, matches); m.close(); },
      `Posted under ${v.ref.trim()}: ${names.slice(0, 4).join(", ")}${names.length > 4 ? ` and ${names.length - 4} more` : ""}.`).catch(err => { $("#pm", m).textContent = err.message; });
  };
}

/**
 * Summary of entry for what is ticked: the items totalled by account (as on the AIR page). An AIR counts with its items;
 * a PAR / ICS / RIS ticked with its AIR is already in it, one without it counts with its own items.
 */
function entrySummary(list) {
  const by = new Map(), add = (code, cat, amt) => { if (!code) return; const e = by.get(code) || { code, cat, n: 0, amt: 0 }; e.n++; e.amt += Number(amt) || 0; by.set(code, e); };
  const airs = new Set(list.filter(i => i.kind === "air").map(i => i.id));
  let other = 0;
  for (const i of list) {
    if (i.kind === "air") { for (const l of (S.d.airs.find(a => a.id === i.id)?.lines || []).filter(l => l.category !== "noninv")) add(l.accountCode, l.category, l.amount); }
    else if (i.kind === "doc") { if (airs.has(i.airId)) continue; const d = S.d.docs.find(x => x.id === i.id); for (const l of d?.lines || []) add(l.accountCode, d.docType === "par" ? "ppe" : d.docType === "ics" ? "sx" : "cons", l.amount); }
    else other++;
  }
  const rows = [...by.values()].sort((x, y) => x.code.localeCompare(y.code));
  if (!rows.length) return other ? `<p class="xs muted">Disposals, repairs and RSMI are posted by their own amounts (no summary by account here).</p>` : "";
  return `<h3 style="margin:.4rem 0 .3rem">Summary of entry</h3>
    <div class="table-wrap" style="margin-bottom:.8rem"><table><thead><tr><th>Account</th><th>Class</th><th class="right">Items</th><th class="right">Amount</th></tr></thead><tbody>
    ${rows.map(e => `<tr><td><b>${esc(e.code)}</b> <span class="xs muted">${esc(accountName(e.code))}</span></td><td>${catBadge(e.cat)}</td><td class="right">${e.n}</td><td class="right">${money(e.amt)}</td></tr>`).join("")}</tbody>
    <tfoot><tr><td colspan="3" class="right">Total</td><td class="right tot">${money(rows.reduce((t, e) => t + e.amt, 0))}</td></tr></tfoot></table></div>
    ${other ? `<p class="xs muted" style="margin-top:-.4rem">Disposals, repairs and RSMI ticked are not in this summary.</p>` : ""}`;
}

/* ---------------- Posting Status (per AIR) ---------------- */
export function status(main) {
  const airs = fundAirs().filter(a => ["approved", "issued"].includes(a.status));
  const rows = airs.map(a => ({ a, s: postingSummary(a, docsOfAir(a.id)) }));
  main.innerHTML = `<div class="page-head"><div><h1>Posting Status</h1></div>
    <button class="btn" id="csv">Download CSV</button></div><div class="card" id="t"></div>`;
  const t = renderTable($("#t", main), {
    id: "posted", rows, pageSize: 30, defaultSort: 0, defaultDir: -1,
    searchText: r => `${r.a.airNo} ${r.a.office} ${r.a.supplier} ${amountText(r.a.total)} ${insideText({ kind: "air", id: r.a.id })} ${docsOfAir(r.a.id).map(d => `${d.number} ${amountText(d.total)} ${insideText({ kind: "doc", id: d.id })}`).join(" ")}`,
    filters: [{ key: "s", label: "Posting", options: Object.entries(POSTING_STATE).filter(([k]) => k !== "none"), test: (r, v) => r.s.state === v }],
    columns: [
      { label: "AIR No.", render: r => `<b>${esc(r.a.airNo)}</b><div class="xs muted">${fmtDate(r.a.date)}</div>`, sort: r => r.a.airNo },
      { label: "Office", render: r => esc(r.a.office), sort: r => r.a.office },
      { label: "Documents", render: r => docsCell(r.a) },
      { label: "Amount", render: r => money(r.a.total), cls: "right", headCls: "right", sort: r => r.a.total },
      { label: "Posting", render: r => `${postBadge(r.s.state)}<div class="xs muted">${r.s.posted} of ${r.s.total} posted${r.s.unissued ? " · items not yet issued" : ""}</div>`, sort: r => r.s.state }
    ],
    empty: "No approved AIRs in this fund yet.",
    onRow: r => airModal(r.a)
  });
  $("#csv", main).onclick = () => downloadCSV(`Posting-Status-${S.fund}`, ["AIR No.", "AIR Date", "Office", "Supplier", "Amount", "Document", "Doc Date", "Doc Amount", "Posted", "JEV/Ref", "Posting Date", "Posted By", "Remarks"],
    t.rows().flatMap(({ a }) => itemsOf(a).map(i => [a.airNo, a.date, a.office, a.supplier, a.total, itemLabel(i), i.date, i.amount, i.posting.posted ? "Yes" : "No", i.posting.ref || "", i.posting.date || "", i.posting.by?.name || "", i.posting.remarks || ""])));
}
status.deps = ["r:airs", "r:docs", "fund"];

const itemsOf = a => postingItems().filter(i => i.airId === a.id);
function docsCell(a) {
  return itemsOf(a).map(i => `<span class="badge ${i.posting.posted ? "b-ok" : "b-warn"}" title="${i.posting.posted ? `Posted ${esc(i.posting.ref)}` : "Not posted"}">${esc(i.kind === "air" ? "AIR receipt" : `${i.label} ${i.number}`)}</span>`).join(" ") || `<span class="muted small">Nothing issued yet</span>`;
}
function airModal(a) {
  const items = itemsOf(a);
  const m = openModal(`<h2>AIR ${esc(a.airNo)} — posting</h2><p class="muted small">${esc(a.office)} · ${esc(a.supplier)} · ${money(a.total)}</p>
    ${items.map((i, n) => `<div class="post-row ${i.posting.posted ? "posted" : ""}"><div><b>${esc(itemLabel(i))}</b> · ${money(i.amount)}<div class="xs muted">${esc(regOf(i))}</div>
      ${i.posting.posted ? `<div class="xs">Posted ${fmtDate(i.posting.date)} · ${esc(i.posting.ref)} · ${esc(i.posting.by?.name)}</div>${i.posting.remarks ? `<div class="xs muted">Remarks: ${esc(i.posting.remarks)}</div>` : ""}` : ""}</div>
      <div>${can("post") ? (i.posting.posted ? `<button class="btn sm danger" data-un="${n}">Unpost</button>` : `<button class="btn sm primary" data-po="${n}">Post</button>`) : ""}</div></div>`).join("") || `<p class="muted">Nothing to post yet.</p>`}
    <div class="modal-actions"><a class="btn" href="#/airs/${a.id}">Open AIR</a>${can("post") && items.some(i => !i.posting.posted) ? `<button class="btn primary" id="pall">Post AIR and all its documents</button>` : ""}<button class="btn" data-x>Close</button></div>`);
  $("[data-x]", m).onclick = () => m.close();
  $("#pall", m) && ($("#pall", m).onclick = () => { m.close(); postRows([{ key: `air:${a.id}`, airId: a.id, title: `AIR ${a.airNo}`, items: items.filter(i => !i.posting.posted) }]); });
  $$("[data-po]", m).forEach(b => b.onclick = () => { m.close(); const i = items[+b.dataset.po]; postRows([{ key: `${i.kind}:${i.id}`, airId: a.id, title: itemLabel(i), items: [i] }]); });
  $$("[data-un]", m).forEach(b => b.onclick = () => { m.close(); unpost(items[+b.dataset.un], b); });
}

/**
 * Documents Accounting recorded before PIMS: marked posted in one go, each with its own date and one reference, and
 * every PAR / ICS item matched to its registry item (exact Property / Item No. selected; others offered to confirm),
 * so nothing is added to the registry twice. RIS are left out (they are posted with their RSMI).
 */
function alreadyRecorded(rows, registered) {
  const items = rows.flatMap(r => r.items.map(i => ({ ...i, row: r }))).filter(i => !(i.kind === "doc" && i.docType === "ris"));
  const skipped = rows.flatMap(r => r.items).filter(i => i.kind === "doc" && i.docType === "ris");
  const lines = rows.flatMap(r => rowLines(r, registered));
  // best guess: the exact number; else a strong match (description, cost and account) to confirm; else a new item
  const pick = c => c.cands[0]?.exact ? c.cands[0].asset.id : c.cands[0] && c.cands[0].score >= 7 ? c.cands[0].asset.id : "";
  const exact = lines.filter(c => c.cands[0]?.exact).length, guess = lines.filter(c => !c.cands[0]?.exact && pick(c)).length, fresh = lines.length - exact - guess;
  const m = openModal(`<h2>Already recorded — ${items.length} document${items.length === 1 ? "" : "s"}</h2>
    <p class="muted small">For documents Accounting already recorded before PIMS. Each is marked posted with its own date and the reference below; each item on a PAR / ICS is matched to its item in the registry, which then carries the PAR / ICS and its accountable officer — nothing is added twice.</p>
    <form id="rf" class="grid">
      <div class="grid g2"><div><label class="req">Reference</label><input name="ref" value="Recorded in PMS before PIMS"></div><div><label>Remarks</label><input name="remarks" value="Already recorded before PIMS"></div></div>
      <div class="table-wrap"><table><thead><tr><th>Document</th><th>Date (posting date)</th><th class="right">Amount</th></tr></thead><tbody>
        ${items.map(i => `<tr><td><b>${esc(itemLabel(i))}</b>${i.row.airId && i.kind !== "air" ? `<div class="xs muted">${esc(i.row.title)}</div>` : ""}</td><td>${i.date ? fmtDate(i.date) : `<span class="badge b-bad">no date</span>`}</td><td class="right">${money(i.amount)}</td></tr>`).join("")}
      </tbody></table></div>
      ${skipped.length ? `<div class="notice info">${skipped.length} RIS ${skipped.length === 1 ? "is" : "are"} left out: an RIS is posted with its RSMI (Accounting → Reports → RSMI).</div>` : ""}
      ${lines.length ? `<h3 style="margin:.4rem 0 0">Items on the PAR / ICS</h3>
        <p class="small muted" style="margin:0">${exact} matched by Property / Item No.${guess ? ` · <b>${guess} suggested — check them</b>` : ""}${fresh ? ` · ${fresh} not found in the registry (they will be added as new items)` : ""}</p>
        <div class="table-wrap"><table><thead><tr><th>PAR / ICS item</th><th>Item in the registry</th></tr></thead><tbody>
        ${lines.map((c, n) => `<tr class="${c.cands[0]?.exact ? "" : pick(c) ? "check" : ""}"><td><b>${esc(itemLabel(c.item))}</b> · ${esc(c.a.description)}<div class="xs muted">${esc([c.a.propertyNo, money(c.a.cost), c.a.holder?.name].filter(Boolean).join(" · "))}</div></td>
          <td><select data-ln="${n}"><option value="">Add as a new item</option>${c.cands.map(x => `<option value="${esc(x.asset.id)}" ${x.asset.id === pick(c) ? "selected" : ""}>${x.exact ? "Same No.: " : "Match: "}${esc([x.asset.propertyNo || "no Property No.", x.asset.description, money(x.asset.cost), x.asset.holder?.name].filter(Boolean).join(" — "))}</option>`).join("")}</select></td></tr>`).join("")}
        </tbody></table></div>` : ""}
      <div class="form-msg err" id="rm"></div>
      <div class="modal-actions"><button type="button" class="btn" data-x>Cancel</button><button class="btn primary" type="submit" id="rgo">Mark ${items.length} as recorded</button></div>
    </form>`, { size: "wide" });
  $("[data-x]", m).onclick = () => m.close();
  $("#rf", m).onsubmit = e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target).entries());
    if (!String(v.ref || "").trim()) { $("#rm", m).textContent = "Enter the reference."; return; }
    if (items.some(i => !i.date)) { $("#rm", m).textContent = "A document has no date. Untick it, or give it a date first."; return; }
    const matches = Object.fromEntries($$("[data-ln]", m).filter(s => s.value).map(s => [lines[+s.dataset.ln].a.id, s.value]));
    const chosen = Object.values(matches);
    if (new Set(chosen).size !== chosen.length) { $("#rm", m).textContent = "The same registry item is chosen for two PAR / ICS items. Choose one item for each."; return; }
    // saved in groups: one per date (the posting date), at most 40 documents each
    const groups = [];
    for (const [date, list] of Object.entries(items.reduce((g, i) => ((g[i.date] ||= []).push(i), g), {})))
      for (let k = 0; k < list.length; k += 40) groups.push([date, list.slice(k, k + 40)]);
    busy(e.submitter, async () => {
      let done = 0;
      for (const [date, list] of groups) {
        const ids = new Set(list.map(i => i.id));
        const sub = Object.fromEntries(Object.entries(matches).filter(([assetId]) => lines.some(c => c.a.id === assetId && ids.has(c.item.id))));
        await postSelected(list.map(i => ({ kind: i.kind, id: i.id })), { date, ref: v.ref, remarks: v.remarks }, sub);
        done += list.length; e.submitter.textContent = `Saving… ${done} of ${items.length}`;
      }
      m.close();
    }, `${items.length} document${items.length === 1 ? "" : "s"} marked as recorded (${v.ref.trim()})${chosen.length ? ` — ${chosen.length} matched to registry items` : ""}.`).catch(() => {});
  };
}
