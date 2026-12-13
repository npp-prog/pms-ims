// Construction in Progress (Accounting): projects, their billings with matched SWAs, and transfer to PPE when completed.
import { S, can, settings } from "../state.js";
import { $, $$, esc, busy, toast, money, num, fmtDate, manilaToday, opts, accountOpts, renderTable, openModal, confirmBox, downloadCSV, safeLink } from "../ui.js";
import { FUNDS, fundName, accountName, PPE_ACCOUNTS } from "../core/catalog.js";
import { CIP_ACCOUNTS, CIP_COST_FIELDS, CIP_STATUS, billingTotal, cipTotal, cipStatus, cipTransferAccount, defaultLife, residualFor } from "../core/assets.js";
import { saveCip, setCipOverride, saveBilling, deleteBilling, completeCip, saveSwa, deleteSwa, unmatchSwa, changeCipTransferDate, unlinkCip } from "../data.js";
import { specialGroup, COMPONENTS } from "../core/cards.js";
import { attachmentsCard, attachmentsOf } from "./attachments.js";
import { printForm, cipLedgerHtml } from "../print.js";

const clean = () => window.dispatchEvent(new Event("app:clean"));
const badge = (st, p) => `<span class="badge ${{ in_progress: "b-info", finished: "b-warn", completed: "b-ok" }[st]}">${esc(p?.completed?.mode === "subsidy" ? "Transferred as subsidy" : CIP_STATUS[st])}</span>`;
const cipAccountRows = PPE_ACCOUNTS.filter(a => CIP_ACCOUNTS.includes(a[1]));

/* ---------------- projects ---------------- */
export function list(main) {
  const rows = S.d.cip.filter(p => p.fund === S.fund);
  main.innerHTML = `<div class="page-head"><div><h1>Construction in Progress</h1></div>
    <div class="btn-row">${can("manageCip") ? `<button class="btn primary" id="new">New project</button>` : ""}<button class="btn" id="csv">CSV</button><button class="btn" id="cards">Print ledger cards</button></div></div><div class="card" id="t"></div>`;
  const t = renderTable($("#t", main), {
    id: "cip", rows, pageSize: 50, defaultSort: 0,
    searchText: p => `${p.cipNo} ${p.name} ${p.contractor} ${p.location}`,
    filters: [{ key: "s", label: "Status", options: Object.entries(CIP_STATUS), value: "in_progress", test: (p, v) => cipStatus(p) === v },
      { key: "a", label: "Account", options: cipAccountRows.map(a => [a[1], a[2]]), test: (p, v) => p.accountCode === v }],
    columns: [
      { label: "CIP No.", render: p => `<b>${esc(p.cipNo)}</b>`, sort: p => p.cipNo },
      { label: "Project", render: p => `${esc(p.name)}<div class="xs muted">${esc(p.contractor || "By administration")} · ${esc(p.location)}</div>`, sort: p => p.name },
      { label: "Account", render: p => `<span class="small">${esc(accountName(p.accountCode).replace("Construction in Progress - ", ""))}</span>` },
      { label: "Billings", render: p => (p.billings || []).length, cls: "right" },
      { label: "Project cost", render: p => p.projectCost ? money(p.projectCost) : "—", cls: "right", headCls: "right" },
      { label: "Billed to date", render: p => money(cipTotal(p)), sort: p => cipTotal(p), cls: "right", headCls: "right" },
      { label: "Status", render: p => badge(cipStatus(p), p), sort: p => cipStatus(p) }
    ],
    empty: "No projects in this view. Accounting starts a CIP project with New project; contractor billings and SWAs are then added to it.",
    footer: l => `<tr><td colspan="5" class="right">Total</td><td class="right">${money(l.reduce((t, p) => t + cipTotal(p), 0))}</td><td></td></tr>`,
    onRow: p => { location.hash = `#/cip/${p.id}`; }
  });
  $("#new", main) && ($("#new", main).onclick = () => projectModal(null));
  $("#cards", main).onclick = () => t.rows().length ? printForm(t.rows().map(p => cipLedgerHtml(p, billingTotal)).join(""), "landscape") : toast("No projects to print.", "err");
  $("#csv", main).onclick = () => downloadCSV(`CIP-${S.fund}`, ["CIP No.", "Project", "Contractor", "Location", "Account", "Contract Period", "Project Cost", "Billed to Date", "Status"],
    t.rows().map(p => [p.cipNo, p.name, p.contractor, p.location, p.accountCode, p.contractPeriod, p.projectCost, cipTotal(p), CIP_STATUS[cipStatus(p)]]));
}
list.deps = ["r:cip", "fund"];

function projectModal(p) {
  const m = openModal(`<h2>${p ? "Edit project" : "New CIP project"}</h2>
    <form class="grid g2" id="pf">
      <div><label>Fund</label><select name="fund" ${p ? "disabled" : ""}>${opts(FUNDS.map(f => [f.code, f.name]), p?.fund || S.fund)}</select></div>
      <div><label class="req">Account</label><select name="accountCode">${opts(cipAccountRows.map(a => [a[1], `${a[1]} — ${a[2]}`]), p?.accountCode || CIP_ACCOUNTS[0])}</select></div>
      <div><label class="req">CIP No.</label><input name="cipNo" value="${esc(p?.cipNo || "")}" placeholder="e.g. 2026-020-06"></div>
      <div><label>Contractor <span class="muted">(blank if by administration)</span></label><input name="contractor" value="${esc(p?.contractor || "")}"></div>
      <div class="spanall"><label class="req">Name of project</label><textarea name="name">${esc(p?.name || "")}</textarea></div>
      <div><label>Location / office</label><input name="location" value="${esc(p?.location || "")}"></div>
      <div><label>Contract period</label><input name="contractPeriod" value="${esc(p?.contractPeriod || "")}" placeholder="e.g. 180 calendar days"></div>
      <div><label>Project cost (₱)</label><input type="number" step="0.01" min="0" name="projectCost" value="${esc(p?.projectCost || "")}"></div>
      <div class="spanall modal-actions"><button type="button" class="btn" data-x>Cancel</button><button class="btn primary" type="submit">Save</button></div></form>`);
  $("[data-x]", m).onclick = () => m.close();
  $("#pf", m).onsubmit = e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target).entries());
    if (p) v.fund = p.fund;
    if (!p && S.d.cip.some(x => x.fund === v.fund && x.cipNo === v.cipNo.trim())) return toast(`CIP No. ${v.cipNo} is already used in this fund.`, "err");
    busy(e.submitter, async () => { const id = await saveCip(p?.id, v); m.close(); location.hash = `#/cip/${id}`; }, "Project saved.").catch(() => {});
  };
}

export function detail(main, [id]) {
  const p = S.d.cip.find(x => x.id === id);
  if (!p) { main.innerHTML = `<div class="notice warn">Project not found.</div>`; return; }
  const st = cipStatus(p), open = st !== "completed", edit = can("manageCip") && open;
  let run = 0;
  const billings = (p.billings || []).slice().sort((a, b) => String(a.date).localeCompare(String(b.date)));
  main.innerHTML = `<div class="page-head"><div><h1>${esc(p.name)}</h1><p>CIP No. ${esc(p.cipNo)} · ${esc(accountName(p.accountCode))} · ${esc(fundName(p.fund))}</p></div><div class="btn-row">${badge(st, p)}</div></div>
    ${p.completed?.mode === "subsidy" ? `<div class="notice ok">Transferred on ${fmtDate(p.completed.date)} as a subsidy to <b>${esc(p.completed.recipient)}</b> — ${money(p.completed.total)}, not recorded as PPE.${p.completed.ref ? ` Ref. ${esc(p.completed.ref)}.` : ""}${p.completed.remarks ? ` ${esc(p.completed.remarks)}` : ""}</div>`
      : p.completed?.mode === "link" ? `<div class="notice ok">Transferred to PPE on ${fmtDate(p.completed.date)} — linked to its PPE record already in the registry (${esc(p.completed.accountCode)} ${esc(accountName(p.completed.accountCode))}); its cost was left as recorded. <a href="#/assets/${esc(p.completed.assetId)}">Open the PPE record</a></div>`
      : p.completed ? `<div class="notice ok">Transferred to PPE on ${fmtDate(p.completed.date)} — ${money(p.completed.total)} to ${esc(p.completed.accountCode)} ${esc(accountName(p.completed.accountCode))}${p.completed.parentAssetId ? (pa => `, as an addition to <a href="#/assets/${esc(p.completed.parentAssetId)}">${esc(pa?.propertyNo || pa?.description || "its PPE record")}</a> depreciated separately`)(S.d.assets.find(a => a.id === p.completed.parentAssetId)) : p.completed.mode === "add" ? ", added to the cost of its PPE record" : ""}. <a href="#/assets/${esc(p.completed.assetId)}">Open the PPE record</a></div>` : ""}
    ${p.completed && can("manageCip") ? `<div class="btn-row" style="margin:-.4rem 0 1rem"><button class="btn sm" id="tdate">Change date transferred</button>${p.completed.mode === "link" ? `<button class="btn sm" id="unlink">Undo link</button>` : ""}${(p.completed.dateChanges || []).length ? `<span class="xs muted">Changed from ${esc(p.completed.dateChanges.at(-1).from)} by ${esc(p.completed.dateChanges.at(-1).by)}</span>` : ""}</div>` : ""}
    <div class="stats"><div class="stat"><span class="n">${money(cipTotal(p))}</span><span class="l">Billed to date</span></div>
      <div class="stat"><span class="n">${p.projectCost ? money(p.projectCost) : "—"}</span><span class="l">Project cost</span></div>
      <div class="stat"><span class="n">${p.projectCost ? `${num(cipTotal(p) / p.projectCost * 100)}%` : "—"}</span><span class="l">Billed vs project cost</span></div>
      <div class="stat"><span class="n">${billings.length}</span><span class="l">Billings</span></div></div>
    <div class="card"><div class="card-head"><h3>Billings</h3><div class="btn-row">${edit ? `<button class="btn sm primary" id="addb">Add billing</button>` : ""}</div></div>
      <div class="table-wrap"><table><thead><tr><th>Date</th><th>Ref.</th><th>Particulars</th><th class="right">By contract</th><th class="right">By administration</th><th class="right">Adjustments</th><th class="right">Running total</th><th>SWA</th></tr></thead>
      <tbody>${billings.map(b => { run += billingTotal(b); const admin = ["materials", "labor", "overhead", "consultancy", "others"].reduce((t, k) => t + (Number(b[k]) || 0), 0);
        return `<tr class="${edit ? "click" : ""}" data-b="${esc(b.id)}"><td>${fmtDate(b.date)}</td><td>${esc(b.ref)}</td><td>${esc(b.particulars)}${b.remarks ? `<div class="xs muted">${esc(b.remarks)}</div>` : ""}</td>
          <td class="right">${num(b.byContract)}</td><td class="right">${num(admin)}</td><td class="right">${Number(b.adjustments) ? num(b.adjustments) : ""}</td><td class="right"><b>${num(run)}</b></td>
          <td>${b.swaNo ? `<span class="badge b-ok">${esc(b.swaNo)}</span>` : `<span class="badge">No SWA</span>`}</td></tr>`; }).join("") || `<tr><td colspan="8" class="empty">No billings yet.</td></tr>`}</tbody></table></div></div>
    <div class="card"><h3>Details</h3><dl class="kv"><dt>Contractor</dt><dd>${esc(p.contractor || "By administration")}</dd><dt>Location</dt><dd>${esc(p.location || "—")}</dd><dt>Contract period</dt><dd>${esc(p.contractPeriod || "—")}</dd></dl>
      <div class="btn-row" style="margin-top:1rem"><button class="btn sm" id="pr">Print CIP Ledger Card</button>
        ${edit ? `<button class="btn sm" id="ed">Edit details</button>
          ${st === "in_progress" ? `<button class="btn sm" data-ov="finished">Mark construction complete</button>` : `<button class="btn sm" data-ov="in_progress">Back to in progress</button>`}
          <button class="btn sm primary" id="done">Complete → transfer to PPE</button>` : ""}</div></div>`;
  $("#pr", main).onclick = () => printForm(cipLedgerHtml(p, billingTotal), "landscape");
  $("#tdate", main) && ($("#tdate", main).onclick = async e => {
    const last = (p.billings || []).map(b => String(b.date || "")).sort().at(-1) || "";
    const v = await confirmBox({ title: "Change date transferred", body: `Now ${fmtDate(p.completed.date)}.${["link", "subsidy"].includes(p.completed.mode) ? "" : ` The PPE record's ${p.completed.mode === "add" ? "addition" : "date acquired"} moves with it, so depreciation starts the month after.`}${last && p.completed.mode !== "link" ? ` It can't be before the last billing (${fmtDate(last)}).` : ""}`,
      fields: [{ name: "date", label: "Date transferred", type: "date", value: p.completed.date, required: true }], confirmText: "Save date" });
    if (v) busy(e.target, () => changeCipTransferDate(p.id, v.date), "Date transferred changed.").catch(() => {});
  });
  $("#unlink", main) && ($("#unlink", main).onclick = async e => {
    const a = S.d.assets.find(x => x.id === p.completed.assetId);
    const ok = await confirmBox({ title: "Undo link", body: `This project opens again with its ${billings.length} billing${billings.length === 1 ? "" : "s"} (${money(cipTotal(p))}), and is no longer linked to ${esc(a ? `${a.propertyNo || ""} ${a.description}`.trim() : "its PPE record")}. That record's cost stays as it is. Then use Complete → transfer to PPE to add it to a PPE record or make a new one.`, confirmText: "Undo link" });
    if (ok) busy(e.target, () => unlinkCip(p.id), "The link is undone; the project is open again.").catch(() => {});
  });
  if (!edit) return;
  $("#ed", main).onclick = () => projectModal(p);
  $("#addb", main).onclick = () => billingModal(p, null);
  $$("[data-b]", main).forEach(tr => tr.onclick = () => billingModal(p, p.billings.find(b => b.id === tr.dataset.b)));
  $$("[data-ov]", main).forEach(b => b.onclick = () => busy(b, () => setCipOverride(p.id, b.dataset.ov), "Status updated.").catch(() => {}));
  $("#done", main).onclick = () => completeModal(p);
}
detail.deps = ["r:cip", "r:swa", "r:assets"];

function billingModal(p, b) {
  const free = S.d.swa.filter(s => s.fund === p.fund && (!s.matched || s.id === b?.swaId)).sort((x, y) => (x.cipNo === p.cipNo ? -1 : 0) - (y.cipNo === p.cipNo ? -1 : 0));
  const m = openModal(`<h2>${b ? "Edit billing" : "Add billing"}</h2><p class="muted small">${esc(p.cipNo)} · ${esc(p.name)}</p>
    <form class="grid g3" id="bf">
      <div><label class="req">Transaction date</label><input type="date" name="date" value="${esc(b?.date || manilaToday())}"></div>
      <div><label>Billing / DV reference</label><input name="ref" value="${esc(b?.ref || "")}" placeholder="e.g. 1ST BILLING"></div>
      <div><label>Matched SWA</label><select name="swaId">${opts(free.map(s => [s.id, `${s.swaNo} — ${s.contractor || "—"} — ${money(s.cost)}${s.cipNo && s.cipNo !== p.cipNo ? ` (CIP ${s.cipNo})` : ""}`]), b?.swaId || "", "No SWA")}</select></div>
      <div class="spanall"><label>Particulars</label><input name="particulars" value="${esc(b?.particulars || "")}"></div>
      ${CIP_COST_FIELDS.map(([k, l]) => `<div><label>${esc(l)} (₱)</label><input type="number" step="0.01" name="${k}" value="${esc(b?.[k] || "")}"></div>`).join("")}
      <div class="span2"><label>Remarks</label><input name="remarks" value="${esc(b?.remarks || "")}" placeholder="Write FINAL on the last billing"></div>
      <div class="spanall small muted" id="tot"></div>
      <div class="spanall modal-actions">${b ? `<button type="button" class="btn danger" id="del" style="margin-right:auto">Delete</button>` : ""}<button type="button" class="btn" data-x>Cancel</button><button class="btn primary" type="submit">Save billing</button></div></form>`, { size: "wide" });
  const f = $("#bf", m);
  // choosing an SWA fills the billing's amount (by contract) and particulars from it
  f.swaId.onchange = () => {
    const w = S.d.swa.find(x => x.id === f.swaId.value); if (!w) return;
    f.byContract.value = w.cost || "";
    f.particulars.value = w.particulars || `SWA ${w.swaNo}${w.percent != null ? ` — ${num(w.percent)}% accomplishment` : ""}${w.contractor ? ` (${w.contractor})` : ""}`;
    if (!f.ref.value) f.ref.value = `SWA ${w.swaNo}`;
    tot();
  };
  const tot = () => { $("#tot", m).textContent = `This billing: ${money(billingTotal(Object.fromEntries(new FormData(f).entries())))}`; };
  f.addEventListener("input", tot); tot();
  $("[data-x]", m).onclick = () => m.close();
  f.onsubmit = e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f).entries());
    busy(e.submitter, async () => { await saveBilling(p.id, b?.id, v, v.swaId); m.close(); clean(); }, "Billing saved.").catch(() => {});
  };
  $("#del", m) && ($("#del", m).onclick = async () => {
    if (!(await confirmBox({ title: "Delete this billing?", body: "Its SWA is released so it can be matched again.", confirmText: "Delete", danger: true }))) return;
    busy(null, () => deleteBilling(p.id, b.id), "Billing deleted.").then(() => m.close()).catch(() => {});
  });
}

function completeModal(p) {
  const total = cipTotal(p), code = cipTransferAccount(p.accountCode);
  const compFields = c => { const g = specialGroup(c); return COMPONENTS[g] ? `<div class="spanall xs muted">Split the ${money(total)} by component (optional; must add up to the total)${g === "road" ? ". The Road Lot part is land: it becomes the residual value and is never depreciated" : ""}.</div>
    ${COMPONENTS[g].map(([k, l]) => `<div><label>${esc(l)}</label><input type="number" min="0" step="0.01" name="cp_${k}"></div>`).join("")}` : ""; };
  // already transferred before PIMS: its PPE record in the registry (same fund), likely matches first (same cost, then name)
  const words = new Set(String(p.name).toLowerCase().split(/\W+/).filter(w => w.length > 3));
  const score = a => (Math.abs((Number(a.cost) || 0) - total) < 0.01 ? 100 : 0) + String(a.description).toLowerCase().split(/\W+/).filter(w => words.has(w)).length;
  const linked = new Set(S.d.cip.filter(x => x.completed?.assetId).map(x => x.completed.assetId));
  const ppe = S.d.assets.filter(a => a.fund === p.fund && a.itemType === "ppe" && a.status !== "cancelled")
    .map(a => ({ a, s: score(a) })).sort((x, y) => y.s - x.s || String(x.a.description).localeCompare(String(y.a.description))).map(x => x.a);
  const assetOpt = a => [a.id, `${a.propertyNo || "—"} — ${a.description} · ${a.accountCode} · ${money(a.cost)}${a.dateAcquired ? ` · ${fmtDate(a.dateAcquired)}` : ""}${linked.has(a.id) ? " · linked to another CIP" : ""}`];
  // an addition (capitalized) to any PPE record on hand in the fund: a road, building, plaza or other structure
  const targets = ppe.filter(a => ["active", "returned"].includes(a.status));
  const compOpts = a => { const g = specialGroup(a?.accountCode), c = COMPONENTS[g];
    return c ? opts(c.map(([k, l]) => [k, l]), g === "road" ? "pavement" : g === "buildings" ? "building" : "", g === "road" ? undefined : "No component") : ""; };
  const modes = [["new", "A new PPE record"], ...(targets.length ? [["add", "An addition to an existing PPE record (road, building, plaza…)"]] : []), ["link", "Already in the registry — link its PPE record"], ["subsidy", "A subsidy to a barangay or another LGU (not recorded as an asset)"]];
  const m = openModal(`<h2>Complete → transfer to PPE</h2><p class="muted small">${esc(p.name)} — the ${money(total)} billed to date ${targets.length ? "becomes a new PPE record, or is added to the cost of an existing one (a road, building, plaza…)," : "becomes a new PPE record"} and this project closes. If it was transferred before PIMS, link it to its PPE record in the registry instead (its cost stays as recorded); if it was built for a barangay or another LGU, transfer it as a subsidy (not recorded as PPE). This can't be undone here.</p>
    <form class="grid g2" id="cf">
      <div class="spanall"><label>Transfer as</label><select name="mode">${opts(modes, "new")}</select></div>
      <div class="spanall" data-link hidden><label class="req">PPE record in the registry</label>
        <input type="search" id="lq" placeholder="Search…" aria-label="Search the PPE records" style="margin-bottom:.35rem">
        <select name="linkAssetId" aria-label="PPE record in the registry">${opts(ppe.map(assetOpt), "", "Choose its PPE record")}</select>
        <div class="xs muted">Records with the same cost as the billed total (${money(total)}) or a similar name are listed first.</div></div>
      <div class="spanall" data-sub hidden><label class="req">Given to (barangay or LGU)</label><input name="recipient" aria-label="Given to (barangay or LGU)">
        <div class="xs muted">The ${money(total)} is not recorded as PPE: the project closes as a subsidy to them.</div></div>
      <div data-sub hidden><label>Reference (JEV, DV or deed no.)</label><input name="ref"></div>
      <div data-sub hidden><label>Remarks</label><input name="remarks"></div>
      ${targets.length ? `
        <div class="spanall" data-add hidden><label class="req">PPE record to add to</label>
          <input type="search" id="tq" placeholder="Search…" aria-label="Search the PPE records to add to" style="margin-bottom:.35rem">
          <select name="targetAssetId" aria-label="PPE record to add to">${opts(targets.map(assetOpt), "", "Choose the PPE record")}</select>
          <div class="xs muted" data-hint>The ${money(total)} is added to its cost as an addition dated the date completed; it is depreciated with it from the month after.</div></div>
        <div class="spanall" data-add hidden><label>Depreciate it</label><select name="depr">${opts([["together", "Together with it — added to its cost"], ["separately", "Separately — a record of its own, attached to it, with its own useful life"]], "together")}</select></div>
        <div data-add data-comp hidden><label>Component</label><select name="component"></select></div>` : ""}
      <div class="spanall" data-new><label class="req">PPE account</label><select name="accountCode">${accountOpts(PPE_ACCOUNTS.filter(a => a[3]), code)}</select></div>
      <div><label class="req" data-date>Date completed</label><input type="date" name="date" value="${manilaToday()}"></div>
      <div data-new data-sep><label>Property No.</label><input name="propertyNo"></div>
      <div data-new data-sep><label>Useful life (years)</label><input type="number" min="0" step="1" name="life" value="${defaultLife(code)}"></div>
      <div data-new data-sep><label>Residual value (₱)</label><input type="number" min="0" step="0.01" name="residual" value="${residualFor(code, total)}"><div class="xs muted">Leave blank to compute it.</div></div>
      <div data-new><label>Location / office</label><input name="location" value="${esc(p.location || "")}"></div>
      <div data-new><label>Accountable officer</label><input name="holder" value="${esc(settings().signatories.propertyCustodian || "")}"></div>
      <div class="spanall grid g2" data-new id="cpc" style="margin:0">${compFields(code)}</div>
      <div class="spanall form-msg err" id="cm"></div>
      <div class="spanall modal-actions"><button type="button" class="btn" data-x>Cancel</button><button class="btn primary" type="submit">Transfer ${money(total)} to PPE</button></div></form>`);
  const f = $("#cf", m);
  f.accountCode.onchange = () => { f.life.value = defaultLife(f.accountCode.value); f.residual.value = residualFor(f.accountCode.value, total); $("#cpc", m).innerHTML = compFields(f.accountCode.value); };
  const sub = $("button[type=submit]", m);
  f.mode.onchange = () => {
    const md = f.mode.value;
    const sep = md === "add" && f.depr?.value === "separately";
    $$("[data-add]", m).forEach(x => { x.hidden = md !== "add"; }); $$("[data-new]", m).forEach(x => { x.hidden = md !== "new" && !(sep && x.hasAttribute("data-sep")); }); $$("[data-link]", m).forEach(x => { x.hidden = md !== "link"; }); $$("[data-sub]", m).forEach(x => { x.hidden = md !== "subsidy"; });
    $("[data-date]", m).textContent = md === "link" || md === "subsidy" ? "Date transferred" : "Date completed";
    if (md === "link" && f.linkAssetId.value) f.date.value = S.d.assets.find(a => a.id === f.linkAssetId.value)?.dateAcquired || f.date.value;
    sub.textContent = md === "link" ? "Link and close the project" : md === "subsidy" ? `Transfer ${money(total)} as a subsidy` : `Transfer ${money(total)} to PPE`;
  };
  // the search narrows the list; choosing a record takes its date acquired as the date transferred
  $("#lq", m).oninput = () => { const q = $("#lq", m).value.trim().toLowerCase(), cur = f.linkAssetId.value;
    f.linkAssetId.innerHTML = opts(ppe.filter(a => a.id === cur || !q || `${a.propertyNo} ${a.description} ${a.accountCode} ${a.cost} ${a.location || ""}`.toLowerCase().includes(q)).map(assetOpt), cur, "Choose its PPE record"); };
  f.linkAssetId.onchange = () => { const a = S.d.assets.find(x => x.id === f.linkAssetId.value); if (a?.dateAcquired) f.date.value = a.dateAcquired; };
  if (f.targetAssetId) {
    // the component list follows the record chosen (roads, buildings and other structures have components)
    const comp = () => { const a = S.d.assets.find(x => x.id === f.targetAssetId.value), o = compOpts(a), sep = f.depr.value === "separately";
      f.component.innerHTML = o; $("[data-comp]", m).hidden = f.mode.value !== "add" || !o || sep;
      // depreciated separately: its own useful life and residual value, on the account of the record it is attached to
      $("[data-hint]", m).textContent = sep ? `The ${money(total)} becomes a PPE record of its own on the same account, attached to this one, depreciated over its own useful life from the month after the date completed.`
        : `The ${money(total)} is added to its cost as an addition dated the date completed; it is depreciated with it from the month after.`;
      if (a && sep) { f.life.value = defaultLife(a.accountCode); f.residual.value = residualFor(a.accountCode, total); } };
    f.targetAssetId.onchange = comp;
    f.depr.onchange = () => f.mode.onchange();
    const prev = f.mode.onchange; f.mode.onchange = () => { prev(); comp(); };
    $("#tq", m).oninput = () => { const q = $("#tq", m).value.trim().toLowerCase(), cur = f.targetAssetId.value;
      f.targetAssetId.innerHTML = opts(targets.filter(a => a.id === cur || !q || `${a.propertyNo} ${a.description} ${a.accountCode} ${a.cost} ${a.location || ""}`.toLowerCase().includes(q)).map(assetOpt), cur, "Choose the PPE record"); comp(); };
  }
  $("[data-x]", m).onclick = () => m.close();
  f.onsubmit = e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(f).entries());
    if (v.mode === "add" && v.depr === "separately") { v.separate = "1"; Object.keys(v).filter(k => k.startsWith("cp_")).forEach(k => delete v[k]); }
    const components = {};
    for (const [k, x] of Object.entries(v)) if (k.startsWith("cp_") && x !== "") components[k.slice(3)] = Number(x);
    if (Object.keys(components).length) {
      v.components = components;
      if (specialGroup(v.accountCode) === "road" && components.lot && v.residual === String(residualFor(v.accountCode, total))) v.residual = "";
    }
    $("#cm", m).textContent = "";
    busy(e.submitter, async () => {
      try { const aid = await completeCip(p.id, v); m.close(); if (aid) location.hash = `#/assets/${aid}`; } catch (err) { $("#cm", m).textContent = err.message; throw err; }
    }, v.mode === "link" ? "Linked to its PPE record; the project is closed." : v.mode === "subsidy" ? "Transferred as a subsidy; the project is closed." : "Transferred to PPE.").catch(() => {});
  };
}

/* ---------------- SWA ---------------- */
export function swaList(main) {
  const rows = S.d.swa.filter(s => s.fund === S.fund);
  main.innerHTML = `<div class="page-head"><div><h1>Statements of Work Accomplished</h1></div>
    <div class="btn-row">${can("encodeSwa") ? `<button class="btn primary" id="new">New SWA</button>` : ""}<button class="btn" id="csv">CSV</button></div></div><div class="card" id="t"></div>`;
  const t = renderTable($("#t", main), {
    id: "swa", rows, pageSize: 50, defaultSort: 0, defaultDir: -1,
    searchText: s => `${s.swaNo} ${s.cipNo} ${s.contractor}`,
    filters: [{ key: "m", label: "Matched", options: [["y", "Matched"], ["n", "Not matched"]], test: (s, v) => !!s.matched === (v === "y") }],
    columns: [
      { label: "Date", render: s => fmtDate(s.date), sort: s => s.date },
      { label: "SWA No.", render: s => `<b>${esc(s.swaNo)}</b>`, sort: s => s.swaNo },
      { label: "CIP No.", render: s => esc(s.cipNo || "—") },
      { label: "Contractor", render: s => esc(s.contractor || "—") },
      { label: "% done", render: s => s.percent == null ? "—" : `${num(s.percent)}%`, cls: "right" },
      { label: "Cost", render: s => money(s.cost), sort: s => s.cost, cls: "right", headCls: "right" },
      { label: "Document", render: s => { const n = attachmentsOf([{ type: "swa", id: s.id }]).length; return `${n ? `<span class="badge b-ok">${n} file${n === 1 ? "" : "s"}</span> ` : ""}${safeLink(s.docLink) ? `<a href="${esc(safeLink(s.docLink))}" target="_blank" rel="noopener">Link</a>` : n ? "" : "—"}`; } },
      { label: "Status", render: s => s.matched ? `<a class="badge b-ok" href="#/cip/${esc(s.matchedProjectId)}">Matched</a>${can("manageCip") ? ` <button class="btn sm" data-um="${esc(s.id)}">Unmatch</button>` : ""}` : `<span class="badge b-warn">Not matched</span>` }
    ],
    empty: "No SWAs yet.",
    onRow: s => can("encodeSwa") && !s.matched ? swaModal(s) : s.matched ? (location.hash = `#/cip/${s.matchedProjectId}`) : null
  });
  $("#t", main).addEventListener("click", async e => {
    const b = e.target.closest("[data-um]"); if (!b) return;
    e.stopPropagation();
    const w = rows.find(x => x.id === b.dataset.um);
    if (await confirmBox({ title: `Unmatch SWA ${w.swaNo}?`, body: "The billing stays; it just no longer has this SWA, and the SWA can be matched again.", confirmText: "Unmatch" })) busy(b, () => unmatchSwa(w.id), "SWA unmatched.").catch(() => {});
  }, true);
  $("#new", main) && ($("#new", main).onclick = () => swaModal(null));
  $("#csv", main).onclick = () => downloadCSV(`SWA-${S.fund}`, ["Date", "SWA No.", "CIP No.", "Contractor", "Percent", "Cost", "Matched", "Document"], t.rows().map(s => [s.date, s.swaNo, s.cipNo, s.contractor, s.percent ?? "", s.cost, s.matched ? "Yes" : "No", s.docLink]));
}
swaList.deps = ["r:swa", "r:cip", "r:attachments", "fund"];

function swaModal(s) {
  const cips = S.d.cip.filter(p => p.fund === (s?.fund || S.fund) && p.status !== "completed");
  const m = openModal(`<h2>${s ? "Edit SWA" : "New Statement of Work Accomplished"}</h2>
    <form class="grid g2" id="sf">
      <div><label>Fund</label><select name="fund" ${s ? "disabled" : ""}>${opts(FUNDS.map(f => [f.code, f.name]), s?.fund || S.fund)}</select></div>
      <div><label class="req">Transaction date</label><input type="date" name="date" value="${esc(s?.date || manilaToday())}"></div>
      <div><label class="req">SWA No.</label><input name="swaNo" value="${esc(s?.swaNo || "")}"></div>
      <div><label>CIP No.</label><input name="cipNo" list="cipl" value="${esc(s?.cipNo || "")}"><datalist id="cipl">${cips.map(p => `<option value="${esc(p.cipNo)}">${esc(p.name)}</option>`).join("")}</datalist></div>
      <div><label>Contractor</label><input name="contractor" value="${esc(s?.contractor || "")}"></div>
      <div><label>Cost (₱)</label><input type="number" step="0.01" min="0" name="cost" value="${esc(s?.cost ?? "")}"></div>
      <div><label>Accomplishment (%)</label><input type="number" step="0.01" min="0" max="100" name="percent" value="${esc(s?.percent ?? "")}"></div>
      <div class="spanall"><label>Particulars</label><input name="particulars" value="${esc(s?.particulars || "")}" placeholder="e.g. 2nd partial billing — 60% accomplishment of the concreting works"></div>
      <div class="spanall"><label>Remarks</label><input name="remarks" value="${esc(s?.remarks || "")}"></div>
      <div class="spanall modal-actions">${s ? `<button type="button" class="btn danger" id="del" style="margin-right:auto">Delete</button>` : ""}<button type="button" class="btn" data-x>Cancel</button><button class="btn primary" type="submit">Save</button></div></form>
    ${s ? `<div id="swa-att" style="margin-top:1rem"></div>` : `<p class="small muted" style="margin-top:.8rem">Save the SWA first, then open it again to upload the scanned copy.</p>`}`, { size: "wide" });
  if (s) attachmentsCard($("#swa-att", m), { type: "swa", id: s.id, office: "", fund: s.fund, label: `SWA ${s.swaNo}` },
    { title: "Scanned SWA", labels: ["Signed SWA", "Photos of the work", "Other"], defaultLabel: "Signed SWA", canAdd: can("encodeSwa") || can("manageCip") });
  $("[data-x]", m).onclick = () => m.close();
  $("#sf", m).onsubmit = e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target).entries());
    if (s) v.fund = s.fund;
    v.docLink = s?.docLink || ""; // a link saved before is kept; scanned SWAs are uploaded below
    if (S.d.swa.some(x => x.fund === v.fund && x.swaNo === v.swaNo.trim() && x.id !== s?.id)) return toast(`SWA No. ${v.swaNo} is already used in this fund.`, "err");
    busy(e.submitter, async () => { await saveSwa(s?.id, v); m.close(); }, "SWA saved.").catch(() => {});
  };
  $("#del", m) && ($("#del", m).onclick = async () => {
    if (!(await confirmBox({ title: `Delete SWA ${s.swaNo}?`, confirmText: "Delete", danger: true }))) return;
    busy(null, () => deleteSwa(s.id), "SWA deleted.").then(() => m.close()).catch(() => {});
  });
}
