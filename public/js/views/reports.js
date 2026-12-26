// Reports: RSMI, summary by account (for reconciliation with the Trial Balance), and AIR monitoring.
import { S, can, fundAirs, fundDocs, docsOfAir, fundAssets } from "../state.js";
import { $, $$, esc, money, num, qty, fmtDate, manilaToday, downloadCSV, renderTable, busy, confirmBox, toast, onDateSet } from "../ui.js";
import { createRsmi, cancelRsmi, postRsmi, saveRsmiExpense, updateRsmiRis } from "../data.js";
import { numberingFor } from "../core/logic.js";
import { accumAsOf, impairmentAsOf, periodOf, periodEnd } from "../core/assets.js";
import { printCards } from "./assetforms.js";
import { fundName, accountName, CATEGORIES } from "../core/catalog.js";
import { rsmi, rsmiDate, rsmiEntry, rsmiExpense, supplyExpenseCodes, expenseName, rsmiMonths, postingSummary, AIR_STATUS, POSTING_STATE, round2 } from "../core/logic.js";
import { printForm, rsmiHtml, tableReportHtml } from "../print.js";
import { mountDms } from "../dms.js";

const st = { tab: "rsmi", from: manilaToday().slice(0, 8) + "01", to: manilaToday(), month: "" };
const monthName = p => new Date(`${p}-01T00:00:00`).toLocaleDateString("en-PH", { month: "long", year: "numeric" });

export function reports(main) {
  main.innerHTML = `<div class="page-head"><div><h1>Reports</h1></div></div>
    <div class="tabs">${[["rsmi", "RSMI"], ["accounts", "Summary by Account"], ["posted", "Posted by JEV"], ["monitor", "AIR Monitoring"], ["parmon", "PAR Monitoring"], ["icsmon", "ICS Monitoring"], ["carmon", "CAR Monitoring"], ["accountability", "Accountability"], ["disposed", "Disposed / Retired"]].map(([k, l]) => `<button data-t="${k}" class="${st.tab === k ? "active" : ""}">${l}</button>`).join("")}</div>
    <div class="card"><div class="table-tools" data-nodirty ${["accountability", "disposed"].includes(st.tab) ? "hidden" : ""}>
      <div ${st.tab === "rsmi" ? "hidden" : ""}><label>From</label><input type="date" id="from" value="${st.from}"></div><div ${st.tab === "rsmi" ? "hidden" : ""}><label>To</label><input type="date" id="to" value="${st.to}"></div>
      <div class="grow"></div><div class="btn-row" style="align-self:flex-end"><button class="btn" id="csv">Download CSV</button><button class="btn primary" id="pr">Print</button></div></div>
      <div id="out"></div></div>`;
  $$(".tabs [data-t]", main).forEach(b => b.onclick = () => { st.tab = b.dataset.t; reports(main); });
  onDateSet($("#from", main), v => { st.from = v; draw(main); });
  onDateSet($("#to", main), v => { st.to = v; draw(main); });
  draw(main);
}
reports.deps = ["r:airs", "r:docs", "r:assets", "r:depr", "r:movements", "r:repairs", "r:rsmis", "r:ccars", "fund"];

const inRange = d => (!st.from || d >= st.from) && (!st.to || d <= st.to);

function draw(main) {
  const out = $("#out", main);
  if (st.tab === "accountability") return accountability(out);
  if (st.tab === "disposed") return disposed(out);
  if (st.tab === "rsmi") return rsmiTab(main, out);
  if (["parmon", "icsmon", "carmon"].includes(st.tab)) return docMonitor(main, out, st.tab);
  if (st.tab === "posted") return postedLedger(main, out);
  if (st.tab === "accounts") {
    const acc = new Map();
    const get = (code, cat) => { if (!acc.has(code)) acc.set(code, { code, cat, received: 0, issued: 0, posted: 0 }); return acc.get(code); };
    for (const a of fundAirs()) if (["approved", "issued"].includes(a.status) && inRange(a.acceptance?.dateReceived || a.date))
      for (const l of a.lines) { const r = get(l.accountCode, l.category); r.received = round2(r.received + l.amount); if (l.category === "cons" && a.posting?.posted) r.posted = round2(r.posted + l.amount); }
    for (const d of fundDocs()) if (d.status !== "cancelled" && inRange(d.date))
      for (const l of d.lines) { const r = get(l.accountCode, { par: "ppe", ics: "sx", ris: "cons" }[d.docType]); r.issued = round2(r.issued + l.amount); if (d.docType !== "ris" && d.posting?.posted) r.posted = round2(r.posted + l.amount); }
    const rows = [...acc.values()].sort((a, b) => a.code.localeCompare(b.code));
    const tot = k => rows.reduce((t, r) => t + r[k], 0);
    out.innerHTML = `<p class="small muted">Per account: value received on approved AIRs (by date received), value issued on PAR / ICS / RIS (by date issued), and value posted by Accounting (PAR / ICS when posted; supplies when the AIR receipt is posted). Use it to reconcile with the Trial Balance.</p>
      <div class="table-wrap"><table><thead><tr><th>Account</th><th>Type</th><th class="right">Received (AIR)</th><th class="right">Issued</th><th class="right">Posted</th></tr></thead>
      <tbody>${rows.map(r => `<tr><td><b>${esc(r.code)}</b> ${esc(accountName(r.code))}</td><td>${esc(CATEGORIES[r.cat]?.short || "")}</td><td class="right">${num(r.received)}</td><td class="right">${num(r.issued)}</td><td class="right">${num(r.posted)}</td></tr>`).join("") || `<tr><td colspan="5" class="empty">Nothing in this period.</td></tr>`}</tbody>
      <tfoot><tr><td colspan="2" class="right">Total</td><td class="right">${money(tot("received"))}</td><td class="right">${money(tot("issued"))}</td><td class="right">${money(tot("posted"))}</td></tr></tfoot></table></div>`;
    const headers = ["Account", "Account Name", "Type", "Received", "Issued", "Posted"];
    const data = rows.map(r => [r.code, accountName(r.code), CATEGORIES[r.cat]?.short || "", r.received, r.issued, r.posted]);
    $("#csv", main).onclick = () => downloadCSV(`Summary-by-Account-${S.fund}-${st.from}-${st.to}`, headers, data);
    $("#pr", main).onclick = () => printForm(tableReportHtml("SUMMARY BY ACCOUNT", `${fundName(S.fund)} · ${fmtDate(st.from)} to ${fmtDate(st.to)}`, headers,
      data.map(r => [r[0], r[1], r[2], num(r[3]), num(r[4]), num(r[5])]), ["", "TOTAL", "", num(tot("received")), num(tot("issued")), num(tot("posted"))]), "landscape");
  } else {
    // every column sorts (A–Z / Z–A, first to last); search and status / posting filters
    const airDate = a => a.airDate || a.date;
    const all = fundAirs().filter(a => a.airNo && inRange(airDate(a)))
      .map(a => { const docs = docsOfAir(a.id).filter(d => d.status !== "cancelled"); return { a, docs, ps: postingSummary(a, docs) }; });
    out.innerHTML = `<p class="small muted">Every AIR dated in the period, its stage, the documents issued from it and its Accounting posting status. Click a column heading to sort it; click again to reverse.</p><div id="mt"></div>`;
    const t = renderTable($("#mt", out), {
      id: "air-monitor", rows: all, pageSize: 100, defaultSort: 1, defaultDir: 1,
      searchText: ({ a, docs }) => `${a.airNo} ${a.office} ${a.supplier} ${docs.map(d => d.number).join(" ")}`, searchPlaceholder: "AIR no., office, supplier, PAR / ICS / RIS no.",
      filters: [{ key: "s", label: "Status", options: Object.entries(AIR_STATUS).filter(([k]) => !["draft", "submitted", "returned", "ccar"].includes(k)), test: ({ a }, v) => a.status === v },
        { key: "p", label: "Posting", options: Object.entries(POSTING_STATE), test: ({ ps }, v) => ps.state === v }],
      columns: [
        { label: "AIR No.", render: ({ a }) => `<a href="#/airs/${a.id}">${esc(a.airNo)}</a>`, sort: ({ a }) => a.airNo },
        { label: "Date", render: ({ a }) => fmtDate(airDate(a)), sort: ({ a }) => `${airDate(a)} ${a.airNo}` },
        { label: "Office", render: ({ a }) => esc(a.office), sort: ({ a }) => a.office || "" },
        { label: "Supplier", render: ({ a }) => esc(a.supplier), sort: ({ a }) => a.supplier || "" },
        { label: "Amount", render: ({ a }) => num(a.total), sort: ({ a }) => a.total || 0, cls: "right", headCls: "right" },
        { label: "Status", render: ({ a }) => `<span class="badge ${a.status === "cancelled" ? "b-bad" : a.status === "issued" ? "b-ok" : "b-info"}">${esc(AIR_STATUS[a.status] || a.status)}</span>`, sort: ({ a }) => a.status },
        { label: "PAR / ICS / RIS", render: ({ docs }) => `<span class="small">${docs.map(d => `${d.docType.toUpperCase()} ${esc(d.number)}`).join(", ") || "—"}</span>`, sort: ({ docs }) => docs.map(d => d.number).join(" ") },
        { label: "Posting", render: ({ ps }) => `${esc(POSTING_STATE[ps.state])} (${ps.posted}/${ps.total})`, sort: ({ ps }) => ps.state }
      ],
      empty: "No AIRs in this period."
    });
    const rows = () => t.rows();
    const headers = ["AIR No.", "Date", "Office", "Supplier", "Amount", "Status", "Documents", "Posting"];
    const data = () => rows().map(({ a, docs, ps }) => [a.airNo, airDate(a), a.office, a.supplier, a.total, AIR_STATUS[a.status], docs.map(d => `${d.docType.toUpperCase()} ${d.number}`).join("; "), `${POSTING_STATE[ps.state]} (${ps.posted}/${ps.total})`]);
    $("#csv", main).onclick = () => downloadCSV(`AIR-Monitoring-${S.fund}-${st.from}-${st.to}`, headers, data());
    $("#pr", main).onclick = () => printForm(tableReportHtml("AIR MONITORING REPORT", `${fundName(S.fund)} · ${fmtDate(st.from)} to ${fmtDate(st.to)}`, headers, data().map(r => [r[0], fmtDate(r[1]), r[2], r[3], num(r[4]), r[5], r[6], r[7]])), "landscape");
  }
}

/* ---------------- property accountability (PMS reports) ---------------- */
const per = () => periodOf(manilaToday());
const carrying = a => a.itemType === "ppe" ? Math.round((a.cost - accumAsOf(a, per(), S.d.depr) - impairmentAsOf(a, per())) * 100) / 100 : a.cost;
const STATUS_NAMES = { active: "In use", returned: "Returned to GSO", disposed: "Disposed" };

function accountability(out) {
  const rows = fundAssets().filter(a => a.status !== "cancelled");
  out.innerHTML = `<p class="small muted">Property by accountable officer and office, as of today. Filter, then download, print the list, or print the Ledger / Property Cards of the items listed.</p>
    <div id="at"></div><div class="btn-row end"><button class="btn sm" id="alc">Ledger Cards</button><button class="btn sm" id="apc">Property Cards</button><button class="btn sm" id="atg">ID tags</button><button class="btn sm" id="acsv">CSV</button><button class="btn sm primary" id="apr">Print list</button></div>`;
  const officers = [...new Set(rows.map(a => a.holder?.name).filter(Boolean))].sort();
  const offices = [...new Set(rows.map(a => a.holder?.office).filter(Boolean))].sort();
  const t = renderTable($("#at", out), {
    id: "accountability", rows, pageSize: 50, defaultSort: 0,
    searchText: a => `${a.propertyNo} ${a.description} ${a.holder?.name} ${a.holder?.office} ${a.articleType}`,
    filters: [
      { key: "c", label: "Category", options: [["ppe", "PPE"], ["sx", "Semi-expendable"]], test: (a, v) => a.itemType === v },
      { key: "t", label: "Account", options: [...new Set(rows.map(a => a.accountCode))].sort().map(c => [c, `${c} ${accountName(c)}`]), test: (a, v) => a.accountCode === v },
      { key: "o", label: "Officer", options: [["__none", "No officer"], ...officers], test: (a, v) => v === "__none" ? !a.holder?.name : a.holder?.name === v },
      { key: "f", label: "Office", options: [...offices.map(x => [x, x]), ["__none", "No office"]], test: (a, v) => v === "__none" ? !String(a.holder?.office || "").trim() : a.holder?.office === v },
      { key: "s", label: "Status", options: [["onhand", "On hand"], ...Object.entries(STATUS_NAMES)], value: "onhand", test: (a, v) => v === "onhand" ? a.status !== "disposed" : a.status === v }
    ],
    columns: [
      { label: "Accountable officer", render: a => `${esc(a.holder?.name || "—")}<div class="xs muted">${esc(a.holder?.office || "")}</div>`, sort: a => `${a.holder?.name || "~"} ${a.propertyNo}` },
      { label: "Property / Item No.", render: a => esc(a.propertyNo || "—"), sort: a => a.propertyNo || "" },
      { label: "Description", render: a => `${esc(a.description)}<div class="xs muted">${esc(a.accountCode)} ${esc(accountName(a.accountCode))}</div>`, sort: a => a.description },
      { label: "Acquired", render: a => fmtDate(a.dateAcquired), sort: a => a.dateAcquired || "" },
      { label: "Cost", render: a => num(a.cost), sort: a => a.cost, cls: "right", headCls: "right" },
      { label: "Carrying", render: a => num(carrying(a)), sort: a => carrying(a), cls: "right", headCls: "right" },
      { label: "Status", render: a => `<span class="badge ${a.status === "disposed" ? "b-bad" : a.status === "returned" ? "b-warn" : "b-ok"}">${esc(STATUS_NAMES[a.status] || a.status)}</span>` }
    ],
    empty: "No property matches.",
    footer: l => `<tr><td colspan="4" class="right">Total (${l.length})</td><td class="right">${money(l.reduce((t, a) => t + a.cost, 0))}</td><td class="right">${money(l.reduce((t, a) => t + carrying(a), 0))}</td><td></td></tr>`,
    onRow: a => { location.hash = `#/assets/${a.id}`; }
  });
  const headers = ["Accountable Officer", "Office", "Category", "Property/Item No.", "Description", "Account", "Date Acquired", "Qty", "Unit", "Cost", "Carrying Amount", "Status", "PAR/ICS"];
  const data = () => t.rows().map(a => [a.holder?.name || "", a.holder?.office || "", a.itemType === "ppe" ? "PPE" : "Semi-expendable", a.propertyNo, a.description, a.accountCode, a.dateAcquired, a.qty, a.unit, a.cost, carrying(a), STATUS_NAMES[a.status] || a.status, a.parIcs?.number || a.source?.number || ""]);
  $("#acsv", out).onclick = () => downloadCSV(`Accountability-${S.fund}-${manilaToday()}`, headers, data());
  $("#apr", out).onclick = () => printForm(tableReportHtml("REPORT ON PROPERTY ACCOUNTABILITY", `${fundName(S.fund)} · as of ${fmtDate(manilaToday())}`,
    ["Accountable Officer", "Office", "Property No.", "Description", "Acquired", "Cost", "Carrying", "Status"], data().map(r => [r[0], r[1], r[3], r[4], fmtDate(r[6]), num(r[9]), num(r[10]), r[11]]),
    ["", "", "", `TOTAL (${t.rows().length})`, "", num(t.rows().reduce((x, a) => x + a.cost, 0)), num(t.rows().reduce((x, a) => x + carrying(a), 0)), ""]), "landscape");
  $("#alc", out).onclick = () => printCards(t.rows(), "ledger");
  $("#apc", out).onclick = () => printCards(t.rows(), "property");
  $("#atg", out).onclick = () => printCards(t.rows(), "tags");
}

/** Posted by JEV: every line Accounting has posted (the Posted column of Summary by Account — supplies when the AIR
 *  receipt is posted, PAR / ICS when posted), by posting date, JEV No. and account, with a running total per account
 *  (or per JEV). */
function postedEntries() {
  const out = [];
  // one row per JEV and account: the lines of the same JEV and account are summed, their documents listed
  const rows = new Map();
  const add = (p, code, amount, doc, href) => {
    const e = { date: p.date || "", jev: String(p.ref || "").trim(), remarks: String(p.remarks || "").trim(), code: code || "" };
    const k = `${e.jev}|${e.code}|${e.date}`, row = rows.get(k) || rows.set(k, { ...e, amount: 0, n: 0, docs: new Map() }).get(k);
    row.amount = round2(row.amount + (Number(amount) || 0)); row.n++;
    if (!row.remarks && e.remarks) row.remarks = e.remarks;
    const d = row.docs.get(doc) || row.docs.set(doc, { href, n: 0 }).get(doc); d.n++;
  };
  for (const a of fundAirs()) if (["approved", "issued"].includes(a.status) && a.posting?.posted)
    for (const l of a.lines || []) if (l.category === "cons") add(a.posting, l.accountCode, l.amount, `AIR ${a.airNo}`, `#/airs/${a.id}`);
  for (const d of fundDocs()) if (d.status !== "cancelled" && d.docType !== "ris" && d.posting?.posted)
    for (const l of d.lines || []) add(d.posting, l.accountCode, l.amount, `${d.docType.toUpperCase()} ${d.number}`, `#/issuances/${d.id}`);
  for (const row of rows.values()) {
    const docs = [...row.docs.entries()].map(([label, d]) => ({ label: `${label}${d.n > 1 ? ` (${d.n} items)` : ""}`, href: d.href }));
    out.push({ ...row, docs, src: docs.map(d => d.label).join("; ") });
  }
  return out;
}
function postedLedger(main, out) {
  st.by ||= "account"; st.acct ??= ""; st.jev ??= "";
  const all = postedEntries().filter(e => inRange(e.date));
  const codes = [...new Set(all.map(e => e.code))].sort();
  const q = st.jev.trim().toLowerCase();
  const rows = all.filter(e => (!st.acct || e.code === st.acct) && (!q || e.jev.toLowerCase().includes(q)));
  const key = e => st.by === "jev" ? e.jev : e.code;
  rows.sort((x, y) => key(x).localeCompare(key(y)) || x.date.localeCompare(y.date) || x.jev.localeCompare(y.jev) || x.code.localeCompare(y.code));
  // running total within each account (or JEV), with a subtotal at its end
  const lines = []; let run = 0, grand = 0;
  rows.forEach((e, i) => {
    if (i === 0 || key(rows[i - 1]) !== key(e)) run = 0;
    run = round2(run + e.amount); grand = round2(grand + e.amount);
    lines.push({ ...e, run });
    if (i === rows.length - 1 || key(rows[i + 1]) !== key(e)) lines.push({ sub: true, label: st.by === "jev" ? `Total JEV ${e.jev || "—"}` : `Total ${e.code} ${accountName(e.code)}`, run });
  });
  out.innerHTML = `<div class="table-tools" data-nodirty style="margin-top:0">
      <div><label for="pby">Group by</label><select id="pby"><option value="account" ${st.by === "account" ? "selected" : ""}>Account</option><option value="jev" ${st.by === "jev" ? "selected" : ""}>JEV No.</option></select></div>
      <div><label for="pac">Account</label><select id="pac"><option value="">All accounts</option>${codes.map(c => `<option value="${esc(c)}" ${c === st.acct ? "selected" : ""}>${esc(c)} ${esc(accountName(c))}</option>`).join("")}</select></div>
      <div><label for="pjv">JEV No.</label><input id="pjv" type="search" aria-label="JEV No." value="${esc(st.jev)}"></div></div>
    <p class="small muted">What Accounting posted in the period (by posting date), one row per JEV and account — the lines of the same JEV and account summed: supplies when the AIR receipt is posted, PAR / ICS when posted — the Posted column of Summary by Account. The running total starts again for each ${st.by === "jev" ? "JEV" : "account"}.</p>
    <div class="table-wrap"><table><thead><tr><th>Date posted</th><th>Reference (JEV No.)</th><th>Particulars</th><th>Account code</th><th>Account title</th><th class="right">Posted amount</th><th class="right">Running total</th></tr></thead>
    <tbody>${lines.map(l => l.sub ? `<tr class="subtotal"><td colspan="5" class="right"><b>${esc(l.label)}</b></td><td></td><td class="right"><b>${num(l.run)}</b></td></tr>`
      : `<tr><td>${fmtDate(l.date)}</td><td><b>${esc(l.jev || "—")}</b></td><td>${esc(l.remarks || "")}<div class="xs muted">${l.docs.map(d => `<a href="${d.href}">${esc(d.label)}</a>`).join("; ")}</div></td><td>${esc(l.code)}</td><td>${esc(accountName(l.code))}</td><td class="right">${num(l.amount)}</td><td class="right">${num(l.run)}</td></tr>`).join("")
      || `<tr><td colspan="7" class="empty">Nothing posted in this period.</td></tr>`}</tbody>
    <tfoot><tr><td colspan="5" class="right">Total</td><td class="right">${money(grand)}</td><td></td></tr></tfoot></table></div>`;
  $("#pby", out).onchange = e => { st.by = e.target.value; draw(main); };
  $("#pac", out).onchange = e => { st.acct = e.target.value; draw(main); };
  $("#pjv", out).onchange = e => { st.jev = e.target.value; draw(main); };
  const headers = ["Date posted", "Reference (JEV No.)", "Particulars", "Account code", "Account title", "Posted amount", "Running total"];
  const data = lines.map(l => l.sub ? ["", "", l.label, "", "", "", l.run] : [l.date, l.jev, l.remarks || l.src, l.code, accountName(l.code), l.amount, l.run]);
  $("#csv", main).onclick = () => downloadCSV(`Posted-by-JEV-${S.fund}-${st.from}-${st.to}`, headers, data);
  $("#pr", main).onclick = () => printForm(tableReportHtml("POSTED BY JEV", `${fundName(S.fund)} · ${fmtDate(st.from)} to ${fmtDate(st.to)}${st.acct ? ` · ${st.acct} ${accountName(st.acct)}` : ""}`, headers,
    data.map(r => [r[0] ? fmtDate(r[0]) : "", r[1], r[2], r[3], r[4], r[5] === "" ? "" : num(r[5]), num(r[6])]), ["", "", "TOTAL", "", "", num(grand), ""]), "landscape");
}

function disposed(out) {
  const rows = fundAssets().filter(a => a.status === "disposed");
  const carryingAt = a => { const m = S.d.movements.find(x => x.id === a.disposal?.movementId); const l = m?.lines.find(x => x.assetId === a.id); return l ? l.carrying : null; };
  out.innerHTML = `<p class="small muted">Items disposed of, donated or otherwise derecognized, with their disposal reference. Accounting can reactivate an item disposed of by mistake from its page.</p><div id="dt"></div>
    <div class="btn-row end"><button class="btn sm" id="dcsv">CSV</button><button class="btn sm primary" id="dpr">Print list</button></div>`;
  const t = renderTable($("#dt", out), {
    id: "disposed", rows, pageSize: 50, defaultSort: 0, defaultDir: -1,
    searchText: a => `${a.propertyNo} ${a.description} ${a.disposal?.reason} ${a.disposal?.ref} ${a.holder?.name}`,
    filters: [{ key: "c", label: "Category", options: [["ppe", "PPE"], ["sx", "Semi-expendable"]], test: (a, v) => a.itemType === v }],
    columns: [
      { label: "Disposed", render: a => fmtDate(a.disposal?.date), sort: a => a.disposal?.date || "" },
      { label: "Property / Item No.", render: a => esc(a.propertyNo || "—"), sort: a => a.propertyNo || "" },
      { label: "Description", render: a => `${esc(a.description)}<div class="xs muted">${esc(a.accountCode)}</div>`, sort: a => a.description },
      { label: "Mode / reference", render: a => `${esc(a.disposal?.reason || "—")}<div class="xs muted">${esc(a.disposal?.ref || "")}</div>` },
      { label: "Last officer", render: a => esc(a.holder?.name || "—") },
      { label: "Cost", render: a => num(a.cost), sort: a => a.cost, cls: "right", headCls: "right" },
      { label: "Carrying at disposal", render: a => carryingAt(a) == null ? "—" : num(carryingAt(a)), cls: "right", headCls: "right" }
    ],
    empty: "Nothing disposed of in this fund.",
    footer: l => `<tr><td colspan="5" class="right">Total (${l.length})</td><td class="right">${money(l.reduce((t, a) => t + a.cost, 0))}</td><td></td></tr>`,
    onRow: a => { location.hash = `#/assets/${a.id}`; }
  });
  const headers = ["Date Disposed", "Property/Item No.", "Description", "Account", "Category", "Mode", "Reference", "Last Accountable Officer", "Cost", "Carrying Amount at Disposal"];
  const data = () => t.rows().map(a => [a.disposal?.date || "", a.propertyNo, a.description, a.accountCode, a.itemType === "ppe" ? "PPE" : "Semi-expendable", a.disposal?.reason || "", a.disposal?.ref || "", a.holder?.name || "", a.cost, carryingAt(a) ?? ""]);
  $("#dcsv", out).onclick = () => downloadCSV(`Disposed-${S.fund}-${manilaToday()}`, headers, data());
  $("#dpr", out).onclick = () => printForm(tableReportHtml("DISPOSED / RETIRED PROPERTY", `${fundName(S.fund)} · as of ${fmtDate(manilaToday())}`,
    ["Disposed", "Property No.", "Description", "Mode", "Reference", "Last Officer", "Cost", "Carrying"], data().map(r => [fmtDate(r[0]), r[1], r[2], r[5], r[6], r[7], num(r[8]), r[9] === "" ? "" : num(r[9])])), "landscape");
}

/* ---------------- RSMI ---------------- */
// The GSO ticks the RIS not yet posted (by RIS date, a month or any date coverage) and saves them as an RSMI;
// Accounting posts the RSMI, which posts every RIS on it under one JEV.
const RSMI_BADGE = { submitted: ["For Accounting posting", "b-warn"], posted: ["Posted", "b-ok"], cancelled: ["Cancelled", "b-bad"] };
const entryHtml = (je, note) => `<h4 style="margin:1rem 0 .4rem">Recapitulation — proposed accounting entry</h4>
  <div class="table-wrap"><table><thead><tr><th>Account</th><th>Account title</th><th class="right">Debit</th><th class="right">Credit</th></tr></thead><tbody>
    ${je.debits.map(d => `<tr><td><b>${esc(d.code || "—")}</b></td><td>${esc(d.name)}</td><td class="right">${num(d.amount)}</td><td></td></tr>`).join("")}
    ${je.credits.map(c => `<tr><td><b>${esc(c.code)}</b></td><td style="padding-left:2rem">${esc(c.name)}</td><td></td><td class="right">${num(c.amount)}</td></tr>`).join("")}
  </tbody><tfoot><tr><td colspan="2" class="right">Total</td><td class="right">${money(je.total)}</td><td class="right">${money(je.total)}</td></tr></tfoot></table></div>
  <p class="xs muted" style="margin-top:.4rem">${note}</p>`;
// exp: { expense, edit } — the expense account debited for each line, editable when edit is set
const expSelect = (l, expense) => { const cur = rsmiExpense(l, expense), codes = supplyExpenseCodes(); if (cur && !codes.includes(cur)) codes.push(cur);
  return `<select data-nodirty data-exp="${esc(`${l.risId}:${l.lineNo}`)}" aria-label="Expense account for ${esc(l.description)}" style="min-width:12rem">${cur ? "" : `<option value="">Choose…</option>`}${codes.map(c => `<option value="${c}" ${c === cur ? "selected" : ""}>${c} ${esc(expenseName(c))}</option>`).join("")}</select>`; };
const linesHtml = (r, tick, exp = null) => `<div class="table-wrap"><table><thead><tr>${tick ? "<th></th>" : ""}<th>RIS No.</th><th>RIS date</th><th>Office</th><th>Stock No.</th><th>Item</th><th class="right">Qty</th><th class="right">Unit cost</th><th class="right">Amount</th>${exp?.edit ? "<th>Debit (expense)</th>" : ""}</tr></thead>
  <tbody>${r.lines.map((l, i) => `<tr>${tick ? `<td>${i === 0 || r.lines[i - 1].risId !== l.risId ? `<input type="checkbox" data-nodirty data-ris="${esc(l.risId)}" ${tick.has(l.risId) ? "checked" : ""}>` : ""}</td>` : ""}<td>${esc(l.risNo)}</td><td>${fmtDate(l.date)}${tick && l.rsmiDate && l.rsmiDate !== l.date ? `<div class="xs muted">AIR posted ${fmtDate(l.rsmiDate)}</div>` : ""}</td><td>${esc(l.office)}</td><td>${esc(l.stockNo)}</td><td>${esc(l.description)}</td><td class="right">${qty(l.qty)} ${esc(l.unit)}</td><td class="right">${num(l.unitCost)}</td><td class="right">${num(l.amount)}</td>${exp?.edit ? `<td>${expSelect(l, exp.expense)}</td>` : ""}</tr>`).join("")
    || `<tr><td colspan="${tick ? 9 : 8}" class="empty">No RIS waiting to be posted in this period.</td></tr>`}</tbody>
  <tfoot><tr><td colspan="${tick ? 8 : 7}" class="right">Total</td><td class="right">${money(r.total)}</td>${exp?.edit ? "<td></td>" : ""}</tr></tfoot></table></div>`;
const csvOf = (name, r) => downloadCSV(name, ["RIS No.", "RIS Date", "Office", "Stock No.", "Item", "Unit", "Qty", "Unit Cost", "Amount", "Account"],
  r.lines.map(l => [l.risNo, l.date, l.office, l.stockNo, l.description, l.unit, l.qty, l.unitCost, l.amount, l.accountCode]));
const withIds = (docs, r) => { r.lines.forEach(l => { l.risId ||= docs.find(d => d.number === l.risNo && d.docType === "ris")?.id || ""; }); return r; };
/** Wires the expense dropdowns: a change is kept in expense (and saved by onSave when given). */
function wireExpense(main, pane, expense, onSave) {
  $$("[data-exp]", pane).forEach(s => s.onchange = async () => { if (s.value) expense[s.dataset.exp] = s.value; else delete expense[s.dataset.exp]; if (onSave) await onSave(expense).catch(() => {}); draw(main); });
  $("#editexp", pane) && ($("#editexp", pane).onclick = () => { st.editExp = !st.editExp; draw(main); });
}

function rsmiTab(main, out) {
  const list = S.d.rsmis.filter(x => x.fund === S.fund).sort((a, b) => String(b.number).localeCompare(String(a.number), undefined, { numeric: true }));
  const cur = st.rsmiId && list.find(x => x.id === st.rsmiId);
  out.innerHTML = `<p class="small muted">The GSO ticks the RIS not yet posted by Accounting and saves them as an <b>RSMI</b>; Accounting then posts the RSMI, which posts every RIS on it under one JEV. An RIS is posted only through its RSMI.</p>
    <div class="split rep-split">
      <div><div class="table-wrap"><table><thead><tr><th>RSMI</th><th class="right">Amount</th></tr></thead><tbody>
        <tr class="click ${cur ? "" : "sel"}" data-r=""><td><b>New RSMI</b><div class="xs muted">RIS not yet on an RSMI</div></td><td></td></tr>
        ${list.map(x => `<tr class="click ${cur?.id === x.id ? "sel" : ""}" data-r="${esc(x.id)}"><td><b>RSMI ${esc(x.number)}</b><div class="xs muted">${x.risIds.length} RIS · <span class="badge ${RSMI_BADGE[x.status]?.[1] || ""}">${esc(RSMI_BADGE[x.status]?.[0] || x.status)}</span></div></td><td class="right">${num(x.total)}</td></tr>`).join("")}
      </tbody></table></div></div>
      <div id="rpane"></div></div>`;
  $$("[data-r]", out).forEach(tr => tr.onclick = () => { st.rsmiId = tr.dataset.r; draw(main); });
  return cur ? savedRsmi(main, $("#rpane", out), cur) : newRsmi(main, $("#rpane", out));
}

function newRsmi(main, pane) {
  const range = st.rmode === "range", gso = can("issue");
  const airs = new Map(S.d.airs.map(a => [a.id, a])); // an RIS counts from its AIR's posting date when that is later
  const months = rsmiMonths(S.d.docs.filter(d => !d.rsmiId), S.fund, { unposted: true, airs });
  const month = st.month || months[0]?.period || manilaToday().slice(0, 7);
  if (!st.rfrom) { st.rfrom = `${month}-01`; st.rto = periodEnd(month); }
  const from = range ? st.rfrom : `${month}-01`, to = range ? st.rto : periodEnd(month);
  const pool = S.d.docs.filter(d => !d.rsmiId);
  const all = withIds(pool, rsmi(pool, S.fund, from, to, { unposted: true, airs }));
  const ids = [...new Set(all.lines.map(l => l.risId))];
  if (!st.tick || st.tickKey !== `${from}|${to}`) { st.tick = new Set(ids); st.tickKey = `${from}|${to}`; }
  const tick = new Set(ids.filter(id => st.tick.has(id)));
  const picked = { ...all, lines: all.lines.filter(l => tick.has(l.risId)) };
  picked.total = round2(picked.lines.reduce((t, l) => t + l.amount, 0));
  st.exp ||= {};
  const je = rsmiEntry(picked.lines, st.exp), manual = numberingFor(S.settings, "rsmi").mode === "manual";
  pane.innerHTML = `<div class="tabs" data-nodirty><button type="button" data-rmode="month" class="${range ? "" : "active"}">By month</button><button type="button" data-rmode="range" class="${range ? "active" : ""}">By date coverage</button></div>
    <div class="table-tools" data-nodirty>${range ? `<div><label>From</label><input type="date" id="rf" value="${esc(from)}"></div><div><label>To</label><input type="date" id="rt" value="${esc(to)}"></div>`
      : `<div><label>Month</label><input type="month" id="rm" value="${esc(month)}"></div><div class="small muted" style="align-self:center">${months.map(m => `${esc(monthName(m.period))}: ${m.ris} RIS`).join(" · ") || "No RIS waiting."}</div>`}</div>
    <h3 style="margin:0 0 .2rem">New RSMI — ${range ? `${fmtDate(from)} to ${fmtDate(to)}` : esc(monthName(month))}</h3>
    <p class="xs muted" style="margin:0 0 .6rem">${gso ? "Tick the RIS to include, then save the RSMI for Accounting to post." : "RIS not yet on an RSMI. The GSO prepares the RSMI."} An RIS falls in the month of its RIS date, or of its AIR's posting date when the AIR was posted later: supplies are not expensed before they are recorded as an asset.</p>
    ${linesHtml(all, gso ? tick : null, { expense: st.exp, edit: gso && st.editExp })}
    ${all.waiting.length ? `<div class="notice warn" style="margin-top:.8rem"><b>${all.waiting.length} RIS waiting for their AIR to be posted</b> — they go on the RSMI of the month Accounting posts the AIR receipt:
      <div class="small" style="margin-top:.3rem">${all.waiting.map(d => `RIS ${esc(d.number)} (${fmtDate(d.date)}) · <a href="#/airs/${esc(d.airId)}">AIR ${esc(d.airNo || "")}</a>`).join("<br>")}</div></div>` : ""}
    ${picked.lines.length ? entryHtml(je, "Proposed entry for the ticked RIS.") + (gso ? `<button type="button" class="btn sm" id="editexp" data-nodirty>${st.editExp ? "Done editing debits" : "Edit debits (expense accounts)"}</button>` : "") : ""}
    ${gso && ids.length ? `<div class="btn-row end" style="margin-top:1rem" data-nodirty>${manual ? `<input id="rsno" placeholder="RSMI No." style="width:auto">` : ""}<button class="btn primary" id="mkrsmi" ${tick.size ? "" : "disabled"}>Save RSMI with ${tick.size} RIS</button></div>` : ""}`;
  $$("[data-rmode]", pane).forEach(b => b.onclick = () => { st.rmode = b.dataset.rmode; draw(main); });
  onDateSet($("#rf", pane), v => { st.rfrom = v; if (st.rto < st.rfrom) st.rto = st.rfrom; draw(main); });
  onDateSet($("#rt", pane), v => { st.rto = v; draw(main); });
  $("#rm", pane) && ($("#rm", pane).onchange = e => { if (e.target.value) { st.month = e.target.value; draw(main); } });
  wireExpense(main, pane, st.exp, null);
  $$("[data-ris]", pane).forEach(c => c.onchange = () => { c.checked ? st.tick.add(c.dataset.ris) : st.tick.delete(c.dataset.ris); draw(main); });
  $("#mkrsmi", pane) && ($("#mkrsmi", pane).onclick = e => busy(e.target, async () => {
    const expense = Object.fromEntries(Object.entries(st.exp).filter(([k]) => tick.has(k.split(":")[0])));
    const r = await createRsmi(S.fund, [...tick], { from, to, month: range ? "" : month, number: $("#rsno", pane)?.value || "" }, expense);
    st.rsmiId = r.id; st.tick = null; st.exp = {}; st.editExp = false; toast(`RSMI ${r.number} saved — waiting for Accounting to post it.`, "ok"); draw(main);
  }).catch(() => {}));
  $("#pr", main).onclick = () => printForm(rsmiHtml(picked, S.fund, from, to, range ? { entry: je } : { month, entry: je }), "portrait");
  $("#csv", main).onclick = () => csvOf(`RSMI-draft-${S.fund}-${range ? `${from}_to_${to}` : month}`, picked);
}

/** Change the RIS on a saved RSMI not yet posted: its own RIS and those of its period not on an RSMI; the number stays. */
function redoRsmi(main, pane, x) {
  const airs = new Map(S.d.airs.map(a => [a.id, a]));
  const from = x.month ? `${x.month}-01` : x.from, to = x.month ? periodEnd(x.month) : x.to;
  const own = new Set(x.risIds);
  const pool = S.d.docs.filter(d => d.rsmiId === x.id || (!d.rsmiId && !own.has(d.id)));
  const inRange = rsmi(pool.filter(d => !own.has(d.id)), S.fund, from, to, { unposted: true, airs });
  const mine = rsmi(pool.filter(d => own.has(d.id)), S.fund, "", "");
  const all = withIds(pool, { ...inRange, lines: [...mine.lines, ...inRange.lines] });
  const ids = [...new Set(all.lines.map(l => l.risId))], tick = new Set(ids.filter(id => st.rtick.has(id)));
  const picked = { ...all, lines: all.lines.filter(l => tick.has(l.risId)) };
  picked.total = round2(picked.lines.reduce((t, l) => t + l.amount, 0));
  all.total = picked.total;
  const je = rsmiEntry(picked.lines, st.rexp);
  pane.innerHTML = `<div class="card-head" style="margin-bottom:.4rem"><h3 style="margin:0">Change RIS — RSMI No. ${esc(x.number)}</h3></div>
    <p class="xs muted" style="margin:0 0 .6rem">${x.month ? esc(monthName(x.month)) : `${fmtDate(x.from)} to ${fmtDate(x.to)}`}. Its RIS are ticked; the RIS of the same period not yet on an RSMI are listed below them. Tick the ones to include, untick the ones to take off, then save. The RSMI keeps its number.</p>
    ${linesHtml(all, tick, { expense: st.rexp, edit: st.editExp })}
    ${inRange.waiting.length ? `<div class="notice warn" style="margin-top:.8rem"><b>${inRange.waiting.length} RIS waiting for their AIR to be posted</b> — not yet allowed on an RSMI.</div>` : ""}
    ${picked.lines.length ? entryHtml(je, "Proposed entry for the ticked RIS.") + `<button type="button" class="btn sm" id="editexp" data-nodirty>${st.editExp ? "Done editing debits" : "Edit debits (expense accounts)"}</button>` : ""}
    <div class="btn-row end" style="margin-top:1rem" data-nodirty><button class="btn" id="rredox">Back</button><button class="btn primary" id="rredosave" ${tick.size ? "" : "disabled"}>Save RSMI ${esc(x.number)} with ${tick.size} RIS</button></div>`;
  wireExpense(main, pane, st.rexp, null);
  $$("[data-ris]", pane).forEach(c => c.onchange = () => { c.checked ? st.rtick.add(c.dataset.ris) : st.rtick.delete(c.dataset.ris); draw(main); });
  $("#rredox", pane).onclick = () => { st.redo = ""; draw(main); };
  $("#rredosave", pane).onclick = e => busy(e.target, async () => { await updateRsmiRis(x.id, [...tick], st.rexp); st.redo = ""; draw(main); }, `RSMI ${x.number} saved.`).catch(() => {});
  $("#pr", main).onclick = () => printForm(rsmiHtml(picked, S.fund, x.from, x.to, { month: x.month, serial: x.number, entry: je }), "portrait");
  $("#csv", main).onclick = () => csvOf(`RSMI-${x.number}`, picked);
}

function savedRsmi(main, pane, x) {
  if (st.redo === x.id && x.status === "submitted" && can("issue")) return redoRsmi(main, pane, x);
  const docs = x.risIds.map(id => S.d.docs.find(d => d.id === id)).filter(Boolean);
  const r = withIds(docs, rsmi(docs, S.fund, "", "")), expense = { ...(x.expense || {}) }, je = rsmiEntry(r.lines, expense);
  const canExp = x.status === "submitted" && (can("issue") || can("post"));
  const [label, cls] = RSMI_BADGE[x.status] || [x.status, ""];
  pane.innerHTML = `<div class="card-head" style="margin-bottom:.4rem"><h3 style="margin:0">RSMI No. ${esc(x.number)}</h3><span class="badge ${cls}">${esc(label)}</span></div>
    <p class="xs muted" style="margin:0 0 .6rem">${x.month ? esc(monthName(x.month)) : `${fmtDate(x.from)} to ${fmtDate(x.to)}`} · prepared by ${esc(x.createdBy?.name || "")}${x.posting?.posted ? ` · posted ${fmtDate(x.posting.date)}, ${esc(x.posting.ref)}${x.posting.remarks ? ` · ${esc(x.posting.remarks)}` : ""}` : ""}</p>
    ${linesHtml(r, null, { expense, edit: canExp && st.editExp })}${r.lines.length ? entryHtml(je, `To record the supplies and materials issued per RSMI No. ${esc(x.number)}.`) + (canExp ? `<button type="button" class="btn sm" id="editexp" data-nodirty>${st.editExp ? "Done editing debits" : "Edit debits (expense accounts)"}</button>` : "") : ""}
    ${can("post") && x.status === "submitted" ? `<form class="grid g3" id="rpf" style="margin-top:1rem" data-nodirty><div><label class="req">Posting date</label><input type="date" name="date" value="${manilaToday()}"></div>
      <div><label class="req">JEV / reference no.</label><input name="ref"></div><div style="align-self:end"><button class="btn primary" type="submit">Post RSMI and its ${x.risIds.length} RIS</button></div></form>` : ""}
    <div id="rdms-status"></div>
    <div class="btn-row end" style="margin-top:1rem">${x.status !== "cancelled" ? `<button class="btn" id="rdms">Send to DMS</button>` : ""}${can("post") && x.status === "posted" ? `<button class="btn" id="rup">Unpost</button>` : ""}${can("issue") && x.status === "submitted" ? `<button class="btn" id="rredo">Change RIS</button><button class="btn danger" id="rcx">Cancel RSMI</button>` : ""}</div>`;
  $("#rredo", pane) && ($("#rredo", pane).onclick = () => { st.redo = x.id; st.rtick = new Set(x.risIds); st.rexp = { ...(x.expense || {}) }; draw(main); });
  wireExpense(main, pane, expense, canExp ? e => saveRsmiExpense(x.id, e) : null);
  const f = $("#rpf", pane);
  if (f) f.onsubmit = e => { e.preventDefault(); const v = Object.fromEntries(new FormData(f).entries()); busy(e.submitter, () => postRsmi(x.id, v), `RSMI ${x.number} posted with its RIS.`).catch(() => {}); };
  $("#rup", pane) && ($("#rup", pane).onclick = async e => { if (await confirmBox({ title: `Unpost RSMI ${x.number}?`, body: "Its RIS are unposted too.", confirmText: "Unpost", danger: true })) busy(e.target, () => postRsmi(x.id, null), "RSMI unposted.").catch(() => {}); });
  $("#rcx", pane) && ($("#rcx", pane).onclick = async e => {
    const v = await confirmBox({ title: `Cancel RSMI ${x.number}?`, body: "Its RIS go back to the list, to be put on another RSMI.", fields: [{ name: "reason", label: "Reason", type: "textarea", required: true }], confirmText: "Cancel RSMI", danger: true });
    if (v) busy(e.target, async () => { await cancelRsmi(x.id, v.reason); st.rsmiId = ""; draw(main); }, "RSMI cancelled.").catch(() => {});
  });
  $("#pr", main).onclick = () => printForm(rsmiHtml(r, S.fund, x.from, x.to, { month: x.month, serial: x.number, entry: je }), "portrait");
  // Send to DMS (js/dms.js): the printed RSMI goes to DMS for the sender's office
  mountDms($("#rdms", pane), $("#rdms-status", pane), {
    sourceId: `rsmi:${x.id}`, sourceNo: `RSMI ${x.number}`, typeCode: "RSMI", typeName: "Report of Supplies and Materials Issued",
    title: `${fundName(S.fund)} · ${x.month ? monthName(x.month) : `${fmtDate(x.from)} to ${fmtDate(x.to)}`}`, refNo: x.number, amount: r.total,
    sourceUrl: "https://pms.mgocandoni.com/#/reports",
  }, () => [rsmiHtml(r, S.fund, x.from, x.to, { month: x.month, serial: x.number, entry: je }), "portrait"]);
  $("#csv", main).onclick = () => csvOf(`RSMI-${S.fund}-${x.number}`, r);
}


/* ---------------- PAR / ICS / CAR monitoring ---------------- */
/** Every PAR, ICS or CAR dated in the period: sortable by any column, searchable by its number, with CSV and print. */
function docMonitor(main, out, tab) {
  const kind = { parmon: "par", icsmon: "ics", carmon: "car" }[tab], label = kind.toUpperCase();
  const status = d => d.status === "cancelled" ? "Cancelled" : d.posting?.posted ? "Posted" : "For posting";
  const rows = kind === "car"
    ? (S.d.ccars || []).filter(c => c.fund === S.fund && inRange(c.date)).map(c => ({ id: c.id, href: `#/car/${c.id}`, date: c.date, number: c.number, who: c.receipt?.name || c.endUserName || "",
        office: c.office, items: (c.lines || []).length, amount: c.total, status: c.status === "cancelled" || c.posting?.posted ? status(c) : "Accepted", ref: c.posting?.ref || "", detail: c.supplier }))
    : fundDocs().filter(d => d.docType === kind && inRange(d.date)).map(d => ({ id: d.id, href: `#/issuances/${d.id}`, date: d.date, number: d.number, who: d.recipient?.name || "",
        office: d.recipient?.office || d.office || "", items: (d.lines || []).length, amount: d.total, status: status(d), ref: d.posting?.ref || "", detail: d.airNo ? `AIR ${d.airNo}` : "" }));
  out.innerHTML = `<p class="small muted">Every ${label} dated in the period. Click a column heading to sort it (again to reverse); search by ${label} No., name or office.</p><div id="mt"></div>`;
  const t = renderTable($("#mt", out), {
    id: `${kind}-monitor`, rows, pageSize: 100, defaultSort: 0, defaultDir: 1,
    searchText: r => `${r.number} ${r.who} ${r.office} ${r.detail}`, searchPlaceholder: `${label} No., name, office`,
    filters: [{ key: "s", label: "Status", options: [["For posting", "For posting"], ["Posted", "Posted"], ["Cancelled", "Cancelled"]], test: (r, v) => r.status === v }],
    columns: [
      { label: kind === "car" ? "CAR date" : "Date issued", render: r => fmtDate(r.date), sort: r => `${r.date} ${r.number}` },
      { label: `${label} No.`, render: r => `<a href="${r.href}"><b>${esc(r.number)}</b></a>`, sort: r => r.number },
      { label: kind === "car" ? "Received by" : "Received by", render: r => esc(r.who), sort: r => r.who },
      { label: "Office", render: r => esc(r.office), sort: r => r.office },
      { label: kind === "car" ? "Supplier" : "AIR", render: r => esc(r.detail), sort: r => r.detail },
      { label: "Items", render: r => r.items, sort: r => r.items, cls: "right", headCls: "right" },
      { label: "Amount", render: r => num(r.amount), sort: r => r.amount || 0, cls: "right", headCls: "right" },
      { label: "Status", render: r => `<span class="badge ${r.status === "Posted" ? "b-ok" : r.status === "Cancelled" ? "b-bad" : "b-warn"}">${esc(r.status)}</span>${r.ref ? `<div class="xs muted">${esc(r.ref)}</div>` : ""}`, sort: r => r.status }
    ],
    empty: `No ${label} in this period.`,
    footer: list => `<tr><td colspan="6" class="right">Total</td><td class="right">${money(list.reduce((x, r) => x + (r.amount || 0), 0))}</td><td></td></tr>`
  });
  const headers = [kind === "car" ? "CAR Date" : "Date Issued", `${label} No.`, "Received by", "Office", kind === "car" ? "Supplier" : "AIR", "Items", "Amount", "Status", "JEV / Ref"];
  const data = () => t.rows().map(r => [r.date, r.number, r.who, r.office, r.detail, r.items, r.amount, r.status, r.ref]);
  $("#csv", main).onclick = () => downloadCSV(`${label}-Monitoring-${S.fund}-${st.from}-${st.to}`, headers, data());
  $("#pr", main).onclick = () => printForm(tableReportHtml(`${label} MONITORING REPORT`, `${fundName(S.fund)} · ${fmtDate(st.from)} to ${fmtDate(st.to)}`, headers,
    data().map(r => [fmtDate(r[0]), r[1], r[2], r[3], r[4], r[5], num(r[6]), r[7], r[8]])), "landscape");
}
