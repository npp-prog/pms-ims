// Acceptance and Inspection Report: encoded by the End-User, inspected and approved (or returned) by the GSO.
import { S, can, role, settings, fundAirs, airById, docsOfAir } from "../state.js";
import {
  officeSelect, $, esc, uid, toast, busy, money, num, qty, fmtDate, fmtDateTime, manilaToday, opts, accountOpts, datalist,
  renderTable, confirmBox, openModal, airBadge, catBadge, docStatusBadge, postBadge, downloadCSV, actionBar
} from "../ui.js";
import { FUNDS, fundName, CATEGORIES, ACCOUNTS_BY_CATEGORY, accountName } from "../core/catalog.js";
import { numberingFor, buildItemCatalog, findItem, AIR_STATUS, suggestCategory, lineAmount, linesTotal, remainingQty, postingSummary, stockCards, validateAir, suggestStockNo } from "../core/logic.js";
import { saveAir, deleteAir, approveAir, returnAir, airMissingFiles, cancelAir, cancelAirAll, airCancelBlockers, moveAirLinesToCar, changeAirFund, correctAir, gsoCanEditAir, gsoEditAir, changeAirAccounts } from "../data.js";
import { printForm, airHtml } from "../print.js";
import { mountDms } from "../dms.js";
import { attachmentsCard } from "./attachments.js";
import { canRenumber, renumberDialog } from "./common.js";

const clean = () => window.dispatchEvent(new Event("app:clean"));
/** A line's Stock No. (supplies) or Property / Inventory Item No.: given at inspection, or on the PAR / ICS issued from it. */
export const itemNos = (a, l) => l.stockNo || l.propertyNo
  || [...new Set(S.d.docs.filter(d => d.airId === a.id && d.status !== "cancelled").flatMap(d => (d.lines || []).filter(x => x.airLineId === l.id).map(x => x.propertyNo)).filter(Boolean))].join(", ");

/* ---------------- lists ---------------- */
export function list(main) {
  const enduser = role() === "enduser";
  const mine = a => a.endUserUid === S.user.uid, office = S.account?.office || "";
  // the GSO and Accounting see the AIRs only: the inventoriable items approved at inspection (Delivery Reports waiting are on
  // For Inspection; non-inventoriable deliveries are on the CAR list)
  const rows = enduser ? S.d.airs : fundAirs().filter(a => a.airNo && ["approved", "issued", "cancelled"].includes(a.status));
  main.innerHTML = `<div class="page-head"><div><h1>${enduser ? "Office Delivery Reports" : "Acceptance and Inspection Reports (AIR)"}</h1></div>
      <div class="btn-row"><button class="btn" id="csv">Download CSV</button></div></div>
    ${enduser ? (ret => ret.length ? `<div class="notice bad"><b>Returned to you by the GSO — correct and resubmit:</b> ${ret.map(a => `<a href="#/airs/${esc(a.id)}">${esc(a.supplier || "Delivery Report")} (${fmtDate(a.date)})</a>`).join(", ")}</div>` : "")(rows.filter(a => a.status === "returned" && mine(a))) : ""}
    <div class="card" id="t"></div>`;
  const t = renderTable($("#t", main), {
    id: "airs-" + role(), rows, pageSize: 30, defaultSort: 0, defaultDir: -1,
    searchText: a => `${a.airNo} ${a.supplier} ${a.office} ${a.poNo} ${a.invNo} ${a.endUserName} ${(a.lines || []).map(l => l.description).join(" ")}`,
    searchPlaceholder: enduser ? "AIR / CAR no., supplier, office, PO, item" : "AIR no., supplier, office, PO, item",
    filters: [{ key: "st", label: "Status", options: Object.entries(AIR_STATUS).filter(([k]) => enduser || ["approved", "issued", "cancelled"].includes(k)), test: (a, v) => a.status === v },
      ...(enduser ? [{ key: "f", label: "Fund", options: FUNDS.map(f => [f.code, f.name]), test: (a, v) => a.fund === v },
        { key: "w", label: "Encoded by", options: [["me", "Me"], ["others", "Others in my office"]], test: (a, v) => (v === "me") === mine(a) }] : [])],
    columns: [
      { label: "Date", render: a => fmtDate(a.airDate || a.date), sort: a => a.airDate || a.date || "" },
      { label: enduser ? "AIR / CAR No." : "AIR No.", render: a => `<b>${esc(!enduser ? a.airNo : a.airNo ? `AIR ${a.airNo}` : a.status === "draft" ? "Draft" : a.status === "ccar" ? "" : "—")}</b>${enduser && a.ccarNo ? `<div class="xs">CAR ${esc(a.ccarNo)}</div>` : ""}${enduser ? `<div class="xs muted">${esc(fundName(a.fund))}</div>` : ""}`, sort: a => a.airNo || a.ccarNo || "" },
      { label: "Supplier", render: a => esc(a.supplier), sort: a => a.supplier || "" },
      { label: "Office / End-User", render: a => `${esc(a.office)}<div class="xs muted">${enduser && mine(a) ? "<b>You</b>" : esc(a.endUserName)}</div>`, sort: a => a.office || "" },
      { label: "Items", render: a => (a.lines || []).length, cls: "right" },
      { label: "Amount", render: a => money(a.total), sort: a => a.total || 0, cls: "right", headCls: "right" },
      { label: "Status", render: a => airBadge(a.status), sort: a => a.status }
    ],
    empty: enduser ? "No Delivery Report has been encoded for your office yet." : "No AIRs in this fund yet.",
    onRow: a => { location.hash = `#/airs/${a.id}`; }
  });
  $("#csv", main).onclick = () => downloadCSV(`AIR-${S.fund}`, ["Fund", "AIR No.", "Date", "Supplier", "PO No.", "Invoice No.", "Office", "End-User", "Item", "Unit", "Qty", "Unit Cost", "Amount", "Category", "Account", "Issued Qty", "Status"],
    t.rows().flatMap(a => (a.lines || []).map(l => [a.fund, a.airNo, a.date, a.supplier, a.poNo, a.invNo, a.office, a.endUserName, l.description, l.unit, l.qty, l.unitCost, l.amount, CATEGORIES[l.category]?.short || "", l.accountCode, l.issuedQty || 0, AIR_STATUS[a.status]])));
}
list.deps = ["r:airs", "fund"];

export function inspectQueue(main) {
  // every Delivery Report not yet inspected waits here — submitted, or returned to the End-User for correction; once the
  // GSO approves it, its inventoriable items go to the AIR and the rest to the CAR, and it leaves this list
  // drafts (saved, not yet submitted) are listed too, from every fund (the GSO sets the fund at inspection): view only
  const rows = [...fundAirs().filter(a => ["submitted", "returned"].includes(a.status)), ...S.d.airs.filter(a => a.status === "draft")]
    .sort((a, b) => (a.submittedAt?.seconds || 0) - (b.submittedAt?.seconds || 0));
  main.innerHTML = `<div class="page-head"><div><h1>For Inspection</h1></div></div><div class="card" id="t"></div>`;
  renderTable($("#t", main), {
    id: "inspect", rows, pageSize: 30,
    searchText: a => `${a.supplier} ${a.office} ${a.endUserName} ${(a.lines || []).map(l => l.description).join(" ")}`,
    filters: [{ key: "st", label: "Status", options: [["submitted", "For GSO Inspection"], ["returned", "Returned to End-User"], ["draft", "Draft (not yet submitted)"]], value: "submitted", test: (a, v) => a.status === v }],
    columns: [
      { label: "Submitted", render: a => a.status === "draft" ? `${fmtDate(a.date)}<div class="xs muted">delivery date · draft</div>` : a.submittedAt ? fmtDateTime(a.submittedAt) : `${fmtDate(a.date)}<div class="xs muted">delivery date</div>`, sort: a => a.submittedAt?.seconds || Date.parse(a.date || "") / 1000 || 0 },
      { label: "Supplier", render: a => esc(a.supplier), sort: a => a.supplier || "" },
      { label: "Office / End-User", render: a => `${esc(a.office)}<div class="xs muted">${esc(a.endUserName)}</div>`, sort: a => a.office || "" },
      { label: "Items", render: a => (a.lines || []).length, cls: "right" },
      { label: "Amount", render: a => money(a.total), sort: a => a.total || 0, cls: "right", headCls: "right" },
      { label: "Status", render: a => `${airBadge(a.status)}${a.status === "returned" && a.gsoRemarks ? `<div class="xs muted">${esc(a.gsoRemarks)}</div>` : ""}${a.status === "draft" ? (m => `<div class="xs muted">${m.length ? `No ${esc(m.join(" or "))} yet` : "Photo and invoice attached"}</div>`)(airMissingFiles(a.id)) : ""}`, sort: a => a.status }
    ],
    empty: "No Delivery Reports waiting for inspection.",
    onRow: a => { location.hash = `#/airs/${a.id}`; }
  });
}
inspectQueue.deps = ["r:airs", "r:attachments", "fund"];

/* Your drafts (below the New Delivery Report form): one row each, newest first, with what is still to attach; 5 shown, then Show all. */
function draftsCard() {
  const dr = S.d.airs.filter(x => x.endUserUid === S.user.uid && x.status === "draft")
    .sort((x, y) => String(y.date).localeCompare(String(x.date)) || String(y.supplier).localeCompare(String(x.supplier)));
  if (!dr.length) return "";
  const row = (x, i) => { const miss = airMissingFiles(x.id), n = (x.lines || []).length;
    return `<tr class="click${i >= 5 ? " more-draft" : ""}" ${i >= 5 ? "hidden" : ""} onclick="location.hash='#/airs/${esc(x.id)}'">
      <td class="m-title"><span><b>${esc(x.supplier || "Delivery Report")}</b> <span class="xs muted">· ${esc(x.office || "")}${x.invNo ? ` · Inv. ${esc(x.invNo)}` : ""}</span></span></td>
      <td class="m-meta">${fmtDate(x.date)}</td><td class="m-meta">${n} item${n === 1 ? "" : "s"}</td><td class="right m-meta">${money(linesTotal(x.lines || []))}</td>
      <td class="m-st">${miss.length ? `<span class="badge b-warn">No ${esc(miss.join(" or "))}</span>` : `<span class="badge b-ok">Ready to submit</span>`}</td>
      <td class="right"><a class="btn sm" href="#/airs/${esc(x.id)}" onclick="event.stopPropagation()">Open</a></td></tr>`; };
  return `<div class="card" id="drafts" style="margin-top:1rem"><div class="card-head"><h3>Your drafts (${dr.length})</h3></div>
    <p class="xs muted" style="margin-top:-.3rem">Open one to attach its photo and invoice, then submit it to the GSO.</p>
    <div class="table-wrap"><table class="m-cards"><thead><tr><th>Supplier</th><th>Delivery date</th><th>Items</th><th class="right">Amount</th><th>Still needed</th><th></th></tr></thead>
    <tbody>${dr.map(row).join("")}</tbody></table></div>
    ${dr.length > 5 ? `<button type="button" class="btn sm" style="margin-top:.6rem" onclick="this.closest('#drafts').querySelectorAll('.more-draft').forEach(r => r.hidden = false); this.remove()">Show all ${dr.length}</button>` : ""}</div>`;
}

/* ---------------- End-User form ---------------- */
export function form(main, [id]) {
  const a = id ? airById(id) : null;
  if (id && !a) { main.innerHTML = `<div class="notice warn">Delivery Report not found.</div>`; return; }
  // the End-User edits a draft or a returned report; the GSO edits the whole AIR while it is with the GSO
  const gso = !!a && !(a.endUserUid === S.user.uid && ["draft", "returned"].includes(a.status)) && can("inspectAir") && gsoCanEditAir(a);
  const fixed = gso && a.status !== "submitted"; // inspected: its items are changed, not added or removed
  const issuedDocs = gso ? docsOfAir(a.id).filter(d => d.status !== "cancelled") : [];
  if (a && !gso && (a.endUserUid !== S.user.uid || !["draft", "returned"].includes(a.status))) { location.hash = `#/airs/${id}`; return; }
  const th = settings().thresholds;
  let lines = a ? a.lines.map(l => ({ ...l })) : [{ id: uid(), kind: "equipment", unit: "unit", qty: 1 }];
  const missing = gso ? [] : a ? airMissingFiles(a.id) : ["photo", "invoice"];
  main.innerHTML = `<div class="page-head"><div><h1>${gso ? (a.airNo ? `Edit AIR ${esc(a.airNo)}` : "Edit Delivery Report") : a ? "Edit Delivery Report" : "New Delivery Report"}</h1></div></div>
    ${gso ? `<div class="notice info">You are editing ${a.airNo ? "this AIR" : "this Delivery Report"} as the GSO: every entry can be corrected${fixed ? ". It is inspected, so its items keep their classes (their account can be changed within the class) and cannot be added or removed" : ""}. Its status${a.airNo ? ", AIR No." : ""} and fund stay as they are.${issuedDocs.length ? `<br><b>Issued on ${esc(issuedDocs.map(d => `${d.docType.toUpperCase()} ${d.number}`).join(", "))}:</b> your changes are carried to ${issuedDocs.length === 1 ? "it" : "them"} and to the property records made from ${issuedDocs.length === 1 ? "it" : "them"} when you save. The quantity of an item already issued stays, and a new unit cost may not change its class (PPE / semi-expendable): for those, cancel and re-issue the document.` : ""}</div>` : ""}
    ${a?.status === "returned" && a.gsoRemarks ? `<div class="notice bad"><b>Returned by the GSO:</b> ${esc(a.gsoRemarks)}</div>` : ""}
    <form id="af" class="card" novalidate>
      <div class="grid g4">
        <div><label class="req">Fund</label><select name="fund" ${a?.airNo || gso ? `disabled title="${gso && !a.airNo ? "The GSO sets the fund at inspection" : "The AIR number already belongs to this fund"}"` : ""}>${opts(FUNDS.map(f => [f.code, f.name]), a?.fund || S.fund)}</select></div>
        <div><label class="req">Delivery date</label><input type="date" name="date" value="${esc(a?.date || manilaToday())}"></div>
        <div class="span2"><label class="req">Requisitioning office / department</label>${officeSelect("office", a?.office ?? S.account?.office ?? "", settings().offices)}</div>
        <div class="span2"><label class="req">Supplier</label><input name="supplier" value="${esc(a?.supplier || "")}"></div>
        <div><label>PO No.</label><input name="poNo" value="${esc(a?.poNo || "")}"></div>
        <div><label>PO date</label><input type="date" name="poDate" value="${esc(a?.poDate || "")}"></div>
        <div class="span2"><label>Invoice / DR No.</label><input name="invNo" value="${esc(a?.invNo || "")}"></div>
        <div><label>Invoice date</label><input type="date" name="invDate" value="${esc(a?.invDate || "")}"></div>
        <div></div>
        <div class="spanall"><label>Purpose / remarks</label><input name="purpose" value="${esc(a?.purpose || "")}" placeholder="e.g. For use of the Municipal Health Office"></div>
      </div>
      <h3 style="margin-top:1.4rem">Items delivered</h3>
      <p class="xs muted" style="margin-top:-.3rem">Choose <b>Equipment / furniture</b> for property (unit cost ₱${num(th.capitalization)} and up becomes PPE with a PAR; below that, Semi-Expendable with an ICS) or <b>Supplies</b> for consumable / distributable items (issued with a RIS). The GSO confirms the classification. Equipment with no value may be entered at ₱0.00 (leave its unit cost blank or 0).</p>
      <div class="table-wrap"><table class="lines"><thead><tr><th>Type</th><th>Description</th><th>Item No.</th><th>Specifications</th><th>Unit</th><th class="right">Qty</th><th class="right">Unit cost</th><th class="right">Amount</th><th>Becomes</th><th></th></tr></thead><tbody id="lb"></tbody>
        <tfoot><tr><td colspan="7" class="right">Total</td><td class="tot" id="ltot"></td><td colspan="2"></td></tr></tfoot></table></div>
      ${fixed ? "" : `<button type="button" class="btn sm" id="add" style="margin-top:.6rem">+ Add item</button>`}
      <div class="form-msg err" id="msg"></div>
      ${missing.length ? `<div class="notice warn" style="margin-top:.8rem">No ${missing.join(" or ")} attached yet. Save it as a draft and finish it later (Your drafts, below this form), or save and attach the photo and the invoice on its page now, then submit it to the GSO.</div>` : ""}
      ${gso ? `<div class="modal-actions"><a class="btn" href="#/airs/${esc(a.id)}">Cancel</a><button type="submit" class="btn primary">Save changes</button></div>` : `<div class="modal-actions">
        ${a?.status === "draft" ? `<button type="button" class="btn danger" id="del">Delete draft</button>` : ""}
        <a class="btn" href="#/airs">Cancel</a>
        ${missing.length ? `<button type="button" class="btn" id="draftonly">Save as draft</button><button type="button" class="btn primary" id="draft">Save and attach the photo &amp; invoice</button>`
          : `<button type="button" class="btn" id="draft">Save as draft</button>
        <button type="submit" class="btn primary">${a?.status === "returned" ? "Resubmit to GSO" : "Submit to GSO"}</button>`}
      </div>`}
    </form>
    ${!a ? draftsCard() : ""}`;
  // items already accepted before: typing a known description fills its Item No. (and unit / type when empty)
  let catalog = null, catSrc = null;
  const lists = () => {
    if (catSrc?.[0] === S.d.items && catSrc?.[1] === S.d.airs) return catalog;
    catalog = buildItemCatalog(S.d.items, S.d.airs); catSrc = [S.d.items, S.d.airs];
    $("#itemlist", main)?.remove(); $("#itemnos", main)?.remove();
    main.querySelector("#af").insertAdjacentHTML("beforeend", `<datalist id="itemlist">${[...catalog.values()].map(e => `<option value="${esc(e.description)}">${esc(e.stockNo ? `${e.stockNo} · ${e.unit}` : e.unit)}</option>`).join("")}</datalist>
      <datalist id="itemnos">${[...catalog.values()].filter(e => e.stockNo).map(e => `<option value="${esc(e.stockNo)}">${esc(e.description)}</option>`).join("")}</datalist>`);
    return catalog;
  };
  lists();
  main.querySelector("#af").addEventListener("focusin", e => { if (e.target.matches?.("[data-k=description], [data-k=stockNo]")) lists(); });
  const fillFromCatalog = (l, tr, typed) => {
    const catalog = lists();
    const hit = findItem(catalog, typed === "stockNo" ? { stockNo: l.stockNo } : { description: l.description });
    const set = (k, v) => { l[k] = v; const el = $(`[data-k=${k}]`, tr); if (el) el.value = v; };
    if (typed === "description") {
      if (hit?.stockNo && (!l.stockNo || l.autoNo)) { set("stockNo", hit.stockNo); l.autoNo = true; }
      else if (!hit && l.autoNo) { set("stockNo", ""); l.autoNo = false; }
    } else if (typed === "stockNo") {
      l.autoNo = false;
      if (hit && !String(l.description || "").trim()) set("description", hit.description);
    }
    const h = hit || (typed === "stockNo" ? findItem(catalog, { description: l.description }) : null);
    if (h) {
      if (h.unit && (!l.unitTouched || !String(l.unit || "").trim())) set("unit", h.unit);
      if (h.category && !l.kindTouched) set("kind", h.category === "cons" ? "supplies" : "equipment");
    }
    $("[data-hint]", tr).textContent = l.autoNo && l.stockNo ? "Item No. from earlier deliveries" : "";
  };
  // an inspected item's account, chosen within its class (its current one always listed)
  const acctPick = l => { const rows = ACCOUNTS_BY_CATEGORY[l.category], cur = String(l.accountCode || "");
    const list = cur && !rows.some(r => r[1] === cur) ? [["Current account", cur, accountName(cur) || "as recorded"], ...rows] : rows;
    return `<label class="xs" style="display:block;margin:.35rem 0 .15rem">Account</label><select data-k="accountCode" class="w-lg acct-pick">${accountOpts(list, cur)}</select>`; };
  const lb = $("#lb", main);
  const draw = () => {
    lb.innerHTML = lines.map((l, i) => `<tr data-i="${i}">
      <td><select data-k="kind" class="w-sm" ${fixed ? "disabled" : ""}>${opts([["equipment", "Equipment"], ["supplies", "Supplies"], ["services", "Services / Labor"]], l.kind)}</select></td>
      <td><input data-k="description" class="w-lg" list="itemlist" autocomplete="off" value="${esc(l.description || "")}" placeholder="What was delivered"><div class="xs muted" data-hint>${l.autoNo ? "Item No. from earlier deliveries" : ""}</div>${fixed && ACCOUNTS_BY_CATEGORY[l.category] ? acctPick(l) : ""}</td>
      <td><input data-k="stockNo" class="w-sm" list="itemnos" autocomplete="off" value="${esc(l.stockNo || "")}" placeholder="auto"></td>
      <td><textarea data-k="specs" class="w-md" placeholder="Brand, model, serial…">${esc(l.specs || "")}</textarea></td>
      <td><input data-k="unit" class="w-xs" value="${esc(l.unit || "")}"></td>
      <td><input data-k="qty" type="number" min="0" step="any" class="w-xs" value="${esc(l.qty ?? "")}" ${fixed && Number(l.issuedQty) > 0 ? `disabled title="${esc(l.issuedQty)} already issued: cancel and re-issue to change it"` : ""}></td>
      <td><input data-k="unitCost" type="number" min="0" step="0.01" class="w-sm" value="${Number(l.unitCost) ? esc(l.unitCost) : ""}"></td>
      <td class="tot" data-amt>${num(lineAmount(l))}</td>
      <td data-cat>${fixed && l.category ? catBadge(l.category) : l.kind === "equipment" && !(Number(l.unitCost) > 0) ? `<span class="muted">—</span>` : catBadge(suggestCategory(l.kind, l.unitCost, th))}</td>
      <td>${fixed ? "" : `<button type="button" class="btn sm ghost" data-rm title="Remove">✕</button>`}</td></tr>`).join("");
    $("#ltot", main).textContent = money(linesTotal(lines));
  };
  draw();
  lb.addEventListener("input", e => {
    const tr = e.target.closest("tr"); const k = e.target.dataset.k; if (!tr || !k) return;
    const l = lines[+tr.dataset.i]; l[k] = e.target.value;
    if (k === "kind") l.kindTouched = true;
    if (k === "unit") l.unitTouched = true;
    if (k === "description") { l.unitTouched = false; l.kindTouched = false; } // a different item: its own unit and type
    if (k === "description" || k === "stockNo") fillFromCatalog(l, tr, k);
    $("[data-amt]", tr).textContent = num(lineAmount(l));
    if (!(fixed && l.category)) $("[data-cat]", tr).innerHTML = l.kind === "equipment" && !(Number(l.unitCost) > 0) ? `<span class="muted">—</span>` : catBadge(suggestCategory(l.kind, l.unitCost, th));
    $("#ltot", main).textContent = money(linesTotal(lines));
  });
  lb.addEventListener("click", e => { if (!e.target.closest("[data-rm]")) return; lines.splice(+e.target.closest("tr").dataset.i, 1); if (!lines.length) lines.push({ id: uid(), kind: "equipment", qty: 1 }); draw(); });
  $("#add", main) && ($("#add", main).onclick = () => { lines.push({ id: uid(), kind: lines.at(-1)?.kind || "equipment", unit: lines.at(-1)?.unit || "", qty: 1 }); draw(); });
  const collect = () => ({ ...Object.fromEntries(new FormData($("#af", main)).entries()), ...(a?.airNo || gso ? { fund: a.fund } : {}), lines: lines.filter(l => String(l.description || "").trim() || Number(l.unitCost)) });
  const save = (btn, submit, back) => {
    const data = collect();
    const msg = $("#msg", main);
    msg.textContent = ""; msg.setAttribute("role", "alert");
    // every problem at once, listed under the form (it stays until the form is saved)
    const show = errs => { msg.innerHTML = errs.length === 1 ? esc(errs[0]) : `<b>Please fix these ${errs.length} things:</b><ul>${errs.map(x => `<li>${esc(x)}</li>`).join("")}</ul>`; msg.scrollIntoView({ block: "center", behavior: "smooth" }); };
    const errs = submit || gso ? validateAir({ ...data, lines: data.lines.map(l => ({ ...l, qty: Number(l.qty), unitCost: l.unitCost === "" ? "" : Number(l.unitCost) })) })
      : [!String(data.supplier || "").trim() && "Enter the supplier.", !data.lines.some(l => String(l.description || "").trim()) && "Add at least one item (its description)."].filter(Boolean);
    if (errs.length) return show(errs);
    busy(btn, async () => {
      try {
        let carried = [];
        const newId = gso ? (carried = await gsoEditAir(a.id, data), a.id) : await saveAir(a?.id, data, submit);
        clean(); toast(gso ? `Changes saved${carried.length ? ` — also on ${carried.join(", ")} and their property records` : ""}.` : submit ? "Delivery Report submitted to the GSO for inspection." : "Draft saved.", "ok");
        if (back) {
          // the fresh form lists the drafts: wait (briefly) for the one just saved to arrive
          for (let i = 0; i < 30 && !S.d.airs.some(x => x.id === newId); i++) await new Promise(r => setTimeout(r, 100));
          if (location.hash === "#/airs/new") { form(main, []); main.scrollIntoView?.({ block: "start" }); window.scrollTo(0, 0); } else location.hash = "#/airs/new";
        } else location.hash = `#/airs/${newId}`;
      } catch (e) { show([e.message]); throw e; }
    }).catch(() => {});
  };
  $("#af", main).onsubmit = e => { e.preventDefault(); if (gso) return save(e.submitter || $("[type=submit]", main), false); if (missing.length) return save($("#draft", main), false); save(e.submitter || $("[type=submit]", main), true); };
  $("#draft", main) && ($("#draft", main).onclick = e => save(e.target, false));
  // a draft kept for later (its photo and invoice attached when they are at hand): a fresh form, the drafts listed on top
  $("#draftonly", main) && ($("#draftonly", main).onclick = e => save(e.target, false, true));
  $("#del", main) && ($("#del", main).onclick = async e => {
    if (!(await confirmBox({ title: "Delete this draft Delivery Report?", body: "This cannot be undone.", confirmText: "Delete", danger: true }))) return;
    busy(e.target, async () => { await deleteAir(a.id); clean(); location.hash = "#/airs"; }, "Draft deleted.").catch(() => {});
  });
}
form.deps = ["r:attachments"];

/* ---------------- detail ---------------- */
export function detail(main, [id]) {
  const a = airById(id);
  if (!a) { main.innerHTML = `<div class="notice warn">Delivery Report not found, or you don't have access to it.</div>`; return; }
  const owner = a.endUserUid === S.user.uid;
  const toSubmit = owner && ["draft", "returned"].includes(a.status), missing = toSubmit ? airMissingFiles(a.id) : [];
  const docs = docsOfAir(a.id).sort((x, y) => (x.createdAt?.seconds || 0) - (y.createdAt?.seconds || 0));
  const ps = postingSummary(a, docs);
  const issuedStage = ["approved", "issued"].includes(a.status);
  const steps = [
    ["Encoded", a.status !== "draft" ? "done" : "now", a.endUserName],
    ["GSO inspection", a.status === "returned" ? "bad" : issuedStage ? "done" : a.status === "submitted" ? "now" : "", a.status === "returned" ? "Returned" : a.inspection?.inspectorName || ""],
    ["Issuance", a.status === "issued" ? "done" : a.status === "approved" ? "now" : "", `${docs.filter(d => d.status !== "cancelled").length} document(s)`],
    ["Accounting posting", ps.state === "posted" ? "done" : (a.status === "issued" || ps.posted) && ps.total ? "now" : "", issuedStage && ps.total ? `${ps.posted} of ${ps.total} posted` : ""]
  ];
  main.innerHTML = `<div class="page-head"><div><h1>${a.airNo ? `AIR ${esc(a.airNo)}` : a.status === "ccar" ? "Delivery Report — non-inventoriable" : `Delivery Report${a.status === "draft" ? " (draft)" : ""}`}</h1><p>${esc(fundName(a.fund))} · ${esc(a.office)} · encoded by ${esc(a.endUserName)}</p></div>
      <div class="btn-row">${airBadge(a.status)} ${issuedStage ? postBadge(ps.state) : ""}</div></div>
    <div class="steps">${steps.map(([t, c, s]) => `<div class="${c}"><b>${esc(t)}</b>${esc(s || "")}</div>`).join("")}</div>
    ${a.status === "returned" && a.gsoRemarks ? `<div class="notice bad"><b>Returned by the GSO:</b> ${esc(a.gsoRemarks)}</div>` : ""}
    ${a.status === "cancelled" ? `<div class="notice bad"><b>Cancelled by the GSO</b>${a.cancel?.reason ? ` — ${esc(a.cancel.reason)}` : ""}${a.cancel?.by?.name ? ` (${esc(a.cancel.by.name)})` : ""}. It keeps its number; nothing can be issued from it.</div>` : ""}
    ${a.status === "ccar" ? `<div class="notice info"><b>Non-inventoriable.</b> Nothing in this delivery is inventoriable: it is all on <a href="#/car/${esc(a.ccarId)}">CAR ${esc(a.ccarNo)}</a> and does not enter the inventory or the registries. Items that are inventoriable after all can be moved back with <b>Move items to AIR</b> on the CAR.</div>`
      : a.ccarId ? `<div class="notice info">Some of this delivery is non-inventoriable: those items are on <a href="#/car/${esc(a.ccarId)}">CAR ${esc(a.ccarNo)}</a>. The items below are the inventoriable ones on this AIR. Items classified wrongly can be moved between the two (<b>Move items to CAR</b> here, <b>Move items to AIR</b> on the CAR).</div>` : ""}
    <div class="split">
      <div>
        <div class="card"><div class="card-head"><h3>Items</h3><span class="small muted">Total ${money(a.total)}</span></div>
          <div class="table-wrap"><table><thead><tr><th>Description</th><th>Unit</th><th class="right">Qty</th><th class="right">Unit cost</th><th class="right">Amount</th><th>Classification</th>${issuedStage ? `<th class="right">To issue</th>` : ""}</tr></thead>
          <tbody>${(a.lines || []).map(l => `<tr><td><b>${esc(l.description)}</b>${l.specs ? `<div class="xs muted">${esc(l.specs)}</div>` : ""}${itemNos(a, l) ? `<div class="xs">${l.category === "cons" || l.stockNo ? "Stock No." : "Property / Item No."} ${esc(itemNos(a, l))}</div>` : ""}</td>
            <td>${esc(l.unit)}</td><td class="right">${qty(l.qty)}</td><td class="right">${num(l.unitCost)}</td><td class="right">${num(l.amount)}</td>
            <td>${l.category ? `${catBadge(l.category)}<div class="xs muted">${esc(l.accountCode)} ${esc(accountName(l.accountCode))}</div>` : `<span class="xs muted">Proposed: ${esc(CATEGORIES[suggestCategory(l.kind, l.unitCost, settings().thresholds)]?.short || "Non-inventoriable (CAR)")}</span>`}</td>
            ${issuedStage ? `<td class="right">${remainingQty(l) > 0 ? `<b>${qty(remainingQty(l))}</b>` : `<span class="badge b-ok">Issued</span>`}</td>` : ""}</tr>`).join("")}</tbody></table></div></div>
        ${docs.length ? `<div class="card"><div class="card-head"><h3>Documents issued from this AIR</h3></div>
          <div class="table-wrap"><table><thead><tr><th>Document</th><th>Date</th><th>Received by</th><th class="right">Amount</th><th>Accounting</th></tr></thead>
          <tbody>${docs.map(d => `<tr class="click" onclick="location.hash='#/issuances/${d.id}'"><td><b>${esc(d.docType.toUpperCase())} ${esc(d.number)}</b></td><td>${fmtDate(d.date)}</td><td>${esc(d.recipient?.name)}</td><td class="right">${money(d.total)}</td>
            <td>${docStatusBadge(d)}${d.posting?.posted ? `<div class="xs muted">${esc(d.posting.ref)} · ${fmtDate(d.posting.date)}</div>${d.posting.remarks ? `<div class="xs muted">${esc(d.posting.remarks)}</div>` : ""}` : ""}</td></tr>`).join("")}</tbody></table></div></div>` : ""}
        ${(() => { // Summary of entry: the AIR's items totalled by account (for the JEV)
          const by = new Map();
          for (const l of (a.lines || []).filter(l => l.accountCode && l.category !== "noninv")) {
            const e = by.get(l.accountCode) || { code: l.accountCode, cat: l.category, n: 0, amt: 0 };
            e.n++; e.amt += Number(l.amount) || 0; by.set(l.accountCode, e);
          }
          const rows = [...by.values()].sort((x, y) => x.code.localeCompare(y.code));
          return rows.length ? `<div class="card"><div class="card-head"><h3>Summary of entry</h3><span class="small muted">By account</span></div>
            <div class="table-wrap"><table><thead><tr><th>Account</th><th>Class</th><th class="right">Items</th><th class="right">Amount</th></tr></thead><tbody>
            ${rows.map(e => `<tr><td><b>${esc(e.code)}</b><div class="xs muted">${esc(accountName(e.code))}</div></td><td>${catBadge(e.cat)}</td><td class="right">${e.n}</td><td class="right">${money(e.amt)}</td></tr>`).join("")}</tbody>
            <tfoot><tr><td colspan="3" class="right">Total</td><td class="right tot">${money(rows.reduce((t, e) => t + e.amt, 0))}</td></tr></tfoot></table></div></div>` : "";
        })()}
      </div>
      <div>
        <div class="card"><h3>Details</h3><dl class="kv">
          ${a.airDate && a.airDate !== a.date ? `<dt>AIR date</dt><dd>${fmtDate(a.airDate)}</dd>` : ""}<dt>Delivery date</dt><dd>${fmtDate(a.date)}</dd><dt>Supplier</dt><dd>${esc(a.supplier)}</dd>
          <dt>PO No./Date</dt><dd>${esc(a.poNo || "—")}${a.poDate ? " · " + fmtDate(a.poDate) : ""}</dd>
          <dt>Invoice No./Date</dt><dd>${esc(a.invNo || "—")}${a.invDate ? " · " + fmtDate(a.invDate) : ""}</dd>
          ${a.purpose ? `<dt>Purpose</dt><dd>${esc(a.purpose)}</dd>` : ""}
          ${a.inspection ? `<dt>Inspected</dt><dd>${fmtDate(a.inspection.dateInspected)} · ${esc(a.inspection.inspectorName || "")}</dd>
          <dt>Received</dt><dd>${fmtDate(a.acceptance?.dateReceived)} · ${a.acceptance?.status === "partial" ? `Partial — ${esc(a.acceptance.partialNote)}` : "Complete"}</dd>` : ""}
          ${(a.lines || []).some(l => l.category === "cons") && issuedStage ? `<dt>Supply receipt</dt><dd>${a.posting?.posted ? `Posted · ${esc(a.posting.ref)} · ${fmtDate(a.posting.date)}${a.posting.remarks ? ` · ${esc(a.posting.remarks)}` : ""}` : "Not yet posted by Accounting"}</dd>` : ""}
        </dl>
        <div id="dms-status"></div>
        <div class="btn-row" style="margin-top:1rem" id="acts">
          ${a.airNo && a.status !== "ccar" ? `<button class="btn sm" id="print">Print AIR</button><button class="btn sm primary" id="dms">Send to DMS</button>` : ""}${a.ccarId ? `<a class="btn sm" href="#/car/${esc(a.ccarId)}">Open CAR ${esc(a.ccarNo)}</a>` : ""}
          ${a.airNo && canRenumber(a) ? `<button class="btn sm" id="renum">Change AIR No.</button>` : ""}
          ${toSubmit ? `<a class="btn sm" id="editdr" href="#/airs/${a.id}/edit">${a.status === "returned" ? "Correct" : "Edit"}</a>` : ""}
          ${!toSubmit && can("inspectAir") && gsoCanEditAir(a) ? `<a class="btn sm" id="gsoedit" href="#/airs/${a.id}/edit">Edit</a>` : ""}
          ${can("post") && !can("inspectAir") && ["approved", "issued"].includes(a.status) && gsoCanEditAir(a) && (a.lines || []).some(l => ACCOUNTS_BY_CATEGORY[l.category]) ? `<button class="btn sm" id="acctedit">Change accounts</button>` : ""}
          ${owner && a.status === "draft" ? `<button class="btn sm danger" id="deld">Delete draft</button>` : ""}
          ${toSubmit ? `<button class="btn sm primary" id="sub" ${missing.length ? `disabled aria-describedby="drcheck"` : ""}>${a.status === "returned" ? "Resubmit to GSO" : "Submit to GSO"}</button>` : ""}
          ${can("inspectAir") && a.status === "submitted" ? `<button class="btn sm primary" id="approve">Inspect &amp; approve</button><button class="btn sm danger" id="ret">Return to End-User</button>` : ""}
          ${can("issue") && a.status === "approved" ? `<a class="btn sm primary" href="#/issue/${a.id}">Issue PAR / ICS / RIS</a>` : ""}
          ${can("issue") && ["approved", "issued"].includes(a.status) && !a.posting?.posted && !docs.some(d => d.status !== "cancelled" && d.posting?.posted) ? `<button class="btn sm" id="fundair">Change fund</button>` : ""}
          ${can("issue") && a.status === "approved" && !a.posting?.posted && !docs.some(d => d.status !== "cancelled") ? `<button class="btn sm" id="fixair">Correct AIR</button><button class="btn sm danger" id="cxair">Cancel AIR</button>` : ""}
          ${can("issue") && ["approved", "issued"].includes(a.status) && docs.some(d => d.status !== "cancelled") ? `<button class="btn sm danger" id="cxall">Cancel AIR and everything issued from it</button>` : ""}
          ${can("issue") && issuedStage && !a.posting?.posted ? `<button class="btn sm" id="tocar">Move items to CAR</button>` : ""}
          ${can("post") && issuedStage ? `<a class="btn sm" href="#/posting/air:${esc(a.id)}">Go to posting</a>` : ""}
        </div></div>
        ${toSubmit ? `<div class="notice ${missing.length ? "warn" : "ok"} drcheck" id="drcheck"><b>${missing.length ? "Before submitting to the GSO" : "Ready to submit"}</b>
          <ul class="checks"><li class="${missing.includes("photo") ? "" : "ok"}">Photo of the delivery</li><li class="${missing.includes("invoice") ? "" : "ok"}">Invoice or delivery receipt</li></ul>
          ${missing.length ? `<div class="small">Attach ${missing.length === 2 ? "them" : "it"} below (choose the file: it is attached right away), then press Submit to GSO.</div>` : ""}</div>` : ""}
        <div id="att"></div>
        <div class="card"><h3>History</h3><ul class="timeline">${(a.history || []).slice().reverse().map(h => `<li class="done"><div>${esc(h.action)}${h.note ? ` — <i>${esc(h.note)}</i>` : ""}</div><div class="when">${fmtDateTime(h.at)} · ${esc(h.by)}</div></li>`).join("")}</ul></div>
      </div>
    </div>`;
  $("#print", main) && ($("#print", main).onclick = () => printForm(airHtml(a)));
  // Send to DMS (js/dms.js): the printed AIR goes to DMS for the sender's office; its DMS No. and status show here
  a.airNo && a.status !== "ccar" && mountDms($("#dms", main), $("#dms-status", main), {
    sourceId: `air:${a.id}`, sourceNo: `AIR ${a.airNo}`, typeCode: "AIR", typeName: "Acceptance and Inspection Report",
    title: [a.supplier, a.purpose].filter(Boolean).join(" — ") || `AIR ${a.airNo}`, refNo: a.airNo, amount: a.total,
    sourceUrl: `https://pms.mgocandoni.com/#/airs/${a.id}`,
  }, () => [airHtml(a), "portrait"]);
  $("#renum", main) && ($("#renum", main).onclick = e => renumberDialog("air", a, "AIR", a.airNo, e.target));
  // Photo and invoice of the delivery: attached by the End-Users of the office (or the GSO / Accounting); once the GSO
  // gives the AIR its number, every file is shown and downloaded as "<AIR No.>-<document type>".
  const mineOffice = role() === "enduser" && S.account?.office && S.account.office === a.office;
  attachmentsCard($("#att", main), { type: "air", id: a.id, office: a.office, fund: a.fund, label: `AIR ${a.airNo || "(no number yet)"}` }, {
    title: "Photos and invoice", labels: ["Photo", "Invoice", "Delivery receipt", "Purchase order", "Signed AIR", "PR / TOR / SOW", "Other"],
    defaultLabel: missing.includes("photo") ? "Photo" : missing.includes("invoice") ? "Invoice" : a.status === "approved" || a.status === "issued" ? "Signed AIR" : "Other",
    canAdd: mineOffice || can("issue") || can("post"), canRemove: x => can("issue") || can("post") || (x.uploadedBy?.uid === S.user.uid && ["draft", "returned"].includes(a.status)), namePrefix: a.airNo || "",
    note: a.airNo ? "" : "Files are renamed to the AIR No. and the type of document once the GSO approves this AIR."
  });
  $("#ret", main) && ($("#ret", main).onclick = async e => {
    const v = await confirmBox({ title: "Return this Delivery Report to the End-User?", body: "They can correct it and submit again.", fields: [{ name: "remarks", label: "Reason / what to correct", type: "textarea", required: true }], confirmText: "Return", danger: true });
    if (v) busy(e.target, () => returnAir(a.id, v.remarks), "Delivery Report returned to the End-User.").catch(() => {});
  });
  $("#approve", main) && ($("#approve", main).onclick = () => inspectModal(a));
  $("#fundair", main) && ($("#fundair", main).onclick = async e => {
    const v = await confirmBox({ title: `Move AIR ${a.airNo} to another fund`, body: "For correcting an error. Its AIR No. moves with it, and so do the PAR / ICS / RIS issued from it (none posted yet), their numbers and their items.",
      fields: [{ name: "fund", label: "Fund", type: "select", options: FUNDS.filter(f => f.code !== a.fund).map(f => [f.code, f.name]), required: true }], confirmText: "Move" });
    if (v) busy(e.target, () => changeAirFund(a.id, v.fund), "AIR moved to the other fund.").catch(() => {});
  });
  // Accounting: the items' accounts, within their class, before posting (carried to the documents and property records)
  $("#acctedit", main) && ($("#acctedit", main).onclick = () => {
    const items = (a.lines || []).filter(l => ACCOUNTS_BY_CATEGORY[l.category]);
    const pick = l => { const rows = ACCOUNTS_BY_CATEGORY[l.category], cur = String(l.accountCode || "");
      const list = cur && !rows.some(r => r[1] === cur) ? [["Current account", cur, accountName(cur) || "as recorded"], ...rows] : rows;
      return `<select data-acct="${esc(l.id)}" class="w-lg" aria-label="Account of ${esc(l.description)}">${accountOpts(list, cur)}</select>`; };
    const docs = docsOfAir(a.id).filter(d => d.status !== "cancelled");
    const m = openModal(`<h2>Change accounts — AIR ${esc(a.airNo)}</h2>
      <p class="muted small">Before posting, each item's account can be changed within its class.${docs.length ? ` The new account also goes to ${esc(docs.map(d => `${d.docType.toUpperCase()} ${d.number}`).join(", "))} and to the property records made from ${docs.length === 1 ? "it" : "them"}.` : ""}</p>
      <form id="acf" class="grid"><div class="table-wrap"><table><thead><tr><th>Item</th><th>Class</th><th>Account</th></tr></thead><tbody>
        ${items.map(l => `<tr><td><b>${esc(l.description)}</b><div class="xs muted">${qty(l.qty)} ${esc(l.unit)} · ${money(l.amount)}</div></td><td>${catBadge(l.category)}</td><td>${pick(l)}</td></tr>`).join("")}
      </tbody></table></div>
      <div class="form-msg err" id="acm"></div>
      <div class="modal-actions"><button type="button" class="btn" data-x>Cancel</button><button class="btn primary" type="submit">Save accounts</button></div></form>`, { size: "wide" });
    $("[data-x]", m).onclick = () => m.close();
    $("#acf", m).onsubmit = e => {
      e.preventDefault();
      const accounts = Object.fromEntries([...m.querySelectorAll("[data-acct]")].filter(s => s.value).map(s => [s.dataset.acct, s.value]));
      let carried = [];
      busy(e.submitter, async () => { try { carried = await changeAirAccounts(a.id, accounts); m.close(); toast(`Accounts saved${carried.length ? ` — also on ${carried.join(", ")} and their property records` : ""}.`, "ok"); } catch (err) { $("#acm", m).textContent = err.message; throw err; } }).catch(() => {});
    };
  });
  $("#fixair", main) && ($("#fixair", main).onclick = () => {
    const m = openModal(`<h2>Correct AIR ${esc(a.airNo)}</h2><p class="muted small">Nothing has been issued from it and Accounting has not posted it, so its AIR date and items can still be corrected.</p>
      <form id="cxf" class="grid">
        <div class="grid g3"><div><label class="req">AIR date</label><input type="date" name="airDate" value="${esc(a.airDate || a.date)}"></div></div>
        <div class="table-wrap"><table class="lines"><thead><tr><th>Description</th><th>Unit</th><th class="right">Qty</th><th class="right">Unit cost</th></tr></thead><tbody>
          ${(a.lines || []).map(l => `<tr data-id="${esc(l.id)}"><td><input class="w-lg" data-k="description" value="${esc(l.description)}"></td><td><input class="w-xs" data-k="unit" value="${esc(l.unit)}"></td>
            <td><input type="number" min="0" step="any" class="w-xs" data-k="qty" value="${esc(l.qty)}"></td><td><input type="number" min="0" step="0.01" class="w-sm" data-k="unitCost" value="${esc(l.unitCost)}"></td></tr>`).join("")}
        </tbody></table></div>
        <div><label>Reason</label><input name="reason" placeholder="e.g. quantity as delivered"></div>
        <div class="form-msg err" id="cxm"></div>
        <div class="modal-actions"><button type="button" class="btn" data-x>Cancel</button><button class="btn primary" type="submit">Save</button></div></form>`, { size: "wide" });
    $("[data-x]", m).onclick = () => m.close();
    $("#cxf", m).onsubmit = e => {
      e.preventDefault();
      const f = e.target, lines = [...f.querySelectorAll("tbody tr")].map(tr => ({ id: tr.dataset.id, ...Object.fromEntries([...tr.querySelectorAll("[data-k]")].map(x => [x.dataset.k, x.value])) }));
      busy(e.submitter, async () => { try { await correctAir(a.id, { airDate: f.airDate.value, reason: f.reason.value, lines }); m.close(); } catch (err) { $("#cxm", m).textContent = err.message; throw err; } }, "AIR corrected.").catch(() => {});
    };
  });
  $("#cxair", main) && ($("#cxair", main).onclick = async e => {
    const v = await confirmBox({ title: `Cancel AIR ${a.airNo}?`, body: "Nothing has been issued from it and Accounting has not posted it. It keeps its number, marked Cancelled.",
      fields: [{ name: "reason", label: "Reason", required: true }], confirmText: "Cancel AIR", danger: true });
    if (v) busy(e.target, () => cancelAir(a.id, v.reason), "AIR cancelled.").catch(() => {});
  });
  // inventoriable items classified wrongly at inspection: moved to the delivery's CAR (a new CAR when it has none)
  $("#tocar", main) && ($("#tocar", main).onclick = () => {
    const car = a.ccarId ? (S.d.ccars || []).find(c => c.id === a.ccarId && c.status !== "cancelled") : null;
    const needNo = !car && numberingFor(S.settings, "ccar").mode === "manual";
    const where = docs.filter(d => d.status !== "cancelled");
    const issuedOn = l => where.filter(d => (d.lines || []).some(x => x.airLineId === l.id)).map(d => `${d.docType.toUpperCase()} ${d.number}`).join(", ");
    const m = openModal(`<h2>Move items of AIR ${esc(a.airNo)} to a CAR</h2>
      <p class="muted small">For items that are non-inventoriable (goods or labor / services) but were put on the AIR at inspection. They go to ${car ? `<b>CAR ${esc(car.number)}</b>` : "a new CAR for this delivery"} and leave the AIR. An item already issued on a PAR / ICS / RIS can be moved once that document is cancelled.</p>
      <form id="tcf" class="grid">${needNo ? `<div class="grid g3"><div><label class="req">CAR No.</label><input name="ccarNo" placeholder="as on the printed CAR"></div></div>` : ""}
        <div class="table-wrap"><table><thead><tr><th>Move</th><th>Item</th><th class="right">Amount</th><th>On the CAR as</th></tr></thead><tbody>
        ${(a.lines || []).map(l => { const done = (Number(l.issuedQty) || 0) > 0; return `<tr><td><input type="checkbox" data-mv="${esc(l.id)}" aria-label="Move ${esc(l.description)}" ${done ? "disabled" : ""}></td>
          <td><b>${esc(l.description)}</b><div class="xs muted">${qty(l.qty)} ${esc(l.unit)} · ${l.category ? esc(CATEGORIES[l.category]?.short || "") : ""}</div>${done ? `<div class="xs">Issued on ${esc(issuedOn(l) || "a document")}: cancel it first</div>` : ""}</td>
          <td class="right">${money(l.amount)}</td><td>${done ? "" : `<select data-comp="${esc(l.id)}" class="w-md" aria-label="Component of ${esc(l.description)}">${opts([["goods", "Goods"], ["labor", "Labor / Services"]], "goods")}</select>`}</td></tr>`; }).join("")}
        </tbody></table></div>
        <div class="form-msg err" id="tcm"></div>
        <div class="modal-actions"><button type="button" class="btn" data-x>Cancel</button><button class="btn primary" type="submit">Move to CAR</button></div></form>`, { size: "wide" });
    $("[data-x]", m).onclick = () => m.close();
    $("#tcf", m).onsubmit = e => {
      e.preventDefault();
      const picks = [...m.querySelectorAll("[data-mv]:checked")].map(x => ({ id: x.dataset.mv, component: m.querySelector(`[data-comp="${x.dataset.mv}"]`)?.value || "goods" }));
      if (!picks.length) { $("#tcm", m).textContent = "Tick the items to move."; return; }
      const no = e.target.ccarNo?.value.trim() || "";
      if (needNo && !no) { $("#tcm", m).textContent = "Enter the CAR No. — numbering is set to manual."; return; }
      let r = {};
      busy(e.submitter, async () => { try { r = await moveAirLinesToCar(a.id, picks, no); m.close(); toast(`Moved to CAR ${r.ccarNo}.${r.status === "ccar" ? " Nothing inventoriable is left on the AIR." : ""}`, "ok"); } catch (err) { $("#tcm", m).textContent = err.message; throw err; } }).catch(() => {});
    };
  });
  $("#cxall", main) && ($("#cxall", main).onclick = async e => {
    const live = docs.filter(d => d.status !== "cancelled"), blockers = airCancelBlockers(a.id);
    const list = `<ul>${live.map(d => `<li>${esc(d.docType.toUpperCase())} ${esc(d.number)} — ${esc(d.recipient?.name || d.office || "")}${d.airId !== a.id ? " <span class=\"xs muted\">(also draws from another AIR: its quantities go back there too)</span>" : ""}</li>`).join("")}</ul>`;
    if (blockers.length) return confirmBox({ title: "Not yet: undo these first", body: `<p>AIR ${esc(a.airNo)} and its documents can be cancelled once these are undone:</p><ul>${blockers.map(b => `<li>${esc(b)}</li>`).join("")}</ul>`, confirmText: "OK" });
    const v = await confirmBox({ title: `Cancel AIR ${a.airNo} and everything issued from it?`,
      body: `<p>These are cancelled first, then the AIR:</p>${list}<p>Their property records are cancelled and leave the registry. Each keeps its number, marked Cancelled, and the numbers can be used again. This is for an AIR made in error.</p>`,
      fields: [{ name: "reason", label: "Reason", required: true }], confirmText: "Cancel all", danger: true });
    if (v) busy(e.target, async () => { const n = await cancelAirAll(a.id, v.reason); return n; }, `AIR ${a.airNo} and ${live.length} document${live.length === 1 ? "" : "s"} cancelled.`).catch(() => {});
  });
  $("#deld", main) && ($("#deld", main).onclick = async e => {
    if (!(await confirmBox({ title: "Delete this draft Delivery Report?", body: "This cannot be undone.", confirmText: "Delete", danger: true }))) return;
    busy(e.target, async () => { await deleteAir(a.id); location.hash = "#/airs"; }, "Draft deleted.").catch(() => {});
  });
  $("#sub", main) && ($("#sub", main).onclick = e => busy(e.target, () => saveAir(a.id, a, true), "Delivery Report submitted to the GSO for inspection.").catch(() => {}));
  actionBar(main, "#acts", { next: ["#sub:not([disabled])", "#approve", "a[href^='#/issue/']", "a[href^='#/posting']", "#editdr", "#gsoedit", "#acctedit"], rare: ["#renum", "#fundair", "#tocar", "#fixair", "#cxair", "#deld"] });
}
detail.deps = ["r:airs", "r:docs", "r:attachments", "r:ccars"];

/* ---------------- GSO inspection ---------------- */
function inspectModal(a) {
  const s = settings(), th = s.thresholds;
  const known = stockCards(S.d.airs, S.d.docs, a.fund, "", { postedOnly: false }); // stock numbers already given, posted or not
  const lines = a.lines.map(l => ({ ...l, category: l.category || suggestCategory(l.kind, l.unitCost, th), component: l.component || (l.kind === "services" ? "labor" : "goods") }));
  const ccarManual = numberingFor(S.settings, "ccar").mode === "manual";
  // Stock No. of supplies: the GSO's own entry, or suggested from the Inventory Registry (re-suggested when the account changes)
  const suggest = () => {
    const taken = [];
    for (const l of lines) {
      if (l.category !== "cons") continue;
      if (!l.stockNo || l.autoStock) { l.stockNo = l.accountCode ? suggestStockNo(l, known, taken) : ""; l.autoStock = true; }
      taken.push(l.stockNo);
    }
  };
  suggest();
  const airManual = !a.airNo && numberingFor(S.settings, "air").mode === "manual";
  const m = openModal(`<h2>Inspect the Delivery Report</h2>
    ${a.airNo ? "" : `<div class="grid g3" style="margin-bottom:.8rem"><div><label class="req">Fund</label><select id="ifund">${opts(FUNDS.map(f => [f.code, f.name]), a.fund)}</select><div class="xs muted">The AIR and CAR are numbered in this fund.</div></div>
      <div><label class="${airManual ? "req" : ""}">AIR No.</label><input id="airno" placeholder="${airManual ? "as on the printed AIR" : "blank: the next in the series"}"></div>
      <div><label class="req">AIR date</label><input type="date" id="airdate" value="${esc(a.airDate || a.date || manilaToday())}"><div class="xs muted">The AIR No. follows this date; the delivery date stays as encoded.</div></div></div>`}
    <p class="muted small">Check each item against the delivery and correct it if needed (description, specifications, unit, quantity, unit cost). Classify it: <b>inventoriable</b> items —
      PPE (PAR), Semi-Expendable (ICS) or supplies (RIS) — go on the <b>AIR</b>, with their account; <b>non-inventoriable</b> goods and labor / services go on a <b>CAR</b>. Stock numbers of supplies are suggested from the Inventory Registry.</p>
    <div id="ccarno"></div>
    <div class="table-wrap"><table class="lines"><thead><tr><th>Item</th><th>Unit</th><th class="right">Qty</th><th class="right">Unit cost</th><th class="right">Amount</th><th>Classification</th><th>Account</th><th>Stock No. / Property No.</th><th>Useful life</th></tr></thead><tbody id="il"></tbody>
      <tfoot><tr><td colspan="4" class="right">Total</td><td class="tot" id="itot"></td><td colspan="4"></td></tr></tfoot></table></div>
    ${datalist("stocknos", known.map(c => c.stockNo))}
    <div class="grid g2" style="margin-top:1rem">
      <fieldset><legend>Inspection</legend><div class="grid">
        <div><label class="req">Date inspected</label><input type="date" id="di" value="${manilaToday()}"></div>
        <div><label>Inspection Officer / Committee</label><input id="iname" value="${esc(s.signatories.inspector || S.account?.displayName || "")}"></div>
        <label class="check"><input type="checkbox" id="iok" checked> Inspected, verified and found in order as to quantity and specifications</label></div></fieldset>
      <fieldset><legend>Acceptance</legend><div class="grid">
        <div><label class="req">Date received</label><input type="date" id="dr" value="${esc(a.date || manilaToday())}"></div>
        <div><label>Status</label><select id="acc">${opts([["complete", "Complete"], ["partial", "Partial"]], "complete")}</select></div>
        <div><label>If partial, specify</label><input id="pn"></div>
        <div><label>Supply and/or Property Custodian</label><input id="cust" value="${esc(s.signatories.propertyCustodian || "")}"></div></div></fieldset>
    </div>
    <div><label>Remarks (optional)</label><input id="rem"></div>
    <div class="form-msg err" id="im"></div>
    <div class="modal-actions"><button class="btn" data-x>Cancel</button><button class="btn primary" id="ok">Approve</button></div>`, { size: "wide" });
  const il = $("#il", m);
  const draw = () => {
    il.innerHTML = lines.map((l, i) => `<tr data-i="${i}"><td><input data-k="description" class="w-lg" value="${esc(l.description)}"><textarea data-k="specs" class="w-lg" placeholder="Specifications" style="margin-top:.25rem">${esc(l.specs || "")}</textarea></td>
      <td><input data-k="unit" class="w-xs" value="${esc(l.unit)}"></td>
      <td><input data-k="qty" type="number" min="0" step="any" class="w-xs" value="${esc(l.qty)}"></td><td><input data-k="unitCost" type="number" min="0" step="0.01" class="w-sm" value="${esc(l.unitCost)}"></td>
      <td class="right" data-amt>${num(lineAmount(l))}</td>
      <td><select data-k="category" class="w-lg">${opts([...Object.entries(CATEGORIES).map(([k, c]) => [k, c.short]), ["noninv", "Non-inventoriable (CAR)"]], l.category)}</select></td>
      <td>${l.category === "noninv" ? `<select data-k="component" class="w-md">${opts([["goods", "Goods"], ["labor", "Labor / Services"]], l.component)}</select>`
        : `<select data-k="accountCode" class="w-lg">${accountOpts(ACCOUNTS_BY_CATEGORY[l.category] || [], l.accountCode)}</select>`}</td>
      <td>${l.category === "noninv" ? `<span class="xs muted">on the CAR</span>` : l.category === "cons" ? `<input data-k="stockNo" class="w-md" list="stocknos" value="${esc(l.stockNo || "")}" placeholder="Stock No.">${l.autoStock && l.stockNo ? `<div class="xs muted">suggested</div>` : ""}` : `<input data-k="propertyNo" class="w-md" value="${esc(l.propertyNo || "")}" placeholder="Optional; can be set on the PAR/ICS">`}</td>
      <td>${["cons", "noninv"].includes(l.category) ? "" : `<input data-k="usefulLife" class="w-sm" value="${esc(l.usefulLife || "")}" placeholder="e.g. 5 years">`}</td></tr>`).join("");
  };
  // what goes where: the AIR (inventoriable) and the CAR (non-inventoriable), with a CAR No. box when numbering is manual
  const total = () => {
    const non = lines.filter(l => l.category === "noninv"), inv = lines.filter(l => l.category !== "noninv");
    $("#itot", m).innerHTML = `${money(lines.reduce((t, l) => t + lineAmount(l), 0))}<div class="xs muted" style="font-weight:500">AIR ${money(inv.reduce((t, l) => t + lineAmount(l), 0))} · CAR ${money(non.reduce((t, l) => t + lineAmount(l), 0))}</div>`;
    const box = $("#ccarno", m), want = non.length && ccarManual;
    if (want && !$("#ccarnoin", m)) box.innerHTML = `<div class="grid g3" style="margin-bottom:.8rem"><div><label class="req">CAR No.</label><input id="ccarnoin" placeholder="as on the printed CAR"></div></div>`;
    if (!want) box.innerHTML = "";
    $("#ok", m).textContent = !inv.length ? "Approve — all to a CAR" : non.length ? "Approve — AIR and CAR" : "Approve AIR";
  };
  draw(); total();
  il.addEventListener("change", e => {
    const tr = e.target.closest("tr"), k = e.target.dataset.k; if (!tr || !k) return;
    const l = lines[+tr.dataset.i]; l[k] = e.target.value;
    if (k === "stockNo") l.autoStock = false;
    if (k === "category") { l.accountCode = ""; suggest(); draw(); total(); }
    if (k === "accountCode" || k === "description") { suggest(); draw(); }
  });
  il.addEventListener("input", e => {
    const tr = e.target.closest("tr"), k = e.target.dataset.k; if (!tr || !k || !["INPUT", "TEXTAREA"].includes(e.target.tagName)) return;
    const l = lines[+tr.dataset.i]; l[k] = e.target.value;
    if (k === "stockNo") l.autoStock = false;
    if (k === "qty" || k === "unitCost") { $("[data-amt]", tr).textContent = num(lineAmount(l)); total(); }
  });
  $("[data-x]", m).onclick = () => m.close();
  $("#ok", m).onclick = e => {
    const insp = {
      lines: lines.map(l => ({ id: l.id, description: l.description, specs: l.specs || "", unit: l.unit, qty: l.qty, unitCost: l.unitCost,
        category: l.category, accountCode: l.accountCode, stockNo: l.stockNo || "", propertyNo: l.propertyNo || "", usefulLife: l.usefulLife || "" })),
      inspection: { dateInspected: $("#di", m).value, inspectorName: $("#iname", m).value.trim(), inspectedOk: $("#iok", m).checked },
      acceptance: { dateReceived: $("#dr", m).value, status: $("#acc", m).value, partialNote: $("#pn", m).value.trim(), custodianName: $("#cust", m).value.trim() },
      remarks: $("#rem", m).value.trim(), fund: $("#ifund", m)?.value || a.fund, airDate: $("#airdate", m)?.value || "",
      airNo: $("#airno", m)?.value.trim() || "", ccarNo: $("#ccarnoin", m)?.value.trim() || ""
    };
    insp.lines.forEach((x, i) => { x.component = lines[i].component; });
    const hasInv = lines.some(l => l.category !== "noninv"), hasNon = lines.some(l => l.category === "noninv");
    if (airManual && hasInv && !insp.airNo) { $("#im", m).textContent = "Enter the AIR No. — numbering is set to manual."; return; }
    if (ccarManual && hasNon && !insp.ccarNo) { $("#im", m).textContent = "Enter the CAR No. — numbering is set to manual."; return; }
    $("#im", m).textContent = "";
    busy(e.target, async () => {
      try { await approveAir(a.id, insp); m.close(); }
      catch (err) { $("#im", m).textContent = err.message; throw err; }
    }, !hasInv ? "Approved — everything went to a CAR (non-inventoriable)." : hasNon ? "Approved — the AIR for the inventoriable items, a CAR for the rest. You can now issue the PAR, ICS or RIS."
      : "AIR approved. You can now issue the PAR, ICS or RIS.").catch(() => {});
  };
}

