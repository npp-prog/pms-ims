// Property register rules: depreciation (straight-line, PMS method), transfers / returns / disposals,
// Trial Balance reconciliation and the import of existing PMS / IMS records. Pure functions only.
import { ppeAccount, isSxAccount, accountCategory, accountByCodeOrName, ZERO_RESIDUAL_ACCOUNTS, INV_ACCOUNTS, PPE_ACCOUNTS, SX_ACCOUNTS, FUNDS, officeFromText, DEFAULT_OFFICES } from "./catalog.js";
import { round2, sxClass } from "./logic.js";

/* ---------------- periods ---------------- */
export const periodOf = date => String(date || "").slice(0, 7);
export function addMonths(p, n) {
  let [y, m] = p.split("-").map(Number);
  m += n; y += Math.floor((m - 1) / 12); m = ((m - 1) % 12 + 12) % 12 + 1;
  return `${y}-${String(m).padStart(2, "0")}`;
}
export function periodEnd(p) { const [y, m] = p.split("-").map(Number); return `${p}-${String(new Date(y, m, 0).getDate()).padStart(2, "0")}`; }
export const isPeriod = p => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(p || ""));

/* ---------------- asset basics ---------------- */
/** 5% of cost, or zero for Infrastructure accounts (PMS rule). */
export const residualFor = (code, cost) => ZERO_RESIDUAL_ACCOUNTS.includes(String(code)) ? 0 : round2((Number(cost) || 0) * 0.05);
export const defaultLife = code => ppeAccount(code)?.life || 0;
/** Depreciable: PPE on a depreciable account, with a useful life, not cancelled. */
export function isDepreciable(a) {
  if (a.itemType !== "ppe" || a.status === "cancelled" || a.depreciable === false) return false;
  return !!ppeAccount(a.accountCode)?.depreciable && Number(a.usefulLifeYears) > 0;
}
export const monthlyRate = a => isDepreciable(a) ? ((Number(a.cost) || 0) - (Number(a.residualValue) || 0)) / (Number(a.usefulLifeYears) * 12) : 0;
/** Still owned at the end of `period`: acquired by then, not cancelled, not disposed by then. */
export function ownedAt(a, period) {
  if (a.status === "cancelled") return false;
  if (a.dateAcquired && periodOf(a.dateAcquired) > period) return false;
  if (a.status === "disposed" && (!a.disposal?.date || periodOf(a.disposal.date) <= period)) return false;
  return true;
}

/* ---------------- depreciation ---------------- */
/** Runs are the posted depreciation periods: { fund, period, amounts: { assetId: amount } }. */
export function accumAsOf(a, period, runs) {
  const bp = a.depBaseline?.period;
  let sum = bp && bp <= period ? Number(a.depBaseline.amount) || 0 : 0;
  for (const r of runs || []) if (r.period <= period && (!bp || r.period > bp) && r.amounts?.[a.id]) sum += r.amounts[a.id];
  return round2(sum);
}
export const carryingAmount = (a, period, runs) => round2(costAsOf(a, period) - accumAsOf(a, period, runs) - impairmentAsOf(a, period));

/* ---------------- changes that take effect from a date (PMS rules) ---------------- */
const byDate = list => [...(list || [])].sort((x, y) => String(x.date).localeCompare(String(y.date)));
/** Account in effect for `period`: an account reclassification applies from the month of its date. */
export function accountAsOf(a, period) {
  const ch = byDate(a.accountChanges);
  if (!ch.length) return a.accountCode;
  let code = ch[0].oldCode;
  ch.forEach(c => { if (periodOf(c.date) <= period) code = c.newCode; });
  return code;
}
/** Fund in effect for `period` (a fund transfer applies from the month of its date). */
export function fundAsOf(a, period) {
  const ch = byDate(a.fundChanges);
  if (!ch.length) return a.fund;
  let fund = ch[0].oldFund;
  ch.forEach(c => { if (periodOf(c.date) <= period) fund = c.newFund; });
  return fund;
}
/** Cost in effect at the end of `period`: a revaluation (or an addition from CIP) applies from its date. */
export function costAsOf(a, period) {
  const rv = byDate(a.revaluations);
  if (!rv.length) return Number(a.cost) || 0;
  let cost = Number(rv[0].oldCost) || 0;
  rv.forEach(r => { if (periodOf(r.date) <= period) cost = Number(r.newCost) || 0; });
  return cost;
}
/** Accumulated impairment losses recorded up to the end of `period`. */
export const impairmentAsOf = (a, period) => round2((a.adjustments || []).filter(e => e.type === "impairment" && (!period || periodOf(e.date) <= period)).reduce((t, e) => t + Math.abs(Number(e.amount) || 0), 0));
/** Semi-expendable adjusted cost (PMS): cost less any prior write-down, plus signed adjustments, less impairments. */
export function adjustedCostAsOf(a, period) {
  let t = costAsOf(a, period) - (Number(a.priorAdjustment) || 0);
  for (const e of a.adjustments || []) {
    if (period && periodOf(e.date) > period) continue;
    if (e.type === "adjustment") t += Number(e.amount) || 0;
    else if (e.type === "impairment") t -= Math.abs(Number(e.amount) || 0);
  }
  return round2(t);
}

/** Depreciation for `period`: starts the month after acquisition (or after the imported baseline),
 *  stops the month the asset is disposed, and never goes below the residual value. */
export function amountFor(a, period, runs) {
  if (!isDepreciable(a) || !ownedAt(a, period)) return 0;
  if (a.depBaseline?.period && period <= a.depBaseline.period) return 0;
  if (a.dateAcquired && period <= periodOf(a.dateAcquired)) return 0;
  const rate = monthlyRate(a);
  if (rate <= 0) return 0;
  const remaining = round2(costAsOf(a, period) - (Number(a.residualValue) || 0) - accumAsOf(a, addMonths(period, -1), runs) - impairmentAsOf(a, period));
  return remaining <= 0.004 ? 0 : round2(Math.min(rate, remaining));
}

/** Preview of one fund's depreciation for a period, with the JEV summary by account. */
export function depreciationFor(assets, fund, period, runs) {
  const rows = [];
  for (const a of assets || []) {
    if (fundAsOf(a, period) !== fund) continue;
    const amt = amountFor(a, period, runs);
    if (amt > 0) rows.push({ id: a.id, propertyNo: a.propertyNo, description: a.description, accountCode: accountAsOf(a, period), amount: amt });
  }
  const byAccount = new Map();
  for (const r of rows) {
    const acc = ppeAccount(r.accountCode);
    const e = byAccount.get(r.accountCode) || { code: r.accountCode, name: acc.name, expCode: acc.expCode, expName: acc.expName, adCode: acc.adCode, amount: 0, count: 0 };
    e.amount = round2(e.amount + r.amount); e.count++; byAccount.set(r.accountCode, e);
  }
  return { rows, byAccount: [...byAccount.values()].sort((x, y) => x.code.localeCompare(y.code)), total: round2(rows.reduce((t, r) => t + r.amount, 0)) };
}

/** Periods must be posted in order: the next one is the month after the last posted. */
export function lastPosted(runs, fund) {
  return (runs || []).filter(r => r.fund === fund).map(r => r.period).sort().at(-1) || null;
}
export function checkPostPeriod(runs, fund, period, today) {
  if (!isPeriod(period)) return "Choose a valid period.";
  if (period > periodOf(today)) return "You can't post a future period.";
  const last = lastPosted(runs, fund);
  if (last && period <= last) return `${period} is already posted.`;
  if (last && period !== addMonths(last, 1)) return `Post ${addMonths(last, 1)} first — periods are posted in order.`;
  return "";
}

/* ---------------- transfers, returns, disposals ---------------- */
export const TRANSFER_TYPES = [["reassignment", "Reassignment"], ["relocate", "Relocate"], ["donation", "Donation"], ["others", "Others"]];
export const DISPOSAL_MODES = ["Disposed by sale", "Disposed by destruction / condemnation (IIRUP)", "Transferred out", "Lost / stolen", "Worn out / beyond economical repair", "Returned to supplier", "Other"];

/** Selected assets must be of one kind (PTR is PPE, ITR / RRSP is semi-expendable), held by one person and still on hand. */
export function checkMovement(assets, kind) {
  if (!assets.length) return "Choose at least one item.";
  if (assets.some(a => !["active", "returned"].includes(a.status))) return "Disposed or cancelled items can't be moved.";
  if (new Set(assets.map(a => a.itemType)).size > 1) return "Choose either PPE or semi-expendable items, not both (they go on different forms).";
  if (new Set(assets.map(a => a.fund)).size > 1) return "Choose items from one fund.";
  if (kind === "fund" && assets.some(a => a.fund !== "TF")) return "Only Trust Fund property is transferred to the General Fund.";
  if (kind !== "fund" && new Set(assets.map(a => String(a.holder?.name || "").trim().toLowerCase())).size > 1) return "Choose items held by the same accountable officer.";
  if (kind === "return" && assets.some(a => a.status === "returned")) return "Some items are already returned to the GSO.";
  return "";
}
/** How a transfer / return / disposal is named: its form and number; a fund transfer has neither. */
export const movementLabel = m => m.docType === "fund" ? "Transfer to General Fund" : `${m.docType === "dsp" ? "Disposal" : String(m.docType).toUpperCase()} ${m.number}`;
export const movementDocType = (kind, itemType) => kind === "fund" ? "fund" : kind === "transfer" ? (itemType === "ppe" ? "ptr" : "itr") : kind === "return" ? (itemType === "ppe" ? "prs" : "rrsp") : "dsp";

/* ---------------- Trial Balance ---------------- */
/** Paste or CSV rows: code, name, debit, credit (tab or comma separated, header lines ignored). */
export function parseTrialBalance(text) {
  const accounts = {};
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim(); if (!line) continue;
    const cols = line.includes("\t") ? line.split("\t") : splitCsv(line);
    if (cols.length < 3) continue;
    const code = String(cols[0]).replace(/[^\d]/g, "");
    if (!/^\d{8}$/.test(code)) continue;
    const n = v => Number(String(v ?? "").replace(/[₱,\s]/g, "").replace(/^\((.*)\)$/, "-$1")) || 0;
    const hasName = cols.length >= 4;
    accounts[code] = { name: hasName ? String(cols[1]).trim() : "", debit: round2(n(cols[hasName ? 2 : 1])), credit: round2(n(cols[hasName ? 3 : 2])) };
  }
  return accounts;
}
export function splitCsv(line) {
  const out = []; let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
    else if (c === '"') q = true; else if (c === ",") { out.push(cur); cur = ""; } else cur += c;
  }
  out.push(cur); return out;
}

/** Register vs Trial Balance for one fund at the end of `period`.
 *  stock: { [accountCode]: value } supplies on hand at period end (from the stock cards). */
export function reconcile(assets, runs, stock, tb, fund, period, cipProjects = []) {
  const reg = new Map();
  const get = code => { if (!reg.has(code)) reg.set(code, { code, cost: 0, ad: 0 }); return reg.get(code); };
  for (const a of assets || []) {
    if (fundAsOf(a, period) !== fund || !ownedAt(a, period)) continue;
    const r = get(accountAsOf(a, period));
    r.cost = round2(r.cost + costAsOf(a, period));
    if (a.itemType === "ppe") r.ad = round2(r.ad + accumAsOf(a, period, runs));
  }
  for (const [code, v] of Object.entries(stock || {})) get(code).cost = round2(get(code).cost + v);
  // Construction in Progress: billings to date on projects not yet transferred to PPE
  for (const p of cipProjects || []) {
    if (p.fund !== fund || !cipOpenAt(p, period)) continue;
    const v = cipTotal(p, periodEnd(period));
    if (v) get(p.accountCode).cost = round2(get(p.accountCode).cost + v);
  }
  const known = new Set([...PPE_ACCOUNTS, ...SX_ACCOUNTS, ...INV_ACCOUNTS].map(a => a[1]));
  for (const code of Object.keys(tb || {})) if (known.has(code)) get(code);
  return [...reg.values()].sort((a, b) => a.code.localeCompare(b.code)).map(r => {
    const acc = ppeAccount(r.code), depr = !!acc?.depreciable, adCode = acc?.adCode || "";
    const t = tb?.[r.code], ta = adCode ? tb?.[adCode] : null;
    const tbCost = t ? round2(t.debit - t.credit) : null;
    const tbAD = ta ? round2(ta.credit - ta.debit) : null;
    const varCost = tbCost == null ? null : round2(r.cost - tbCost);
    const varAD = !depr ? null : round2(r.ad - (tbAD || 0));
    const ok = tbCost != null && Math.abs(varCost) < 1 && (!depr || Math.abs(varAD) < 1);
    return { code: r.code, category: accountCategory(r.code), adCode: depr ? adCode : "", regCost: r.cost, tbCost, varCost, regAD: depr ? r.ad : null, tbAD: depr ? tbAD || 0 : null, varAD, ok };
  });
}

/* ---------------- import of existing PMS / IMS records ---------------- */
const norm = h => String(h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
/** Picks the first column whose normalised header matches one of the aliases. */
function pick(row, ...aliases) {
  const keys = Object.keys(row);
  for (const al of aliases) { const k = keys.find(x => norm(x) === norm(al)); if (k !== undefined && String(row[k] ?? "").trim() !== "") return String(row[k]).trim(); }
  return "";
}
/** The account text a row carries ("10405100 Semi-Expendable …", or just the name), shown when it isn't recognised
 *  and used as the key of the administrator's choice in opts.accountMap ({ text: code }). */
const accountText = (code, name) => [String(code || "").replace(/\.0+$/, "").trim(), String(name || "").trim()].filter(Boolean).join(" ");
function resolveAccount(code, name, kind, map) {
  const text = accountText(code, name), key = text || `(blank)${kind}`;
  return { text, key, code: (map && map[key]) || accountByCodeOrName(code, name, kind) };
}
const money = v => round2(Number(String(v || "").replace(/[₱,\s]/g, "")) || 0);
const fundCode = v => { const s = String(v || "").trim(); const f = FUNDS.find(x => x.code.toLowerCase() === s.toLowerCase() || x.name.toLowerCase() === s.toLowerCase()); return f ? f.code : ""; };
function isoDate(v) {
  const s = String(v || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); if (m) return `${m[3]}-${m[1].padStart(2, "0")}-${m[2].padStart(2, "0")}`;
  if (/^\d{5}$/.test(s)) { const d = new Date(Date.UTC(1899, 11, 30) + Number(s) * 864e5); return d.toISOString().slice(0, 10); }
  return "";
}

/**
 * Normalises PMS property rows. Accepts the PMS "Asset Register" CSV export, the PMS seed JSON
 * (seed_assets.json) or the import template. Returns { items, errors } — rows with errors are not imported.
 * opts: { fund (default when the row has none), baselinePeriod (as-of period of the accumulated depreciation) }
 */
export function normalizeAssets(rows, opts) {
  opts = { offices: DEFAULT_OFFICES, ...opts };
  const items = [], errors = [], cip = [];
  rows.forEach((r, i) => {
    const line = i + 2;
    const type = pick(r, "item_type", "Type").toLowerCase(), kind = type.startsWith("semi") || type === "sx" ? "sx" : type ? "ppe" : "";
    const acct = resolveAccount(pick(r, "account_code", "Account Code", "UACS"), pick(r, "account_name", "Category", "Account Name", "Account"), kind, opts.accountMap);
    const accountCode = acct.code;
    const itemType = type.startsWith("semi") || type === "sx" || isSxAccount(accountCode) ? "sx" : "ppe";
    const status = pick(r, "status", "Status").toLowerCase();
    const cost = money(pick(r, "cost", "Cost", "Total Cost", "Amount"));
    const description = pick(r, "description", "Description", "Item");
    const err = [];
    if (!accountCode) err.push(acct.text ? `account "${acct.text}" is not in the chart of accounts` : "no account (Category) in the file");
    if (!description) err.push("no description");
    if (cost < 0) err.push("negative cost"); // ₱0 items come in as they are in PMS (shown in the preview)
    const fund = fundCode(pick(r, "fund", "Fund")) || opts.fund;
    if (!fund) err.push("unknown fund");
    if (err.length) { errors.push({ line, description, problem: err.join(", "), ...(!accountCode ? { accountKey: acct.key, account: acct.text, kind } : {}) }); return; }
    // Older PMS registers kept Construction in Progress as assets: those become CIP projects here,
    // with their cost as one "balance brought forward" billing (PMS keeps CIP in its own section too).
    if (CIP_ACCOUNTS.includes(accountCode)) {
      if (status.match(/retired|disposed/)) return;
      const cipNo = pick(r, "property_id", "Property ID", "CIP No.").replace(/\.0$/, "") || `CIP-${line}`;
      cip.push({ fund, accountCode, cipNo, name: description, location: pick(r, "location", "Location"), contractor: "", contractPeriod: "", projectCost: 0,
        billings: [{ id: `imp${i}`, date: opts.baselinePeriod ? periodEnd(opts.baselinePeriod) : isoDate(pick(r, "date_acquired", "Date Acquired")), ref: "Balance brought forward",
          particulars: "Imported from the PMS register", remarks: "", ...Object.fromEntries(CIP_COST_FIELDS.map(([k]) => [k, 0])), byContract: cost, swaId: null, swaNo: "" }] });
      return;
    }
    const acc = ppeAccount(accountCode);
    const life = Number(pick(r, "useful_life_years", "Useful Life (yrs)", "Useful Life")) || (itemType === "ppe" ? defaultLife(accountCode) : 0);
    const resid = pick(r, "residual_value", "Residual Value");
    const accum = money(pick(r, "accum_depr_baseline", "Accum. Depr.", "Accumulated Depreciation"));
    const depFlag = pick(r, "depreciable");
    items.push({
      fund, itemType, accountCode, propertyNo: pick(r, "property_id", "Property ID", "Property No.", "Property Number", "SEN", "Item No.").replace(/\.0$/, ""),
      description, specs: pick(r, "remarks", "Remarks", "Specifications"), unit: pick(r, "unit", "Unit") || "unit", qty: Number(pick(r, "qty", "Quantity", "Qty")) || 1,
      cost, unitCost: cost, residualValue: itemType === "ppe" ? (resid !== "" ? money(resid) : residualFor(accountCode, cost)) : 0,
      usefulLifeYears: itemType === "ppe" ? life : 0, depreciable: itemType === "ppe" && !!acc?.depreciable && life > 0 && depFlag !== "false",
      dateAcquired: isoDate(pick(r, "date_acquired", "Date Acquired")) || "",
      // PMS has no office column: the standard office is read from Office or, failing that, from Location
      holder: { name: pick(r, "accountable_officer", "Accountable Officer", "Officer"), position: "",
        office: officeFromText(pick(r, "office", "Office", "Dept/Office"), opts.offices) || officeFromText(pick(r, "location", "Location"), opts.offices) },
      location: pick(r, "location", "Location"),
      status: /retired|disposed/.test(status) ? "disposed" : "active",
      disposal: /retired|disposed/.test(status) ? { date: "", reason: "Retired in PMS before the import" } : null,
      depBaseline: itemType === "ppe" && opts.baselinePeriod ? { period: opts.baselinePeriod, amount: accum } : null,
      legacyRef: pick(r, "dv_number", "DV No./Reference", "Reference")
    });
  });
  return { items, errors, cip };
}

/**
 * Normalises the PAR / ICS that PMS still shows as Pending (issued, not yet recorded in its Asset Register).
 * Accepts the PMS backup (firestore-export.json → par_ics), the PMS PAR / ICS "Download CSV" file, or the template.
 * Records PMS shows as Recorded are skipped — their items come in with the property register.
 * opts: { fund (default when the row has none), offices, thresholds }
 * Returns { docs, errors, recorded } — docs: one PAR / ICS with one line each, as PMS keeps them.
 */
export function normalizeParIcs(rows, opts = {}) {
  const docs = [], errors = [];
  let recorded = 0;
  rows.forEach((r, i) => {
    const line = i + 2;
    const status = pick(r, "status", "Status").toLowerCase();
    if (r.recorded === true || String(r.recorded).toLowerCase() === "true" || status === "recorded") { recorded++; return; }
    const type = pick(r, "doc_type", "Type", "Document").toLowerCase(), kind = type.startsWith("par") ? "ppe" : type.startsWith("ics") ? "sx" : "";
    const acct = resolveAccount(pick(r, "account_code", "Account Code", "UACS"), pick(r, "account_name", "Account Name", "Account"), kind, opts.accountMap);
    const accountCode = acct.code;
    const docType = kind === "ppe" ? "par" : kind === "sx" ? "ics" : accountCode ? (isSxAccount(accountCode) ? "ics" : "par") : "";
    const number = pick(r, "number", "Number", "PAR No.", "ICS No.", "PAR/ICS No.");
    const qty = Number(pick(r, "qty", "Qty", "Quantity")) || 1;
    const amount = money(pick(r, "amount", "cost", "Amount", "Total Cost", "Cost"));
    const unitCost = money(pick(r, "unit_cost", "Unit Cost")) || round2(amount / qty);
    const description = pick(r, "description", "Description", "Item");
    const officeText = pick(r, "dept_office", "entity_name", "Dept/Office or Entity", "Dept/Office", "Entity", "Office");
    const fund = fundCode(pick(r, "fund", "Fund")) || opts.fund;
    const date = isoDate(pick(r, "date", "Date Issued", "Date"));
    const err = [];
    if (!docType) err.push("not a PAR or ICS");
    if (!date) err.push("no date issued");
    if (!number) err.push("no number");
    if (!description) err.push("no description");
    if (amount < 0) err.push("negative amount");
    if (!accountCode) err.push(acct.text ? `account "${acct.text}" is not in the chart of accounts` : "no account in the file");
    else if (docType === "par" && isSxAccount(accountCode)) err.push("PAR on a semi-expendable account");
    else if (docType === "ics" && !isSxAccount(accountCode)) err.push("ICS on a PPE account");
    if (!fund) err.push("unknown fund");
    if (err.length) { errors.push({ line, description: number || description, problem: err.join(", "), ...(!accountCode ? { accountKey: acct.key, account: acct.text, kind } : {}) }); return; }
    const detail = Array.isArray(r.detail_lines) ? r.detail_lines.filter(Boolean).join("\n") : pick(r, "Specifications", "Details");
    const name = pick(r, "received_by_name", "Received by", "Received By Name", "End-User", "Accountable Officer");
    const cls = docType === "ics" ? (/^SPLV/i.test(number) ? "low" : /^SPHV/i.test(number) ? "high" : sxClass(unitCost, opts.thresholds)) : null;
    docs.push({
      pmsId: String(r.id || ""), docType, fund, number, sxClass: cls,
      date, dateAcquired: isoDate(pick(r, "date_acquired", "Date Acquired")),
      accountCode, description, specs: detail, qty, unit: pick(r, "unit", "Unit") || "unit", unitCost, amount,
      propertyNo: pick(r, "property_number", "item_no", "Property No./SEN", "Property No.", "Item No.").replace(/\.0$/, ""),
      usefulLife: pick(r, "estimated_useful_life", "Estimated Useful Life", "Useful Life"),
      recipient: { name: name || officeText, position: pick(r, "received_by_position", "Position"), office: officeFromText(officeText, opts.offices) || officeText },
      issuedBy: { name: pick(r, "issued_by_name", "received_from_name", "Issued by"), position: pick(r, "issued_by_position", "received_from_position") },
      noName: !name
    });
  });
  return { docs, errors, recorded };
}

/**
 * Normalises IMS supply balances (the IMS "Inventory Registry" CSV export or the opening-balance
 * template): one line per stock number with quantity and unit cost on hand.
 */
export function normalizeStock(rows, opts) {
  const items = [], errors = [];
  rows.forEach((r, i) => {
    const line = i + 2;
    const stockNo = pick(r, "Stock No.", "stock_no", "Stock Number").toUpperCase();
    const accountCode = accountByCodeOrName(pick(r, "Account Code", "account_code"), pick(r, "Account Name", "account_name"));
    const qty = round2(Number(pick(r, "Balance Qty", "Qty", "Quantity").replace(/,/g, "")) || 0);
    let unitCost = money(pick(r, "Unit Cost", "unit_cost"));
    const value = money(pick(r, "Balance Value", "Total Cost", "Amount"));
    if (!unitCost && value && qty) unitCost = round2(value / qty);
    const fund = fundCode(pick(r, "Fund", "fund")) || opts.fund;
    const description = pick(r, "Description", "description", "Item");
    const err = [];
    if (!stockNo) err.push("no stock no.");
    if (accountCategory(accountCode) !== "cons") err.push("not an inventory account");
    if (!fund) err.push("unknown fund");
    if (err.length) { errors.push({ line, description, problem: err.join(", ") }); return; }
    if (qty <= 0) return; // nothing on hand: nothing to bring over
    items.push({ fund, stockNo, description, unit: pick(r, "Unit", "unit") || "pc", qty, unitCost, accountCode });
  });
  return { items, errors };
}

/* ---------------- Construction in Progress (PMS rules) ---------------- */
export const CIP_ACCOUNTS = ["10710010", "10710020", "10710030"];
export const CIP_COST_FIELDS = [["byContract", "By contract"], ["materials", "Direct materials"], ["labor", "Direct labor"], ["overhead", "Overhead"],
  ["consultancy", "Consultancy"], ["others", "Others"], ["adjustments", "Transfers / adjustments"]];
export const billingTotal = b => round2(CIP_COST_FIELDS.reduce((t, [k]) => t + (Number(b[k]) || 0), 0));
export const cipTotal = (p, asOf = "") => round2((p.billings || []).filter(b => !asOf || String(b.date) <= asOf).reduce((t, b) => t + billingTotal(b), 0));
/** "in_progress", "finished" (construction done, awaiting transfer — a billing marked final, or set by hand) or "completed" (transferred to PPE). */
export function cipStatus(p) {
  if (p.status === "completed") return "completed";
  if (p.statusOverride) return p.statusOverride;
  return (p.billings || []).some(b => /\bfinal\b/i.test(`${b.ref} ${b.particulars} ${b.remarks}`)) ? "finished" : "in_progress";
}
export const CIP_STATUS = { in_progress: "In progress", finished: "Complete — awaiting transfer", completed: "Transferred to PPE" };
/** PMS default: Land Improvements / Infrastructure / Buildings CIP go to the matching "Other …" PPE account. */
export const cipTransferAccount = code => ({ "10710010": "10702990", "10710020": "10703990", "10710030": "10704990" }[String(code)] || "10799990");
/** Still in CIP at the end of `period`: not yet transferred by then. Value = billings dated by then. */
export const cipOpenAt = (p, period) => !(p.status === "completed" && p.completed?.date && periodOf(p.completed.date) <= period);

/**
 * Items already in the registry that a PAR / ICS line's new record may duplicate (e.g. brought over from PMS): same fund
 * and type, and the same Property No. — or the same account with the same description or cost. Best first; `exact`
 * when the Property No. is the same. registered: the items in the registry.
 */
export function registryCandidates(a, registered) {
  const key = v => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const pn = key(a.propertyNo), d = key(a.description);
  return registered.filter(x => x.id !== a.id && x.fund === a.fund && x.itemType === a.itemType && ["active", "returned"].includes(x.status))
    .map(x => {
      const exact = !!pn && key(x.propertyNo) === pn, xd = key(x.description), acct = x.accountCode === a.accountCode;
      const sameDesc = !!d && !!xd && (xd === d || xd.includes(d) || d.includes(xd)), sameCost = Math.abs((Number(x.cost) || 0) - (Number(a.cost) || 0)) < 0.005;
      return { asset: x, exact, ok: exact || (acct && (sameDesc || sameCost)), score: (exact ? 8 : 0) + (sameDesc ? 4 : 0) + (sameCost ? 2 : 0) + (acct ? 1 : 0) };
    })
    .filter(c => c.ok).sort((p, q) => q.score - p.score).slice(0, 15);
}

/**
 * Normalises SWA rows for bulk upload: the template, or the SWA list's CSV download. opts: { fund (when the row has
 * none) }. Returns { swas, errors } — rows with problems, and an SWA No. repeated in the file, are not imported.
 */
export function normalizeSwa(rows, opts) {
  const swas = [], errors = [], seen = new Set();
  rows.forEach((r, i) => {
    const line = i + 2;
    const swaNo = pick(r, "SWA No.", "swa_no", "SWA Number", "SWA");
    const fund = fundCode(pick(r, "Fund", "fund")) || opts.fund;
    const rawDate = pick(r, "Date", "Transaction Date", "date"), date = isoDate(rawDate);
    const pct = pick(r, "Percent", "Accomplishment (%)", "Accomplishment", "percent").replace(/%/g, "");
    const swa = { fund, date, swaNo, cipNo: pick(r, "CIP No.", "cip_no", "CIP Code", "cip_code"), contractor: pick(r, "Contractor", "contractor"),
      cost: money(pick(r, "Cost", "Amount", "cost")), percent: pct === "" ? null : round2(Number(pct) || 0),
      particulars: pick(r, "Particulars", "particulars"), docLink: "", remarks: pick(r, "Remarks", "remarks") };
    const err = [];
    if (!swaNo) err.push("no SWA No.");
    if (!fund) err.push("unknown fund");
    if (!date) err.push(rawDate ? `date "${rawDate}" not recognised` : "no date");
    if (swa.cost < 0) err.push("negative cost");
    if (swaNo && fund && seen.has(`${fund}|${swaNo.toLowerCase()}`)) err.push("SWA No. repeated in the file");
    if (err.length) { errors.push({ line, description: swaNo || swa.contractor, problem: err.join(", ") }); return; }
    seen.add(`${fund}|${swaNo.toLowerCase()}`);
    swas.push(swa);
  });
  return { swas, errors };
}

/* ---------------- History of Repair ---------------- */
export const repairTotal = r => round2((r.parts || []).reduce((t, l) => t + (Number(l.cost) || 0), 0));
/** History of Repair: request → GSO pre-repair inspection → repair (job order) → GSO post-repair inspection (+ WMR) →
 *  Accounting posts → GSO verifies. "submitted" is a repair recorded before the inspections (it continues at step 4). */
export const REPAIR_STATUS = {
  requested: "For pre-repair inspection", preinspected: "Approved for repair", repaired: "For post-repair inspection", submitted: "For post-repair inspection",
  inspected: "For Accounting posting", posted: "Posted — for GSO verification", verified: "Verified", returned: "Returned to End-User"
};
/** Where a returned repair goes back to when it is sent again: the request, or the job order once pre-inspected. */
export const repairStage = r => r?.preInspection?.approved || r?.status === "submitted" || (r?.jobOrderNo && !r?.preInspection) ? "repair" : "request";

/**
 * Normalises PMS Construction in Progress rows: either the PMS bulk-billing format (one billing per row:
 * account_code, cip_code, project_name, location, contractor, date, ref, by_contract, admin_materials,
 * admin_labor, admin_overhead, admin_consultancy, admin_others, transfers_adjustments, remarks) or the
 * PMS "CIP Projects" CSV export (one row per project, its total billed to date). Projects already
 * transferred to PPE are skipped — they come in with the property register.
 * opts: { fund, asOf (date used for a project-total row) }. Returns { projects, errors, skipped }.
 */
export function normalizeCip(rows, opts) {
  const byKey = new Map(), errors = [];
  let skipped = 0;
  rows.forEach((r, i) => {
    const line = i + 2;
    const accountCode = accountByCodeOrName(pick(r, "account_code", "Account Code"), pick(r, "Account Name"));
    const cipNo = pick(r, "cip_code", "CIP No.", "CIP No", "cip_no").replace(/\.0$/, "");
    const name = pick(r, "project_name", "Name of Project", "Project", "name");
    const status = pick(r, "Status", "status").toLowerCase();
    const fund = fundCode(pick(r, "Fund", "fund")) || opts.fund;
    if (/transferred|completed/.test(status)) { skipped++; return; }
    const err = [];
    if (!CIP_ACCOUNTS.includes(accountCode)) err.push("not a Construction in Progress account");
    if (!cipNo) err.push("no CIP No.");
    if (!fund) err.push("unknown fund");
    if (err.length) { errors.push({ line, description: name, problem: err.join(", ") }); return; }
    const key = `${fund}|${cipNo}`;
    if (!byKey.has(key)) byKey.set(key, { fund, accountCode, cipNo, name, location: pick(r, "location", "Location"), contractor: pick(r, "contractor", "Contractor"),
      contractPeriod: pick(r, "Contract Period", "contract_period"), projectCost: money(pick(r, "Project Cost", "project_cost")), billings: [] });
    const p = byKey.get(key);
    if (!p.name && name) p.name = name;
    const total = pick(r, "Total Billed to Date", "Billed to Date");
    const b = total !== ""
      ? { date: opts.asOf, ref: "Balance brought forward", particulars: "Billed to date in PMS", byContract: money(total) }
      : { date: isoDate(pick(r, "date", "Date")) || opts.asOf, ref: pick(r, "ref", "Ref", "Reference"), particulars: name, remarks: pick(r, "remarks", "Remarks"),
          byContract: money(pick(r, "by_contract")), materials: money(pick(r, "admin_materials")), labor: money(pick(r, "admin_labor")), overhead: money(pick(r, "admin_overhead")),
          consultancy: money(pick(r, "admin_consultancy")), others: money(pick(r, "admin_others")), adjustments: money(pick(r, "transfers_adjustments")) };
    if (billingTotal(b) || total === "") p.billings.push({ id: `imp${i}`, ref: "", particulars: "", remarks: "", ...Object.fromEntries(CIP_COST_FIELDS.map(([k]) => [k, b[k] || 0])), ...b, swaId: null, swaNo: "" });
  });
  return { projects: [...byKey.values()], errors, skipped };
}

/* ---------------- depreciation gate (PMS) ---------------- */
/** Before a period is posted, the Trial Balance of the month before must tie out on PPE cost (not accumulated
 *  depreciation, which this posting changes; not semi-expendable or inventory). */
export function costGate(assets, runs, tbList, fund, period, cipProjects = []) {
  const required = addMonths(period, -1);
  const tb = (tbList || []).find(t => t.fund === fund && t.period === required);
  if (!tb) return { ok: false, reason: "no-tb", required, flagged: [] };
  // Construction in Progress isn't depreciated, so its accounts don't hold up posting (they are still reconciled on their own page)
  const rows = reconcile(assets, runs, {}, tb.accounts, fund, required, cipProjects).filter(r => ppeAccount(r.code) && r.regCost && !CIP_ACCOUNTS.includes(String(r.code)));
  const flagged = rows.filter(r => r.tbCost == null || Math.abs(r.varCost) >= 1);
  return { ok: !flagged.length, reason: flagged.length ? "variance" : "", required, flagged };
}

/* ---------------- corrections, revaluation and reclassification (PMS register) ---------------- */
/** The item's cost and date can't change once depreciation has been posted for it — use Revalue instead. */
export const hasPostedDepreciation = (a, runs) => (runs || []).some(r => r.amounts?.[a.id]);
