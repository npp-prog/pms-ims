// Every write the app makes. Multi-document changes run in Firestore transactions so numbering and
// issued quantities stay exact even when several people work at the same time.
import {
  db, doc, collection, setDoc, updateDoc, deleteDoc, addDoc, runTransaction, serverTimestamp, arrayUnion, getDocs, writeBatch, dbError, query, where
} from "./fb.js";
import { S, settings, can, isSuper } from "./state.js";
import { SUPERADMIN_EMAILS, DOC_TYPES, ppeAccount, isSxAccount, fundName, ACCOUNTS_BY_CATEGORY } from "./core/catalog.js";
import { residualFor, defaultLife, checkMovement, movementDocType, movementLabel, isDepreciable, isPeriod, CIP_COST_FIELDS, cipTotal, repairTotal, repairStage, hasPostedDepreciation } from "./core/assets.js";
import { specialGroup } from "./core/cards.js";
import {
  round2, lineAmount, linesTotal, validateAir, NUMBERED_DOCS, numberingFor, seriesKey, formatDocNo, cleanDocNo, validateInspection, checkIssue, sxClass,
  statusAfterIssue, remainingQty, itemKey, buildItemCatalog, ccarLines, ccarTotals, validateCcar
} from "./core/logic.js";

const me = () => ({ uid: S.user.uid, name: S.account?.displayName || S.user.displayName || S.user.email, email: S.user.email });
const stamp = (action, note = "") => ({ at: new Date().toISOString(), uid: S.user.uid, by: me().name, action, ...(note ? { note } : {}) });
const wrap = async fn => { try { return await fn(); } catch (e) { throw new Error(e.userMessage || dbError(e)); } };
const isAdminRole = () => ["admin", "superadmin"].includes(S.account?.role);
const fail = msg => { const e = new Error(msg); e.userMessage = msg; return e; };

export function audit(action, targetType, targetId, details = {}) {
  return addDoc(collection(db, "auditLogs"), { at: serverTimestamp(), uid: S.user.uid, by: me().name, email: S.user.email, action, targetType, targetId, details })
    .catch(e => console.warn("audit:", e.code || e.message));
}

const DOC_LABEL = Object.fromEntries(NUMBERED_DOCS.map(([k, l]) => [k, l.split(" — ")[0]]));
/** Numbers already on documents loaded in this session (they predate the number register below). */
function numberTaken(fund, type, number) {
  const n = number.toLowerCase(), same = x => x.fund === fund && String(x.number ?? x.airNo ?? "").toLowerCase() === n;
  if (type === "air") return S.d.airs.some(a => a.fund === fund && String(a.airNo || "").toLowerCase() === n);
  if (["par", "ics", "ris"].includes(type)) return S.d.docs.some(d => d.docType === type && d.status !== "cancelled" && same(d));
  if (type === "rsmi") return S.d.rsmis.some(x => x.status !== "cancelled" && same(x));
  if (type === "ccar") return (S.d.ccars || []).some(x => x.status !== "cancelled" && same(x));
  return S.d.movements.some(m => m.docType === type && same(m));
}
/**
 * Inside a transaction: is the number's claim free? Free when there is none, or when the document holding it was cancelled
 * (or no longer exists): a cancelled document's number may be used again (the user's rule), the claim then moves.
 */
async function claimFree(tx, claim) {
  const c = await tx.get(claim); if (!c.exists()) return true;
  const path = String(c.data().path || ""); if (!/^[a-zA-Z]+\/[^/]+$/.test(path)) return false;
  const holder = await tx.get(doc(db, path));
  return !holder.exists() || holder.data().status === "cancelled";
}
/**
 * The number for a new document, inside a transaction (reads happen before any write). Automatic numbering takes the
 * next number of its series (starting from the administrator's starting number); manual numbering takes the number typed.
 * Either way the number is claimed in docNumbers/{fund}_{type}_{number}, so it can never be used twice in a fund.
 */
async function readCounter(tx, fund, type, date, cls = "", manual = "") {
  const cfg = numberingFor(S.settings, type);
  let out;
  if (cfg.mode === "manual" || cleanDocNo(manual)) {
    const number = cleanDocNo(manual);
    if (!number) throw fail(`Enter the ${DOC_LABEL[type]}${type === "ics" ? ` (${cls === "low" ? "low value, SPLV" : "high value, SPHV"})` : ""} number — numbering is set to manual.`);
    out = { number };
  } else {
    const { key } = seriesKey(cfg, fund, type, date, cls);
    const ref = doc(db, "counters", key);
    const snap = await tx.get(ref);
    let seq = snap.exists() ? (Number(snap.data().seq) || 0) + 1 : cfg.start;
    // a number already used (e.g. by records brought over from PMS) is skipped: the next free one is taken
    for (let tries = 0; ; tries++) {
      const number = formatDocNo(cfg.format, { date, fund, cls, seq });
      const claim = doc(db, "docNumbers", `${fund}_${type}_${encodeURIComponent(number)}`);
      if (!numberTaken(fund, type, number) && await claimFree(tx, claim)) { out = { ref, seq, number, claim }; break; }
      if (tries >= 400) throw fail(`The next ${DOC_LABEL[type]} numbers are all used. Type the number in the ${DOC_LABEL[type]} No. box, or ask the administrator to set the next number in Settings → Document numbering.`);
      seq += 1;
    }
    return out;
  }
  out.claim = doc(db, "docNumbers", `${fund}_${type}_${encodeURIComponent(out.number)}`);
  if (numberTaken(fund, type, out.number) || !(await claimFree(tx, out.claim)))
    throw fail(`${DOC_LABEL[type]} No. ${out.number} is already used in this fund. Type another number, or leave the box blank to take the next free one.`);
  return out;
}
/** Writes the counter (automatic numbering) and the claim on the number. */
function useNumber(tx, c, docRef, type) {
  if (c.ref) tx.set(c.ref, { seq: c.seq, type, updatedAt: serverTimestamp() });
  tx.set(c.claim, { number: c.number, type, path: docRef.path, by: S.user.uid, at: serverTimestamp() });
}

/* ---------------- AIR (end-user) ---------------- */
function cleanLines(lines) {
  return (lines || []).map(l => ({
    id: l.id, description: String(l.description || "").trim(), specs: String(l.specs || "").trim(), unit: String(l.unit || "").trim(),
    qty: round2(l.qty), unitCost: round2(l.unitCost), amount: lineAmount(l), kind: ["supplies", "services"].includes(l.kind) ? l.kind : "equipment",
    category: l.category || "", accountCode: l.accountCode || "", stockNo: String(l.stockNo || "").trim().toUpperCase(),
    propertyNo: String(l.propertyNo || "").trim(), usefulLife: String(l.usefulLife || "").trim(), issuedQty: 0
  }));
}
function airFields(a) {
  return {
    fund: a.fund, date: a.date, office: String(a.office || "").trim(), supplier: String(a.supplier || "").trim(),
    poNo: String(a.poNo || "").trim(), poDate: a.poDate || "", invNo: String(a.invNo || "").trim(), invDate: a.invDate || "",
    purpose: String(a.purpose || "").trim(), lines: cleanLines(a.lines), total: linesTotal(a.lines)
  };
}

/** What an AIR still lacks before it can go to the GSO: its delivery photo and its invoice (or delivery receipt). */
export function airMissingFiles(id) {
  const labels = new Set((S.d.attachments || []).filter(x => x.target?.type === "air" && x.target?.id === id).map(x => x.label));
  return [...(labels.has("Photo") ? [] : ["photo"]), ...(labels.has("Invoice") || labels.has("Delivery receipt") ? [] : ["invoice"])];
}

/** Saves an AIR as a draft, or submits it to the GSO (the AIR number is assigned on first submission). */
export function saveAir(id, form, submit) {
  return wrap(async () => {
    const fields = airFields(form);
    if (submit) { const errs = validateAir(fields); if (errs.length) throw fail(errs[0]); }
    if (submit) { const miss = id ? airMissingFiles(id) : ["photo", "invoice"]; if (miss.length) throw fail(`Attach the ${miss.join(" and the ")} of the delivery on the AIR's page before submitting it to the GSO.`); }
    const ref = id ? doc(db, "airs", id) : doc(collection(db, "airs"));
    await runTransaction(db, async tx => {
      const cur = id ? await tx.get(ref) : null;
      if (id && !cur.exists()) throw fail("This AIR no longer exists.");
      const old = cur?.data();
      if (old && !["draft", "returned"].includes(old.status)) throw fail("This AIR was already submitted and can no longer be edited.");
      const airNo = old?.airNo || ""; // the GSO gives the AIR its number when approving it
      const history = [...(old?.history || []), stamp(submit ? (old?.status === "returned" ? "Resubmitted to GSO" : "Submitted to GSO") : "Saved as draft")];
      const data = { ...fields, airNo, status: submit ? "submitted" : "draft", history, updatedAt: serverTimestamp(), ...(submit ? { submittedAt: serverTimestamp() } : {}) };
      if (old) tx.update(ref, data);
      else tx.set(ref, { ...data, endUserUid: S.user.uid, endUserName: me().name, endUserEmail: S.user.email, createdAt: serverTimestamp() });
    });
    if (submit) audit("air_submit", "air", ref.id, { fund: fields.fund, total: fields.total });
    return ref.id;
  });
}
export const deleteAir = id => wrap(() => deleteDoc(doc(db, "airs", id)));

/**
 * The GSO edits the whole AIR (the End-User's entries too) while it is with the GSO and nothing of it is posted:
 * submitted for inspection, approved, or (partly / fully) issued. Its status, number and fund stay. Once inspected its items
 * are changed, not added or removed, and keep their classes; once issued, the change is carried in the same save to the
 * PAR / ICS / RIS issued from it (office, supplier, the matching items) and to the property records made from them. An issued
 * item's quantity stays (cancel and re-issue for that), and a new unit cost may not change its class (PPE / semi-expendable,
 * or an ICS's low / high value): cancel and re-issue that document instead.
 */
const liveDocsOfAir = id => S.d.docs.filter(d => (d.airId === id || (d.sources || []).includes(id)) && d.status !== "cancelled");
export function gsoEditRefusal(a) {
  if (!a) return "This AIR no longer exists.";
  if (a.status === "submitted") return "";
  if (!["approved", "issued"].includes(a.status)) return "Only an AIR with the GSO can be edited here.";
  if (a.posting?.posted) return "Accounting has posted this AIR. Ask Accounting to unpost it first.";
  const docs = liveDocsOfAir(a.id);
  const posted = docs.filter(d => d.posting?.posted);
  if (posted.length) return `Accounting has posted ${posted.map(d => `${d.docType.toUpperCase()} ${d.number}`).join(", ")}. Ask Accounting to unpost it first.`;
  if (docs.some(d => d.airId !== a.id)) return "An RIS drawn from the Inventory Registry uses this AIR: it can no longer be edited here.";
  return "";
}
export const gsoCanEditAir = a => !gsoEditRefusal(a);
export function gsoEditAir(id, form) {
  return wrap(async () => {
    const f = airFields(form), th = settings().thresholds;
    const changed = [];
    await runTransaction(db, async tx => {
      const ref = doc(db, "airs", id), snap = await tx.get(ref), old = snap.data();
      const why = gsoEditRefusal(old && { ...old, id }); if (why) throw fail(why);
      // every read first: the documents issued from it and their property records
      const docIds = liveDocsOfAir(id).map(d => d.id);
      const docs = [];
      for (const did of docIds) { const ds = await tx.get(doc(db, "issuances", did)); if (ds.exists() && ds.data().status !== "cancelled") docs.push({ id: did, ...ds.data() }); }
      if (docs.some(d => d.posting?.posted)) throw fail("Accounting has posted a document issued from this AIR. Ask Accounting to unpost it first.");
      const assetIds = docs.flatMap(d => (d.lines || []).map(l => l.assetId).filter(Boolean));
      const assets = new Map();
      for (const aid of assetIds) { const as = await tx.get(doc(db, "assets", aid)); if (as.exists()) assets.set(aid, as.data()); }

      let lines = f.lines;
      if (old.status !== "submitted") {
        if (lines.length !== old.lines.length || lines.some(l => !old.lines.find(o => o.id === l.id))) throw fail("An inspected AIR keeps its items: change them, but do not add or remove any.");
        lines = old.lines.map(o => {
          const l = lines.find(x => x.id === o.id), issued = Number(o.issuedQty) || 0;
          if (issued > 0 && round2(l.qty) !== round2(o.qty)) throw fail(`"${o.description}": ${issued} already issued, so its quantity stays ${o.qty}. To change it, cancel and re-issue its PAR / ICS / RIS.`);
          if (issued > 0 && ["ppe", "sx"].includes(o.category) && round2(l.unitCost) !== round2(o.unitCost)) {
            const now = suggestCat(l.unitCost, th);
            if (now !== o.category) throw fail(`"${o.description}": at ₱${l.unitCost} it would be ${now === "ppe" ? "PPE (PAR)" : "semi-expendable (ICS)"}, not ${o.category === "ppe" ? "PPE" : "semi-expendable"}. Cancel and re-issue its document instead.`);
            for (const d of docs) if (d.docType === "ics" && d.sxClass && (d.lines || []).some(x => x.airLineId === o.id) && sxClass(l.unitCost, th) !== d.sxClass)
              throw fail(`"${o.description}": at ₱${l.unitCost} it would be ${d.sxClass === "low" ? "high" : "low"}-value, not as on ICS ${d.number}. Cancel and re-issue that ICS instead.`);
          }
          // the account: changed only within the item's class (PPE, semi-expendable, supplies)
          const acct = String(l.accountCode || o.accountCode || "");
          if (acct !== o.accountCode && !(ACCOUNTS_BY_CATEGORY[o.category] || []).some(x => x[1] === acct)) throw fail(`"${o.description}": that account is not a ${o.category === "ppe" ? "PPE" : o.category === "sx" ? "semi-expendable" : "supplies"} account.`);
          return { ...o, accountCode: acct, description: l.description, specs: l.specs, unit: l.unit, qty: issued > 0 ? o.qty : l.qty, unitCost: l.unitCost, amount: round2((issued > 0 ? o.qty : l.qty) * l.unitCost),
            stockNo: l.stockNo || o.stockNo || "", ...(issued > 0 ? {} : { issuedQty: 0 }) };
        });
        if (lines.some(l => l.qty < (Number(l.issuedQty) || 0))) throw fail("A quantity cannot be less than what was already issued.");
      }
      const errs = validateAir({ ...f, lines }); if (errs.length) throw fail(errs[0]);
      const note = "Edited by the GSO";
      tx.update(ref, { date: f.date, office: f.office, supplier: f.supplier, poNo: f.poNo, poDate: f.poDate, invNo: f.invNo, invDate: f.invDate, purpose: f.purpose,
        lines, total: linesTotal(lines), history: [...(old.history || []), stamp(note)], updatedAt: serverTimestamp() });
      // carried to the documents issued from it and their property records
      for (const d of docs) {
        let touched = d.office !== f.office || d.supplier !== f.supplier;
        const dl = (d.lines || []).map(x => {
          const l = lines.find(y => y.id === x.airLineId); if (!l) return x;
          const nx = { ...x, description: l.description, specs: l.specs, unit: l.unit, unitCost: l.unitCost, amount: round2(x.qty * l.unitCost), accountCode: l.accountCode || x.accountCode };
          const KEYS = ["description", "specs", "unit", "unitCost", "accountCode"];
          if (KEYS.some(k => nx[k] !== x[k])) touched = true;
          const as = x.assetId && assets.get(x.assetId);
          if (as && KEYS.some(k => nx[k] !== x[k])) {
            const cost = round2(as.qty * l.unitCost), acct = nx.accountCode, newAcct = acct !== as.accountCode;
            // a PPE item on another account: its residual value, and its useful life if it had the old account's
            const ppe = as.itemType === "ppe", life = ppe && newAcct && Number(as.usefulLifeYears) === defaultLife(as.accountCode) ? defaultLife(acct) || as.usefulLifeYears : as.usefulLifeYears;
            tx.update(doc(db, "assets", x.assetId), { description: l.description, specs: l.specs, unit: l.unit, unitCost: l.unitCost, cost,
              ...(newAcct ? { accountCode: acct } : {}),
              ...(ppe ? { residualValue: residualFor(acct, cost) } : {}),
              ...(ppe && newAcct ? { usefulLifeYears: life, depreciable: !!ppeAccount(acct)?.depreciable && life > 0 } : {}),
              history: [...(as.history || []), stamp(`${note} on AIR ${old.airNo}`)], updatedAt: serverTimestamp() });
          }
          return nx;
        });
        if (!touched) continue;
        tx.update(doc(db, "issuances", d.id), { office: d.airId === id ? f.office : d.office, supplier: d.airId === id ? f.supplier : d.supplier, lines: dl, total: linesTotal(dl),
          ...revisionOf(d, `${note} on AIR ${old.airNo}`), history: [...(d.history || []), stamp(`${note} on AIR ${old.airNo} — revised (Rev. ${(Number(d.revision) || 0) + 1})`)], updatedAt: serverTimestamp() });
        changed.push(`${d.docType.toUpperCase()} ${d.number}`);
      }
    });
    audit("air_gso_edit", "air", id, { documents: changed });
    return changed;
  });
}
/**
 * Accounting (or the GSO) changes the accounts of an inspected AIR's items before it is posted, each within its class; the
 * new account goes to the PAR / ICS / RIS issued from it and to their property records (for PPE also the residual value,
 * the useful life when it was the old account's, and whether it depreciates). accounts: { airLineId: accountCode }.
 */
export function changeAirAccounts(id, accounts) {
  return wrap(async () => {
    const changed = [];
    await runTransaction(db, async tx => {
      const ref = doc(db, "airs", id), old = (await tx.get(ref)).data();
      const why = gsoEditRefusal(old && { ...old, id }); if (why) throw fail(why);
      if (old.status === "submitted") throw fail("The GSO classes the items at inspection first.");
      const docs = [];
      for (const did of liveDocsOfAir(id).map(d => d.id)) { const ds = await tx.get(doc(db, "issuances", did)); if (ds.exists() && ds.data().status !== "cancelled") docs.push({ id: did, ...ds.data() }); }
      if (docs.some(d => d.posting?.posted)) throw fail("Accounting has posted a document issued from this AIR. Unpost it first.");
      const assets = new Map();
      for (const aid of docs.flatMap(d => (d.lines || []).map(l => l.assetId).filter(Boolean))) { const as = await tx.get(doc(db, "assets", aid)); if (as.exists()) assets.set(aid, as.data()); }
      const lines = old.lines.map(o => {
        const acct = String(accounts[o.id] || o.accountCode || "");
        if (acct === o.accountCode) return o;
        if (!(ACCOUNTS_BY_CATEGORY[o.category] || []).some(x => x[1] === acct)) throw fail(`"${o.description}": that account is not a ${o.category === "ppe" ? "PPE" : o.category === "sx" ? "semi-expendable" : "supplies"} account.`);
        return { ...o, accountCode: acct };
      });
      const moved = lines.filter((l, i) => l.accountCode !== old.lines[i].accountCode);
      if (!moved.length) throw fail("No account was changed.");
      const note = `Account changed by ${me().name || "Accounting"}: ${moved.map(l => `${l.description} → ${l.accountCode}`).join("; ")}`;
      tx.update(ref, { lines, history: [...(old.history || []), stamp(note)], updatedAt: serverTimestamp() });
      for (const d of docs) {
        let touched = false;
        const dl = (d.lines || []).map(x => {
          const l = moved.find(y => y.id === x.airLineId); if (!l || x.accountCode === l.accountCode) return x;
          touched = true;
          const as = x.assetId && assets.get(x.assetId);
          if (as && as.accountCode !== l.accountCode) {
            const ppe = as.itemType === "ppe", acct = l.accountCode;
            const life = ppe && Number(as.usefulLifeYears) === defaultLife(as.accountCode) ? defaultLife(acct) || as.usefulLifeYears : as.usefulLifeYears;
            tx.update(doc(db, "assets", x.assetId), { accountCode: acct,
              ...(ppe ? { residualValue: residualFor(acct, as.cost), usefulLifeYears: life, depreciable: !!ppeAccount(acct)?.depreciable && life > 0 } : {}),
              history: [...(as.history || []), stamp(`${note.split(":")[0]} on AIR ${old.airNo}: ${as.accountCode} → ${acct}`)], updatedAt: serverTimestamp() });
          }
          return { ...x, accountCode: l.accountCode };
        });
        if (!touched) continue;
        tx.update(doc(db, "issuances", d.id), { lines: dl, ...revisionOf(d, `${note.split(":")[0]} on AIR ${old.airNo}`),
          history: [...(d.history || []), stamp(`${note.split(":")[0]} on AIR ${old.airNo} — revised (Rev. ${(Number(d.revision) || 0) + 1})`)], updatedAt: serverTimestamp() });
        changed.push(`${d.docType.toUpperCase()} ${d.number}`);
      }
    });
    audit("air_accounts", "air", id, { documents: changed });
    return changed;
  });
}
/** A PAR / ICS / RIS changed by an edit of its AIR: the next revision (printed "REVISED — Rev. n"; signed again). */
const revisionOf = (d, why) => ({ revision: (Number(d.revision) || 0) + 1, revisedAt: new Date().toISOString(), revisedBy: me(), revisedWhy: why });
const suggestCat = (cost, th) => (Number(cost) || 0) >= th.capitalization ? "ppe" : "sx";

/* ---------------- AIR (GSO inspection) ---------------- */
export function returnAir(id, remarks) {
  return wrap(async () => {
    await runTransaction(db, async tx => {
      const ref = doc(db, "airs", id); const cur = await tx.get(ref);
      if (cur.data()?.status !== "submitted") throw fail("Only an AIR waiting for inspection can be returned.");
      tx.update(ref, { status: "returned", gsoRemarks: remarks, history: [...(cur.data().history || []), stamp("Returned to end-user", remarks)], updatedAt: serverTimestamp() });
    });
    audit("air_return", "air", id, { remarks });
  });
}

/** Records the inspection and acceptance, the GSO's classification of each line, and approves the AIR. */
export function approveAir(id, insp) {
  let out = {};
  return wrap(async () => {
    await runTransaction(db, async tx => {
      const ref = doc(db, "airs", id); const cur = await tx.get(ref);
      const old = cur.data();
      if (old?.status !== "submitted") throw fail("Only a Delivery Report waiting for inspection can be approved.");
      const lines = old.lines.map(l => {
        const c = insp.lines.find(x => x.id === l.id) || {};
        // the GSO may correct the item as delivered: description, specifications, unit, quantity and unit cost
        const fix = { description: String(c.description ?? l.description).trim(), specs: String(c.specs ?? l.specs ?? "").trim(), unit: String(c.unit ?? l.unit).trim(),
          qty: round2(c.qty ?? l.qty), unitCost: round2(c.unitCost ?? l.unitCost) };
        const non = c.category === "noninv";
        return { ...l, ...fix, amount: round2(fix.qty * fix.unitCost), category: c.category, accountCode: non ? "" : c.accountCode, stockNo: non ? "" : String(c.stockNo || "").trim().toUpperCase(),
          propertyNo: non ? "" : String(c.propertyNo || "").trim(), usefulLife: non ? "" : String(c.usefulLife || "").trim(), issuedQty: 0,
          ...(non ? { component: c.component === "labor" ? "labor" : "goods" } : {}) };
      });
      if (lines.some(l => !l.description || !(l.qty > 0) || l.unitCost < 0)) throw fail("Every item needs a description, a quantity above zero and a unit cost.");
      const changed = lines.filter(l => { const o = old.lines.find(x => x.id === l.id); return o && (o.description !== l.description || Number(o.qty) !== l.qty || Number(o.unitCost) !== l.unitCost || (o.unit || "") !== l.unit || (o.specs || "") !== l.specs); });
      const next = { ...old, lines, inspection: insp.inspection, acceptance: insp.acceptance };
      const errs = validateInspection(next);
      if (errs.length) throw fail(errs[0]);
      // inventoriable items (PPE, Semi-Expendable, supplies) stay on the AIR; the GSO's non-inventoriable ones go to a CAR
      const inv = lines.filter(l => l.category !== "noninv"), non = lines.filter(l => l.category === "noninv");
      // numbers first (all reads before any write): the AIR No. for the inventoriable items, the CAR No. for the rest
      let airNo = old.airNo || "", ca = null, cc = null;
      // the fund: as encoded, or as the GSO sets it at inspection (the AIR and the CAR are numbered in it)
      const fund = !old.airNo && insp.fund ? insp.fund : old.fund;
      const airDate = insp.airDate || old.airDate || old.date;
      if (inv.length && !airNo) { ca = await readCounter(tx, fund, "air", airDate, "", insp.airNo); airNo = ca.number; }
      const cref = non.length ? doc(collection(db, "ccars")) : null;
      if (non.length) cc = await readCounter(tx, fund, "ccar", insp.inspection.dateInspected || old.date, "", insp.ccarNo);
      if (ca) useNumber(tx, ca, ref, "air");
      if (cc) {
        useNumber(tx, cc, cref, "ccar");
        const clines = ccarLines(non.map(l => ({ id: l.id, component: l.component, description: l.description, specs: l.specs, unit: l.unit, qty: l.qty, unitCost: l.unitCost })));
        tx.set(cref, {
          fund, number: cc.number, date: insp.inspection.dateInspected || old.date, office: old.office, supplier: old.supplier, poNo: old.poNo || "", poDate: old.poDate || "",
          invNo: old.invNo || "", invDate: old.invDate || "", purpose: old.purpose || "", lines: clines, ...ccarTotals(clines),
          verification: { date: insp.inspection.dateInspected, ok: !!insp.inspection.inspectedOk, name: insp.inspection.inspectorName || "", position: "General Services Officer" },
          acceptance: { date: insp.acceptance.dateReceived, status: insp.acceptance.status || "complete", partialNote: insp.acceptance.partialNote || "" },
          receipt: { date: insp.acceptance.dateReceived, ok: true, name: old.endUserName || "", designation: old.office || "" },
          fromAirId: id, fromAirNo: airNo, endUserUid: old.endUserUid || "", endUserName: old.endUserName || "", status: "accepted", posting: { posted: false }, encodedBy: me(),
          history: [stamp(`Non-inventoriable items of the Delivery Report${airNo ? ` (AIR ${airNo})` : ""}, as found by the GSO at inspection`)], createdAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
      }
      // the shared item list, so the next delivery with the same item gets its Item No. as it is typed
      const at = insp.acceptance?.dateReceived || old.date || "";
      for (const l of inv) if (itemKey(l.description)) tx.set(doc(db, "items", itemDocId(l.description)), itemEntry(l, at));
      const hist = [stamp(inv.length ? (old.airNo ? "Inspected and approved by GSO" : `Inspected and approved by GSO — AIR No. ${airNo}`) : "Inspected by GSO — nothing inventoriable", insp.remarks || "")];
      if (cc) hist.push(stamp(`${non.length} non-inventoriable item${non.length === 1 ? "" : "s"} accepted on CAR ${cc.number}`));
      if (changed.length) hist.unshift(stamp(`Items corrected by the GSO: ${changed.map(l => l.description).join("; ")}`));
      if (fund !== old.fund) hist.push(stamp(`Fund set by the GSO at inspection: ${fundName(old.fund)} → ${fundName(fund)}`));
      tx.update(ref, { ...(fund !== old.fund ? { fund } : {}), airNo, ...(inv.length ? { airDate } : {}), lines: inv.length ? inv : lines, total: linesTotal(inv.length ? inv : lines), inspection: insp.inspection, acceptance: insp.acceptance, gsoRemarks: insp.remarks || "",
        status: inv.length ? "approved" : "ccar", ...(cc ? { ccarId: cref.id, ccarNo: cc.number } : {}),
        approvedBy: me(), approvedAt: serverTimestamp(), history: [...(old.history || []), ...hist], updatedAt: serverTimestamp() });
      out = { airNo: inv.length ? airNo : "", ccarNo: cc?.number || "", ccarId: cref?.id || "" };
    });
    audit("air_approve", "air", id, out);
    return out;
  });
}

/* ---------------- PAR / ICS / RIS (GSO issuance) ---------------- */
/**
 * Issues documents from an approved AIR. ICS lines are split by value class (SPLV / SPHV numbering).
 * header: { date, recipient:{uid,name,position,office}, issuedBy:{name,position}, purpose, approvedBy:{name,position}, lineInfo:{[lineId]:{propertyNo,usefulLife}} }
 * Returns the issued document numbers.
 */
export function issueDocs(airId, docType, picks, header) {
  return wrap(async () => {
    if (!header.date) throw fail("Enter the date issued.");
    if (!String(header.recipient?.name || "").trim()) throw fail(docType === "ris" ? "Enter who requested / received the items." : "Enter the end-user receiving the property.");
    const th = settings().thresholds;
    const issued = [];
    await runTransaction(db, async tx => {
      const airRef = doc(db, "airs", airId); const snap = await tx.get(airRef);
      if (!snap.exists()) throw fail("This AIR no longer exists.");
      const air = { id: airId, ...snap.data() };
      const { errors, lines } = checkIssue(air, docType, picks);
      if (errors.length) throw fail(errors[0]);
      const groups = new Map();
      for (const l of lines) { const k = docType === "ics" ? sxClass(l.unitCost, th) : ""; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(l); }
      const counters = [];
      const docDate = header.docDate || header.date;
      for (const k of groups.keys()) counters.push(await readCounter(tx, air.fund, docType, docDate, k, header.numbers?.[k || "main"]));
      if (counters.length > 1 && counters[0].number === counters[1].number) throw fail("The low- and high-value ICS need different numbers.");
      [...groups.entries()].forEach(([cls, gl], i) => {
        const c = counters[i];
        const ref = doc(collection(db, "issuances"));
        useNumber(tx, c, ref, docType);
        const docLines = gl.map(l => {
          const info = header.lineInfo?.[l.id] || {};
          const assetRef = docType === "ris" ? null : doc(collection(db, "assets"));
          return { ...(assetRef ? { assetId: assetRef.id, assetRef } : {}), airLineId: l.id, description: l.description, specs: l.specs || "", unit: l.unit, qty: l.issueQty, unitCost: l.unitCost,
            amount: round2(l.issueQty * l.unitCost), accountCode: l.accountCode, stockNo: l.stockNo || "",
            propertyNo: String(info.propertyNo ?? l.propertyNo ?? "").trim(), usefulLife: String(info.usefulLife ?? l.usefulLife ?? "").trim(), qtyRequested: Number(info.qtyRequested) || l.issueQty,
            remarks: String(info.remarks || "").trim() };
        });
        // PAR / ICS lines become property records (one per line) in the same transaction.
        for (const dl of docLines) {
          if (!dl.assetRef) continue;
          const ppe = docType === "par", amount = dl.amount;
          const life = ppe ? (Number(String(dl.usefulLife).replace(/[^\d.]/g, "")) || defaultLife(dl.accountCode)) : 0;
          tx.set(dl.assetRef, {
            fund: air.fund, itemType: ppe ? "ppe" : "sx", accountCode: dl.accountCode, propertyNo: dl.propertyNo, description: dl.description, specs: dl.specs,
            unit: dl.unit, qty: dl.qty, unitCost: dl.unitCost, cost: amount, residualValue: ppe ? residualFor(dl.accountCode, amount) : 0,
            usefulLifeYears: life, estimatedLife: ppe ? "" : dl.usefulLife, depreciable: ppe && !!ppeAccount(dl.accountCode)?.depreciable && life > 0,
            dateAcquired: air.acceptance?.dateReceived || header.date,
            holder: { name: header.recipient.name, position: header.recipient.position || "", office: header.recipient.office || "" },
            custodianUid: header.recipient.uid || "", location: header.recipient.office || "", status: "active", condition: "Serviceable",
            source: { kind: docType, docId: ref.id, number: c.number, airId, airNo: air.airNo }, depBaseline: null, disposal: null,
            history: [stamp(`${docType.toUpperCase()} ${c.number} issued to ${header.recipient.name}`)], createdAt: serverTimestamp(), updatedAt: serverTimestamp()
          });
          delete dl.assetRef;
        }
        tx.set(ref, {
          docType, number: c.number, fund: air.fund, date: docDate, ...(docDate !== header.date ? { issuedOn: header.date } : {}), sxClass: cls || null,
          airId, airNo: air.airNo, endUserUid: air.endUserUid, office: air.office, supplier: air.supplier,
          recipient: header.recipient, issuedBy: header.issuedBy || {}, approvedBy: header.approvedBy || {}, purpose: header.purpose || "",
          lines: docLines, total: linesTotal(docLines), status: "issued",
          posting: { posted: false }, createdBy: me(), createdAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
        issued.push({ id: ref.id, number: c.number });
      });
      const newLines = air.lines.map(l => { const p = lines.find(x => x.id === l.id); return p ? { ...l, issuedQty: round2((Number(l.issuedQty) || 0) + p.issueQty) } : l; });
      tx.update(airRef, { lines: newLines, status: statusAfterIssue(newLines),
        history: [...(air.history || []), stamp(`${DOC_TYPES[docType].short} ${issued.map(x => x.number).join(", ")} issued`)], updatedAt: serverTimestamp() });
    });
    issued.forEach(x => audit(`${docType}_issue`, "issuance", x.id, { number: x.number, airId }));
    return issued;
  });
}

/**
 * RIS from the Inventory Registry: supplies on hand, by Stock No. Each quantity is drawn from the posted AIRs that still
 * hold that stock number, oldest delivery first, so one RIS may draw from several AIRs (its lines say which).
 * picks: [{ stockNo, qty, qtyRequested }]
 */
export function issueRisFromStock(fund, picks, header) {
  return wrap(async () => {
    if (!header.date) throw fail("Enter the date issued.");
    if (!String(header.recipient?.name || "").trim()) throw fail("Enter who requested / received the items.");
    picks = (picks || []).map(p => ({ ...p, stockNo: String(p.stockNo || "").trim().toUpperCase(), qty: Number(p.qty) || 0 })).filter(p => p.qty > 0);
    if (!picks.length) throw fail("Enter the quantity to issue for at least one item.");
    const key = l => String(l.stockNo || "").trim().toUpperCase();
    const wanted = new Set(picks.map(p => p.stockNo));
    picks.forEach(p => { p.airId = String(p.airId || ""); });
    const ids = S.d.airs.filter(a => a.fund === fund && ["approved", "issued"].includes(a.status) && a.posting?.posted
      && (a.lines || []).some(l => l.category === "cons" && wanted.has(key(l))))
      .sort((x, y) => String(x.acceptance?.dateReceived || x.date).localeCompare(String(y.acceptance?.dateReceived || y.date))).map(a => a.id);
    let out = null;
    await runTransaction(db, async tx => {
      const airs = new Map();
      for (const id of ids) { const snap = await tx.get(doc(db, "airs", id)); if (snap.exists()) airs.set(id, snap.data()); }
      const lines = [], take = new Map();
      for (const p of picks) {
        let need = p.qty, first = true;
        // from the AIR the GSO chose (its issued price), or the oldest delivery first
        for (const id of p.airId ? [p.airId] : ids) {
          const a = airs.get(id); if (!a?.posting?.posted || !["approved", "issued"].includes(a.status)) continue;
          for (const l of a.lines) {
            if (need <= 0) break;
            if (l.category !== "cons" || key(l) !== p.stockNo) continue;
            const q = round2(Math.min(remainingQty(l), need)); if (q <= 0) continue;
            lines.push({ airId: id, airNo: a.airNo, airLineId: l.id, description: l.description, specs: l.specs || "", unit: l.unit, qty: q, unitCost: l.unitCost,
              amount: round2(q * l.unitCost), accountCode: l.accountCode, stockNo: l.stockNo, propertyNo: "", usefulLife: "", qtyRequested: first ? Number(p.qtyRequested) || p.qty : 0,
              remarks: first ? String(p.remarks || "").trim() : "" });
            if (!take.has(id)) take.set(id, new Map());
            take.get(id).set(l.id, round2((take.get(id).get(l.id) || 0) + q));
            need = round2(need - q); first = false;
          }
        }
        if (need > 0) throw fail(`Only ${round2(p.qty - need)} of ${p.stockNo} are available.`);
      }
      const docDate = header.docDate || header.date;
      const c = await readCounter(tx, fund, "ris", docDate, "", header.numbers?.main);
      const primaryId = lines[0].airId, primary = airs.get(primaryId), ref = doc(collection(db, "issuances"));
      useNumber(tx, c, ref, "ris");
      tx.set(ref, {
        docType: "ris", number: c.number, fund, date: docDate, ...(docDate !== header.date ? { issuedOn: header.date } : {}), sxClass: null, airId: primaryId, airNo: primary.airNo, sources: [...take.keys()], fromRegistry: true,
        endUserUid: primary.endUserUid, office: header.recipient.office || "", supplier: "", recipient: header.recipient, issuedBy: header.issuedBy || {}, approvedBy: header.approvedBy || {},
        purpose: header.purpose || "", lines, total: linesTotal(lines), status: "issued", posting: { posted: false }, createdBy: me(), createdAt: serverTimestamp(), updatedAt: serverTimestamp()
      });
      for (const [id, byLine] of take) {
        const a = airs.get(id), newLines = a.lines.map(l => byLine.has(l.id) ? { ...l, issuedQty: round2((Number(l.issuedQty) || 0) + byLine.get(l.id)) } : l);
        tx.update(doc(db, "airs", id), { lines: newLines, status: statusAfterIssue(newLines), history: [...(a.history || []), stamp(`RIS ${c.number} issued from the Inventory Registry`)], updatedAt: serverTimestamp() });
      }
      out = { id: ref.id, number: c.number };
    });
    audit("ris_issue_registry", "issuance", out.id, { number: out.number });
    return out;
  });
}

/** Cancels an unposted PAR/ICS/RIS and returns its quantities to the AIR so they can be issued again. */
/** The claim on a document's number, when it is this document's (to release it when the document is cancelled). */
async function ownClaim(tx, d, ref) {
  const claim = doc(db, "docNumbers", `${d.fund}_${d.docType}_${encodeURIComponent(d.number)}`), c = await tx.get(claim);
  return c.exists() && c.data().path === ref.path ? claim : null;
}
export function cancelDoc(docId, reason) {
  return wrap(async () => {
    await runTransaction(db, async tx => {
      const ref = doc(db, "issuances", docId); const snap = await tx.get(ref);
      const d = snap.data();
      if (!d || d.status === "cancelled") throw fail("This document is already cancelled.");
      if (d.posting?.posted) throw fail("Accounting has already posted this document. Ask Accounting to unpost it first.");
      if (d.origin === "register") {
        // PAR / ICS for register items: the items stay in the register, only the link to this document goes
        const snaps = [];
        for (const l of d.lines) snaps.push(await tx.get(doc(db, "assets", l.assetId)));
        const regClaim = await ownClaim(tx, d, ref);
        tx.update(ref, { status: "cancelled", cancel: { reason, by: me(), at: new Date().toISOString() }, updatedAt: serverTimestamp() });
        snaps.forEach(x => { if (x.exists() && x.data().parIcs?.docId === docId) tx.update(x.ref, { parIcs: null, history: [...(x.data().history || []), stamp(`${d.docType.toUpperCase()} ${d.number} cancelled`, reason)], updatedAt: serverTimestamp() }); });
        if (regClaim) tx.delete(regClaim); // the number can be used again
        return;
      }
      if (d.origin === "pms") {
        // brought over from PMS without an AIR: the document and its (not yet registered) property are cancelled
        const snaps = [];
        for (const l of d.lines) if (l.assetId) snaps.push(await tx.get(doc(db, "assets", l.assetId)));
        if (snaps.some(x => x.exists() && x.data().status !== "active")) throw fail("Some of this property was already transferred, returned or disposed. Reverse those first.");
        const pmsClaim = await ownClaim(tx, d, ref);
        tx.update(ref, { status: "cancelled", cancel: { reason, by: me(), at: new Date().toISOString() }, updatedAt: serverTimestamp() });
        snaps.forEach(x => { if (x.exists()) tx.update(x.ref, { status: "cancelled", history: [...(x.data().history || []), stamp(`${d.docType.toUpperCase()} ${d.number} cancelled`, reason)], updatedAt: serverTimestamp() }); });
        if (pmsClaim) tx.delete(pmsClaim); // the number can be used again
        return;
      }
      // the quantities go back to each AIR the document drew from (an RIS from the Inventory Registry may draw from several)
      const srcIds = [...new Set(d.lines.map(l => l.airId || d.airId))];
      const srcs = [];
      for (const id of srcIds) { const x = await tx.get(doc(db, "airs", id)); if (x.exists()) srcs.push(x); }
      const assetRefs = d.lines.filter(l => l.assetId).map(l => doc(db, "assets", l.assetId));
      const assets = [];
      for (const r of assetRefs) assets.push(await tx.get(r));
      if (assets.some(x => x.exists() && (x.data().status !== "active" || movedSince(x.id))))
        throw fail("Some of this property was already transferred, returned or disposed. Reverse those first.");
      const claim = doc(db, "docNumbers", `${d.fund}_${d.docType}_${encodeURIComponent(d.number)}`), hadClaim = (await tx.get(claim)).exists();
      tx.update(ref, { status: "cancelled", cancel: { reason, by: me(), at: new Date().toISOString() }, updatedAt: serverTimestamp() });
      if (hadClaim) tx.delete(claim); // the number can be used again
      assets.forEach(x => { if (x.exists()) tx.update(x.ref, { status: "cancelled", history: [...(x.data().history || []), stamp(`${d.docType.toUpperCase()} ${d.number} cancelled`, reason)], updatedAt: serverTimestamp() }); });
      for (const x of srcs) {
        const air = x.data();
        const lines = air.lines.map(l => { const back = d.lines.filter(y => (y.airId || d.airId) === x.id && y.airLineId === l.id).reduce((t, y) => t + y.qty, 0); return back ? { ...l, issuedQty: Math.max(0, round2((Number(l.issuedQty) || 0) - back)) } : l; });
        tx.update(x.ref, { lines, status: statusAfterIssue(lines), history: [...(air.history || []), stamp(`${DOC_TYPES[d.docType].short} ${d.number} cancelled`, reason)], updatedAt: serverTimestamp() });
      }
    });
    audit("issuance_cancel", "issuance", docId, { reason });
  });
}

/* ---------------- renumbering (2026, the changeover year) ---------------- */
/**
 * The GSO changes the number of an AIR or a PAR / ICS / RIS dated 2026. The new number is claimed (it must be free in
 * the fund), the old one released, and the copies follow: an AIR's number on its PAR / ICS / RIS and their items, a
 * PAR / ICS number on its items.
 */
export function renumber(kind, id, newNumber, reason = "") {
  return wrap(async () => {
    const number = cleanDocNo(newNumber);
    if (!number) throw fail("Enter the new number.");
    let label = "";
    await runTransaction(db, async tx => {
      const ref = doc(db, kind === "air" ? "airs" : kind === "ccar" ? "ccars" : kind === "movement" ? "movements" : "issuances", id), snap = await tx.get(ref);
      const d = snap.data(); if (!d) throw fail("This document no longer exists.");
      const type = kind === "air" ? "air" : kind === "ccar" ? "ccar" : d.docType, old = kind === "air" ? d.airNo : d.number;
      label = kind === "air" ? "AIR" : DOC_LABEL[type];
      if (!String(d.date || "").startsWith("2026-")) throw fail("Only documents dated 2026 can be renumbered.");
      if (kind === "air" && !old) throw fail("This AIR has no number yet — the GSO gives it on approval.");
      if (d.status === "cancelled") throw fail("A cancelled document keeps its number.");
      if (number === old) throw fail("That is already its number.");
      const claim = doc(db, "docNumbers", `${d.fund}_${type}_${encodeURIComponent(number)}`), oldClaim = doc(db, "docNumbers", `${d.fund}_${type}_${encodeURIComponent(old)}`);
      if (numberTaken(d.fund, type, number) || !(await claimFree(tx, claim))) throw fail(`${label} No. ${number} is already used in this fund.`);
      const hadOld = (await tx.get(oldClaim)).exists();
      // what follows the number
      const docs = kind === "air" ? S.d.docs.filter(x => x.airId === id) : [];
      const assetIds = kind === "air" ? S.d.assets.filter(a => a.source?.airId === id).map(a => a.id) : ["ccar", "movement"].includes(kind) ? [] : (d.lines || []).map(l => l.assetId).filter(Boolean);
      // a CAR's Delivery Report keeps its copy of the CAR No.
      const carAir = kind === "ccar" && d.fromAirId ? await tx.get(doc(db, "airs", d.fromAirId)) : null;
      const assets = [];
      for (const aid of assetIds) { const x = await tx.get(doc(db, "assets", aid)); if (x.exists()) assets.push(x); }
      const note = `${label} No. ${old} → ${number}`;
      tx.set(claim, { number, type, path: ref.path, by: S.user.uid, at: serverTimestamp() });
      if (kind === "air") tx.update(ref, { airNo: number, history: [...(d.history || []), stamp(`AIR renumbered: ${old} → ${number}`, reason)], updatedAt: serverTimestamp() });
      else tx.update(ref, { number, renumbered: [...(d.renumbered || []), { from: old, to: number, reason, by: me(), at: new Date().toISOString() }], updatedAt: serverTimestamp() });
      if (carAir?.exists() && carAir.data().ccarId === id) tx.update(carAir.ref, { ccarNo: number, updatedAt: serverTimestamp() });
      if (hadOld) tx.delete(oldClaim);
      for (const x of docs) tx.update(doc(db, "issuances", x.id), { airNo: number, updatedAt: serverTimestamp() });
      for (const x of assets) {
        const a = x.data(), source = kind === "air" ? { ...a.source, airNo: number } : { ...a.source, number };
        tx.update(x.ref, { source, history: [...(a.history || []), stamp(`Renumbered: ${note}`, reason)], updatedAt: serverTimestamp() });
      }
    });
    audit("renumber", kind === "air" ? "air" : kind === "ccar" ? "ccar" : kind === "movement" ? "movement" : "issuance", id, { to: number, reason });
    return number;
  });
}

/**
 * The GSO cancels an approved AIR: only while nothing was issued from it (or all of it was cancelled) and Accounting has
 * not posted it. Its number stays with it. A CAR made from the same Delivery Report is not affected.
 */
/**
 * The GSO moves an approved AIR to another fund — while nothing issued from it is still live and Accounting has not posted
 * it. Its AIR No. moves too: claimed in the new fund, released in the old one.
 */
export function changeAirFund(id, fund) {
  return wrap(async () => {
    await runTransaction(db, async tx => {
      const ref = doc(db, "airs", id), a = (await tx.get(ref)).data();
      if (!a || !["approved", "issued"].includes(a.status)) throw fail("Only an approved AIR can move to another fund.");
      if (fund === a.fund) throw fail("The AIR is already in that fund.");
      if (a.posting?.posted) throw fail("Accounting has posted this AIR. Ask Accounting to unpost it first.");
      const live = S.d.docs.filter(d => (d.airId === id || (d.sources || []).includes(id)) && d.status !== "cancelled");
      const posted = live.find(d => d.posting?.posted);
      if (posted) throw fail(`${posted.docType.toUpperCase()} ${posted.number} is posted. Ask Accounting to unpost it first.`);
      const shared = live.find(d => (d.sources || []).some(x => x !== id) || (d.lines || []).some(l => l.airId && l.airId !== id));
      if (shared) throw fail(`${shared.docType.toUpperCase()} ${shared.number} also draws on other AIRs. Cancel it first, then move the AIR.`);
      // every number moves with its document: claimed in the new fund, released in the old one
      const moves = [{ type: "air", number: a.airNo, path: ref.path }, ...live.map(d => ({ type: d.docType, number: d.number, path: `issuances/${d.id}` }))];
      const claims = [];
      for (const m of moves) {
        const claim = doc(db, "docNumbers", `${fund}_${m.type}_${encodeURIComponent(m.number)}`), oldClaim = doc(db, "docNumbers", `${a.fund}_${m.type}_${encodeURIComponent(m.number)}`);
        if ((await tx.get(claim)).exists() || numberTaken(fund, m.type, m.number))
          throw fail(`${m.type.toUpperCase()} No. ${m.number} is already used in the ${fundName(fund)}. Change that number first, then move the AIR.`);
        claims.push({ ...m, claim, oldClaim, hadOld: (await tx.get(oldClaim)).exists() });
      }
      const assets = [];
      for (const d of live) for (const l of d.lines || []) if (l.assetId) { const x = await tx.get(doc(db, "assets", l.assetId)); if (x.exists()) assets.push(x); }
      for (const c of claims) { tx.set(c.claim, { number: c.number, type: c.type, path: c.path, by: S.user.uid, at: serverTimestamp() }); if (c.hadOld) tx.delete(c.oldClaim); }
      const note = `Moved by the GSO from the ${fundName(a.fund)} to the ${fundName(fund)}`;
      tx.update(ref, { fund, history: [...(a.history || []), stamp(note)], updatedAt: serverTimestamp() });
      for (const d of live) tx.update(doc(db, "issuances", d.id), { fund, updatedAt: serverTimestamp() });
      for (const x of assets) tx.update(x.ref, { fund, history: [...(x.data().history || []), stamp(note)], updatedAt: serverTimestamp() });
    });
    audit("air_fund", "air", id, { fund });
  });
}
/** The GSO corrects an approved AIR nothing has been issued from (and Accounting has not posted): its AIR date and items. */
export function correctAir(id, f) {
  return wrap(async () => {
    await runTransaction(db, async tx => {
      const ref = doc(db, "airs", id), a = (await tx.get(ref)).data();
      if (!a || a.status !== "approved") throw fail("Only an approved AIR can be corrected here.");
      if (a.posting?.posted) throw fail("Accounting has posted this AIR. Ask Accounting to unpost it first.");
      if (S.d.docs.some(d => (d.airId === id || (d.sources || []).includes(id)) && d.status !== "cancelled")) throw fail("Cancel the documents issued from this AIR first.");
      const lines = a.lines.map(l => {
        const c = (f.lines || []).find(x => x.id === l.id) || {};
        const qtyN = round2(c.qty ?? l.qty), cost = round2(c.unitCost ?? l.unitCost);
        return { ...l, description: String(c.description ?? l.description).trim(), unit: String(c.unit ?? l.unit).trim(), qty: qtyN, unitCost: cost, amount: round2(qtyN * cost), issuedQty: 0 };
      });
      if (lines.some(l => !l.description || !(l.qty > 0) || l.unitCost < 0)) throw fail("Every item needs a description, a quantity above zero and a unit cost.");
      if (!f.airDate) throw fail("Enter the AIR date.");
      tx.update(ref, { lines, total: linesTotal(lines), airDate: f.airDate,
        history: [...(a.history || []), stamp("AIR corrected by the GSO", String(f.reason || "").trim())], updatedAt: serverTimestamp() });
    });
    audit("air_correct", "air", id, {});
  });
}
/** An administrator sets the reference shown on the item's Property / Ledger Card (blank: back to the automatic one). */
export function setCardReference(id, ref) {
  return wrap(async () => {
    const text = String(ref || "").trim();
    await updateDoc(doc(db, "assets", id), { cardRef: text,
      history: arrayUnion(stamp(text ? `Card reference set: ${text}` : "Card reference back to the automatic one")), updatedAt: serverTimestamp() });
    audit("asset_card_ref", "asset", id, { ref: text });
  });
}
export function cancelAir(id, reason) {
  return wrap(async () => {
    if (!String(reason || "").trim()) throw fail("Enter the reason for cancelling.");
    await runTransaction(db, async tx => {
      const ref = doc(db, "airs", id), a = (await tx.get(ref)).data();
      if (!a || a.status !== "approved") throw fail("Only an approved AIR with nothing issued from it can be cancelled.");
      if (a.posting?.posted) throw fail("Accounting has posted this AIR. Ask Accounting to unpost it first.");
      const live = S.d.docs.filter(d => d.airId === id && d.status !== "cancelled");
      if (live.length) throw fail(`Cancel the documents issued from this AIR first: ${live.map(d => `${d.docType.toUpperCase()} ${d.number}`).join(", ")}.`);
      tx.update(ref, { status: "cancelled", cancel: { reason: String(reason).trim(), by: me(), at: new Date().toISOString() },
        history: [...(a.history || []), stamp("AIR cancelled by the GSO", String(reason).trim())], updatedAt: serverTimestamp() });
    });
    audit("air_cancel", "air", id, { reason });
  });
}

/** What stops the GSO cancelling an AIR together with every PAR / ICS / RIS issued from it (an AIR made in error):
 *  anything Accounting posted (they unpost it first) and property that has moved since (reversed first). Empty = can go. */
/** Property moved since it was issued: on a transfer, return or disposal not cancelled, or a part of it split off. */
const movedSince = assetId => S.d.movements.some(o => o.status !== "cancelled" && (o.lines || []).some(l => l.assetId === assetId))
  || S.d.assets.some(c => c.splitFrom === assetId && c.status !== "cancelled");

export function airCancelBlockers(id) {
  const a = S.d.airs.find(x => x.id === id), out = [];
  if (!a || !["approved", "issued"].includes(a.status)) return ["Only an inspected AIR (For Issuance or Fully Issued) can be cancelled."];
  if (a.posting?.posted) out.push(`Accounting has posted the receipt of AIR ${a.airNo} (${a.posting.ref || "JEV"}): ask Accounting to unpost it.`);
  for (const d of S.d.docs.filter(d => (d.airId === id || (d.sources || []).includes(id)) && d.status !== "cancelled")) {
    const label = `${d.docType.toUpperCase()} ${d.number}`;
    if (d.posting?.posted) out.push(d.docType === "ris" ? `${label} is posted with its RSMI: ask Accounting to unpost the RSMI (Reports → RSMI).` : `${label} is posted by Accounting (${d.posting.ref || "JEV"}): ask Accounting to unpost it.`);
    const moved = d.lines.filter(l => l.assetId).map(l => S.d.assets.find(x => x.id === l.assetId))
      .filter(x => x && (x.status !== "active" || movedSince(x.id)));
    if (moved.length) {
      const mvs = [...new Set(S.d.movements.filter(o => o.status !== "cancelled" && (o.lines || []).some(l => moved.some(x => x.id === l.assetId || S.d.assets.some(c => c.splitFrom === x.id && c.id === l.assetId))))
        .map(o => movementLabel(o)))];
      out.push(`${label}: ${moved.map(x => x.propertyNo || x.description).join(", ")} ${moved.length === 1 ? "was" : "were"} moved since${mvs.length ? ` on ${mvs.join(", ")}` : ""}: cancel ${mvs.length === 1 ? "it" : "those"} first (open ${mvs.length === 1 ? "it" : "each"}, More → Cancel), latest first.`);
    }
  }
  return out;
}

/** The GSO cancels an AIR made in error together with everything issued from it: each PAR / ICS / RIS is cancelled as on
 *  its own page (its property records cancelled, its number free again), then the AIR. Refused while anything is posted
 *  or property has moved (airCancelBlockers); a stop partway is safe to run again (the cancelled ones are skipped). */
export async function cancelAirAll(id, reason) {
  reason = String(reason || "").trim();
  if (!reason) throw new Error("Enter the reason for cancelling.");
  const blockers = airCancelBlockers(id);
  if (blockers.length) throw new Error(blockers.join(" "));
  const live = S.d.docs.filter(d => (d.airId === id || (d.sources || []).includes(id)) && d.status !== "cancelled");
  for (const d of live) await cancelDoc(d.id, `${reason} (AIR cancelled with its documents)`);
  // the AIR's own cancel reads the documents from the live lists: wait (briefly) for the cancellations to arrive
  for (let i = 0; i < 30 && S.d.docs.some(d => live.some(x => x.id === d.id) && d.status !== "cancelled"); i++) await new Promise(r => setTimeout(r, 100));
  await cancelAir(id, reason);
  return live.length;
}

/** A transfer from the Trust Fund to the General Fund, posted by Accounting: its items move to the General Fund from the
 *  transfer's date (depreciation and reconciliation follow it, as a fund reclassification); unposted, they move back. */
function fundMoveWrites(b, m, data) {
  if (!m?.fundTransfer) return;
  const label = movementLabel(m);
  for (const l of m.lines || []) {
    const a = S.d.assets.find(x => x.id === l.assetId); if (!a) continue;
    const mine = (a.fundChanges || []).filter(c => c.movementId === m.id), rest = (a.fundChanges || []).filter(c => c.movementId !== m.id);
    if (data.posted) {
      if (mine.length) continue;
      b.update(doc(db, "assets", a.id), { fund: m.fundTransfer.to, fundChanges: [...rest, { date: m.date, oldFund: a.fund, newFund: m.fundTransfer.to, reason: label, movementId: m.id, by: me().name, at: new Date().toISOString() }],
        history: arrayUnion(stamp(`${label} posted — moved from the ${fundName(a.fund)} to the ${fundName(m.fundTransfer.to)}`, data.ref)), updatedAt: serverTimestamp() });
    } else if (mine.length) {
      b.update(doc(db, "assets", a.id), { fund: mine[0].oldFund, fundChanges: rest,
        history: arrayUnion(stamp(`${label} unposted — back to the ${fundName(mine[0].oldFund)}`)), updatedAt: serverTimestamp() });
    }
  }
}

/* ---------------- Accounting posting ---------------- */
/** kind: "air" (the receipt of supplies) or "doc" (a PAR / ICS / RIS). */
export function setPosting(kind, id, posting) {
  if (kind === "rsmi") return postRsmi(id, posting);
  return wrap(async () => {
    const coll = kind === "air" ? "airs" : kind === "movement" ? "movements" : kind === "repair" ? "repairs" : kind === "ccar" ? "ccars" : "issuances";
    const data = posting
      ? { posted: true, date: posting.date, ref: String(posting.ref || "").trim(), remarks: String(posting.remarks || "").trim(), by: me(), at: new Date().toISOString() }
      : { posted: false, unpostedBy: me(), unpostedAt: new Date().toISOString() };
    if (posting && !posting.date) throw fail("Enter the posting date.");
    if (kind === "doc" && S.d.docs.find(x => x.id === id)?.docType === "ris") throw fail("An RIS is posted (or unposted) with its RSMI — Reports → RSMI.");
    if (posting && !data.ref) throw fail("Enter the JEV / reference number.");
    const d = kind === "doc" ? S.d.docs.find(x => x.id === id) : null;
    if (!posting && d && Object.keys(d.registryMatches || {}).length) return unpostMatched(d, data);
    const patch = { posting: data, updatedAt: serverTimestamp() };
    if (kind === "air") patch.history = arrayUnion(stamp(posting ? "Receipt posted by Accounting" : "Receipt unposted by Accounting", posting ? data.ref : ""));
    if (kind === "repair") patch.status = posting ? "posted" : "inspected";
    const fm = kind === "movement" ? S.d.movements.find(x => x.id === id) : null;
    if (fm?.fundTransfer) {
      const b = writeBatch(db);
      b.update(doc(db, coll, id), patch); fundMoveWrites(b, fm, data); await b.commit();
    } else await updateDoc(doc(db, coll, id), patch);
    audit(posting ? "post" : "unpost", kind === "doc" ? "issuance" : kind, id, posting ? { ref: data.ref, date: data.date } : {});
  });
}

/* ---------------- CAR: non-inventoriable goods and labor, as determined by the GSO ---------------- */
// Never enters the inventory or the registries: Accounting posts it like a voucher (JEV). Every CAR comes from the GSO's
// inspection of a Delivery Report (the lines it finds non-inventoriable — see approveAir); the GSO can then correct it.
const ccarFields = f => {
  const lines = ccarLines(f.lines);
  return {
    date: f.date, office: String(f.office || "").trim(), supplier: String(f.supplier || "").trim(), poNo: String(f.poNo || "").trim(), poDate: f.poDate || "",
    invNo: String(f.invNo || "").trim(), invDate: f.invDate || "", purpose: String(f.purpose || "").trim(), lines, ...ccarTotals(lines),
    verification: { date: f.vDate || "", ok: !!f.vOk, name: String(f.vName || "").trim(), position: String(f.vPos || "").trim() },
    // the End-User accepts and receives (one signatory): complete / partial, and the date with the receipt
    acceptance: { date: f.rDate || "", status: f.aStatus === "partial" ? "partial" : f.aStatus === "complete" ? "complete" : "", partialNote: String(f.aNote || "").trim() },
    receipt: { date: f.rDate || "", ok: !!f.rOk, name: String(f.rName || "").trim(), designation: String(f.rPos || "").trim() }
  };
};
/** The GSO corrects a CAR Accounting has not posted. (Every CAR starts from a Delivery Report — see approveAir.) */
export function saveCcar(id, f) {
  return wrap(async () => {
    const fields = ccarFields(f);
    let out = { id };
    await runTransaction(db, async tx => {
      const ref = doc(db, "ccars", id), cur = (await tx.get(ref)).data();
      if (!cur || cur.status !== "accepted") throw fail("This CAR is cancelled.");
      if (cur.posting?.posted) throw fail("Accounting has posted this CAR. Ask Accounting to unpost it before changing it.");
      // the fund may change: the CAR No. moves with it — claimed in the new fund, released in the old one
      const fund = f.fund || cur.fund, moving = fund !== cur.fund;
      const errs = validateCcar({ ...fields, fund }); if (errs.length) throw fail(errs[0]);
      if (moving) {
        const claim = doc(db, "docNumbers", `${fund}_ccar_${encodeURIComponent(cur.number)}`), oldClaim = doc(db, "docNumbers", `${cur.fund}_ccar_${encodeURIComponent(cur.number)}`);
        if ((await tx.get(claim)).exists() || numberTaken(fund, "ccar", cur.number))
          throw fail(`CAR No. ${cur.number} is already used in the ${fundName(fund)}. Change the CAR No. first, then move it.`);
        const hadOld = (await tx.get(oldClaim)).exists();
        tx.set(claim, { number: cur.number, type: "ccar", path: ref.path, by: S.user.uid, at: serverTimestamp() });
        if (hadOld) tx.delete(oldClaim);
      }
      tx.update(ref, { ...fields, ...(moving ? { fund } : {}),
        history: [...(cur.history || []), stamp(moving ? `Edited by the GSO — moved from the ${fundName(cur.fund)} to the ${fundName(fund)}` : "Edited by the GSO")], updatedAt: serverTimestamp() });
      out = { id, number: cur.number };
    });
    audit("ccar_edit", "ccar", id, { number: out.number });
    return out;
  });
}
/** The End-User (of the CAR's office) or the GSO marks which CAR lines go to the History of Repair. */
export function markCarRepairLines(id, lineIds) {
  return wrap(async () => {
    await updateDoc(doc(db, "ccars", id), { repairLines: [...new Set(lineIds)], updatedAt: serverTimestamp() });
    audit("car_repair_lines", "ccar", id, { lines: lineIds.length });
  });
}
/** The GSO cancels a CAR Accounting has not posted; a Delivery Report that went wholly to it goes back to For Inspection. */
export function cancelCcar(id, reason) {
  return wrap(async () => {
    await runTransaction(db, async tx => {
      const ref = doc(db, "ccars", id), c = (await tx.get(ref)).data();
      if (!c || c.status !== "accepted") throw fail("This CAR is already cancelled.");
      if (c.posting?.posted) throw fail("Accounting has posted this CAR. Ask Accounting to unpost it first.");
      const aref = c.fromAirId ? doc(db, "airs", c.fromAirId) : null, air = aref ? (await tx.get(aref)).data() : null;
      // made at the inspection of a delivery that also has an AIR: corrected with Edit, not cancelled (its items would be lost)
      if (air && air.status !== "ccar") throw fail(`This CAR was made with AIR ${air.airNo} when the delivery was inspected. Correct it with Edit instead.`);
      tx.update(ref, { status: "cancelled", cancel: { reason, by: me(), at: new Date().toISOString() }, updatedAt: serverTimestamp() });
      if (air?.status === "ccar" && air.ccarId === id) tx.update(aref, { status: "submitted", ccarId: "", ccarNo: "",
        history: [...(air.history || []), stamp(`CAR ${c.number} cancelled — back to GSO inspection`, reason)], updatedAt: serverTimestamp() });
    });
    audit("ccar_cancel", "ccar", id, { reason });
  });
}

/* ---------------- moving items between an AIR and its CAR (classified wrongly at inspection) ---------------- */
const carDate = a => a.inspection?.dateInspected || a.airDate || a.date;
/** The GSO moves items of an AIR that were classified as inventoriable to the CAR (non-inventoriable). Only items with
 *  nothing issued from them, while Accounting has posted neither the AIR's supply receipt nor the CAR.
 *  picks: [{ id, component: "goods" | "labor" }]; ccarNo: when CAR numbering is manual and a new CAR is made. */
export function moveAirLinesToCar(airId, picks, ccarNo = "") {
  let out = {};
  return wrap(async () => {
    if (!picks?.length) throw fail("Tick the items to move to the CAR.");
    await runTransaction(db, async tx => {
      const ref = doc(db, "airs", airId), a = (await tx.get(ref)).data();
      if (!a || !["approved", "issued"].includes(a.status)) throw fail("Only an inspected AIR (For Issuance or Fully Issued) can have items moved to a CAR.");
      if (a.posting?.posted) throw fail(`Accounting has posted the receipt of AIR ${a.airNo}: ask Accounting to unpost it first.`);
      const moving = picks.map(p => ({ p, l: (a.lines || []).find(l => l.id === p.id) }));
      if (moving.some(x => !x.l)) throw fail("An item was changed meanwhile. Open the AIR again.");
      const issued = moving.filter(x => (Number(x.l.issuedQty) || 0) > 0).map(x => x.l.description);
      if (issued.length) throw fail(`Already issued on a PAR / ICS / RIS: ${issued.join(", ")}. Cancel that document first.`);
      const cref0 = a.ccarId ? doc(db, "ccars", a.ccarId) : null, c0 = cref0 ? (await tx.get(cref0)).data() : null;
      const car = c0?.status === "accepted" ? c0 : null;
      if (car?.posting?.posted) throw fail(`Accounting has posted CAR ${car.number}: ask Accounting to unpost it first.`);
      const add = ccarLines(moving.map(({ p, l }) => ({ id: l.id, component: p.component, description: l.description, specs: l.specs, unit: l.unit, qty: l.qty, unitCost: l.unitCost })));
      const names = moving.map(x => x.l.description).join("; ");
      let cref = cref0, number = car?.number;
      if (car) {
        const lines = [...(car.lines || []), ...add];
        tx.update(cref, { lines, ...ccarTotals(lines), history: [...(car.history || []), stamp(`Moved here from AIR ${a.airNo} by the GSO: ${names}`)], updatedAt: serverTimestamp() });
      } else {
        cref = doc(collection(db, "ccars"));
        const cc = await readCounter(tx, a.fund, "ccar", carDate(a), "", ccarNo);
        useNumber(tx, cc, cref, "ccar"); number = cc.number;
        tx.set(cref, {
          fund: a.fund, number, date: carDate(a), office: a.office, supplier: a.supplier, poNo: a.poNo || "", poDate: a.poDate || "",
          invNo: a.invNo || "", invDate: a.invDate || "", purpose: a.purpose || "", lines: add, ...ccarTotals(add),
          verification: { date: a.inspection?.dateInspected || "", ok: !!a.inspection?.inspectedOk, name: a.inspection?.inspectorName || "", position: "General Services Officer" },
          acceptance: { date: a.acceptance?.dateReceived || "", status: a.acceptance?.status || "complete", partialNote: a.acceptance?.partialNote || "" },
          receipt: { date: a.acceptance?.dateReceived || "", ok: true, name: a.endUserName || "", designation: a.office || "" },
          fromAirId: airId, fromAirNo: a.airNo || "", endUserUid: a.endUserUid || "", endUserName: a.endUserName || "", status: "accepted", posting: { posted: false }, encodedBy: me(),
          history: [stamp(`Items of AIR ${a.airNo} moved here by the GSO (non-inventoriable): ${names}`)], createdAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
      }
      const ids = new Set(picks.map(p => p.id)), left = (a.lines || []).filter(l => !ids.has(l.id));
      // nothing inventoriable left: the delivery is all on the CAR (its lines kept for reference, as at inspection)
      const lines = left.length ? left : (a.lines || []).map(l => ({ ...l, category: "noninv", accountCode: "", stockNo: "", propertyNo: "", usefulLife: "",
        component: picks.find(p => p.id === l.id)?.component === "labor" ? "labor" : "goods" }));
      const status = !left.length ? "ccar" : left.every(l => remainingQty(l) <= 0) ? "issued" : "approved";
      tx.update(ref, { lines, total: linesTotal(lines), status, ccarId: cref.id, ccarNo: number,
        history: [...(a.history || []), stamp(`Moved to CAR ${number} by the GSO (non-inventoriable): ${names}`)], updatedAt: serverTimestamp() });
      out = { ccarId: cref.id, ccarNo: number, status };
    });
    audit("air_to_car", "air", airId, { ccarNo: out.ccarNo, lines: picks.length });
    return out;
  });
}

/** The GSO moves items of a CAR that are inventoriable to the AIR of the same delivery, classified as at inspection.
 *  picks: [{ id, category, accountCode, stockNo, propertyNo, usefulLife }]; airNo / airDate: when the delivery has no AIR
 *  No. yet (it all went to the CAR at inspection). A CAR left with no items is cancelled. */
export function moveCarLinesToAir(carId, picks, airNo = "", airDate = "") {
  let out = {};
  return wrap(async () => {
    if (!picks?.length) throw fail("Tick the items to move to the AIR.");
    await runTransaction(db, async tx => {
      const cref = doc(db, "ccars", carId), c = (await tx.get(cref)).data();
      if (!c || c.status !== "accepted") throw fail("This CAR is cancelled.");
      if (c.posting?.posted) throw fail(`Accounting has posted CAR ${c.number}: ask Accounting to unpost it first.`);
      if (!c.fromAirId) throw fail("This CAR has no Delivery Report to move its items to.");
      const ref = doc(db, "airs", c.fromAirId), a = (await tx.get(ref)).data();
      if (!a || !["approved", "issued", "ccar"].includes(a.status)) throw fail("Its Delivery Report is not inspected or is cancelled.");
      if (a.status !== "ccar" && a.posting?.posted) throw fail(`Accounting has posted the receipt of AIR ${a.airNo}: ask Accounting to unpost it first.`);
      const moving = picks.map(p => ({ p, l: (c.lines || []).find(l => l.id === p.id) }));
      if (moving.some(x => !x.l)) throw fail("An item was changed meanwhile. Open the CAR again.");
      const marked = moving.filter(x => (c.repairLines || []).includes(x.l.id)).map(x => x.l.description);
      if (marked.length) throw fail(`Marked for the History of Repair: ${marked.join(", ")}. Untick it first.`);
      const keep = a.status === "ccar" ? [] : (a.lines || []), taken = new Set(keep.map(l => l.id));
      const add = moving.map(({ p, l }) => {
        const cons = p.category === "cons";
        return { id: taken.has(l.id) ? Math.random().toString(36).slice(2, 10) : l.id, description: l.description, specs: l.specs || "", unit: l.unit,
          qty: round2(l.qty), unitCost: round2(l.unitCost), amount: round2(l.qty * l.unitCost), kind: cons ? "supplies" : "equipment",
          category: p.category, accountCode: p.accountCode || "", stockNo: cons ? String(p.stockNo || "").trim().toUpperCase() : "",
          propertyNo: cons ? "" : String(p.propertyNo || "").trim(), usefulLife: cons ? "" : String(p.usefulLife || "").trim(), issuedQty: 0 };
      });
      const errs = validateInspection({ inspection: { dateInspected: "x", inspectedOk: true }, acceptance: { dateReceived: "x" }, lines: add });
      if (errs.length) throw fail(errs[0].replace(/^Item (\d+)/, (_, i) => add[i - 1]?.description || `Item ${i}`));
      // no AIR No. yet: it takes one now, in the delivery's fund
      let number = a.airNo || "", date = a.airDate || "";
      if (!number) {
        date = airDate || a.airDate || a.date;
        const ca = await readCounter(tx, a.fund, "air", date, "", airNo);
        useNumber(tx, ca, ref, "air"); number = ca.number;
      }
      const ids = new Set(picks.map(p => p.id)), left = (c.lines || []).filter(l => !ids.has(l.id));
      const names = moving.map(x => x.l.description).join("; ");
      if (left.length) tx.update(cref, { lines: left, ...ccarTotals(left), history: [...(c.history || []), stamp(`Moved to AIR ${number} by the GSO (inventoriable): ${names}`)], updatedAt: serverTimestamp() });
      else tx.update(cref, { status: "cancelled", cancel: { reason: `All its items were moved to AIR ${number} (inventoriable)`, toAir: number, by: me(), at: new Date().toISOString() }, updatedAt: serverTimestamp() });
      const lines = [...keep, ...add];
      tx.update(ref, { lines, total: linesTotal(lines), status: "approved", airNo: number, ...(date ? { airDate: date } : {}),
        ...(left.length ? {} : { ccarId: "", ccarNo: "" }),
        history: [...(a.history || []), stamp(`Moved here from CAR ${c.number} by the GSO (inventoriable)${a.airNo ? "" : ` — AIR No. ${number}`}: ${names}`)], updatedAt: serverTimestamp() });
      out = { airId: c.fromAirId, airNo: number, carCancelled: !left.length };
    });
    audit("car_to_air", "ccar", carId, { airNo: out.airNo, lines: picks.length });
    return out;
  });
}

/* ---------------- RSMI: the GSO puts unposted RIS on an RSMI; Accounting posts the RSMI with its RIS ---------------- */
export function createRsmi(fund, risIds, period, expense = {}) {
  return wrap(async () => {
    if (!risIds.length) throw fail("Tick the RIS to include in the RSMI.");
    let out = null;
    await runTransaction(db, async tx => {
      const ris = [];
      for (const id of risIds) {
        const snap = await tx.get(doc(db, "issuances", id)), d = snap.data();
        if (!d || d.docType !== "ris" || d.fund !== fund || d.status === "cancelled") throw fail("An RIS chosen is no longer available.");
        if (d.posting?.posted) throw fail(`RIS ${d.number} is already posted.`);
        if (d.rsmiId) throw fail(`RIS ${d.number} is already on RSMI ${d.rsmiNo}.`);
        const air = d.airId && S.d.airs.find(a => a.id === d.airId);
        if (air && !air.posting?.posted) throw fail(`RIS ${d.number} waits for its AIR (${air.airNo}) to be posted: supplies are not expensed before they are recorded as an asset.`);
        ris.push({ id, ...d });
      }
      const date = period.to || new Date().toISOString().slice(0, 10);
      const c = await readCounter(tx, fund, "rsmi", date, "", period.number);
      const ref = doc(collection(db, "rsmis"));
      useNumber(tx, c, ref, "rsmi");
      const total = round2(ris.reduce((t, d) => t + (d.lines || []).reduce((x, l) => x + lineAmount(l), 0), 0));
      tx.set(ref, { fund, number: c.number, month: period.month || "", from: period.from || "", to: period.to || "", date, risIds, total, status: "submitted", expense: expense || {},
        posting: { posted: false }, createdBy: me(), createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      for (const d of ris) tx.update(doc(db, "issuances", d.id), { rsmiId: ref.id, rsmiNo: c.number, updatedAt: serverTimestamp() });
      out = { id: ref.id, number: c.number };
    });
    audit("rsmi_create", "rsmi", out.id, { number: out.number, ris: risIds.length });
    return out;
  });
}
/** The GSO withdraws an RSMI Accounting has not posted: its RIS can go on another one. */
export function cancelRsmi(id, reason = "") {
  return wrap(async () => {
    const r = S.d.rsmis.find(x => x.id === id);
    if (!r || r.status !== "submitted") throw fail("Only an RSMI not yet posted can be cancelled.");
    const { writeBatch } = await import("./fb.js"), b = writeBatch(db);
    b.update(doc(db, "rsmis", id), { status: "cancelled", cancel: { reason, by: me(), at: new Date().toISOString() }, updatedAt: serverTimestamp() });
    for (const rid of r.risIds) if (S.d.docs.find(d => d.id === rid)?.rsmiId === id) b.update(doc(db, "issuances", rid), { rsmiId: "", rsmiNo: "", updatedAt: serverTimestamp() });
    await b.commit();
    audit("rsmi_cancel", "rsmi", id, { reason });
  });
}
/** The GSO changes the RIS on an RSMI not yet posted (adds forgotten ones, takes some off); its number stays. */
export function updateRsmiRis(id, risIds, expense = {}) {
  return wrap(async () => {
    if (!risIds.length) throw fail("Tick at least one RIS, or cancel the RSMI.");
    await runTransaction(db, async tx => {
      const rs = await tx.get(doc(db, "rsmis", id)), r = rs.data();
      if (!r || r.status !== "submitted") throw fail("Only an RSMI not yet posted can be changed.");
      const keep = new Set(risIds), ris = [];
      for (const rid of risIds) {
        const d = (await tx.get(doc(db, "issuances", rid))).data();
        if (!d || d.docType !== "ris" || d.fund !== r.fund || d.status === "cancelled") throw fail("An RIS chosen is no longer available.");
        if (d.posting?.posted) throw fail(`RIS ${d.number} is already posted.`);
        if (d.rsmiId && d.rsmiId !== id) throw fail(`RIS ${d.number} is already on RSMI ${d.rsmiNo}.`);
        const air = d.airId && S.d.airs.find(a => a.id === d.airId);
        if (air && !air.posting?.posted) throw fail(`RIS ${d.number} waits for its AIR (${air.airNo}) to be posted.`);
        ris.push({ id: rid, ...d });
      }
      const total = round2(ris.reduce((t, d) => t + (d.lines || []).reduce((x, l) => x + lineAmount(l), 0), 0));
      const exp = Object.fromEntries(Object.entries(expense || {}).filter(([k]) => keep.has(k.split(":")[0])));
      tx.update(doc(db, "rsmis", id), { risIds, total, expense: exp, updatedAt: serverTimestamp() });
      for (const d of ris) if (d.rsmiId !== id) tx.update(doc(db, "issuances", d.id), { rsmiId: id, rsmiNo: r.number, updatedAt: serverTimestamp() });
      for (const rid of r.risIds) if (!keep.has(rid)) tx.update(doc(db, "issuances", rid), { rsmiId: "", rsmiNo: "", updatedAt: serverTimestamp() });
    });
    audit("rsmi_update", "rsmi", id, { ris: risIds.length });
  });
}
/** Accounting posts (or, with null, unposts) an RSMI: every RIS on it is posted under the same JEV. */
/** The expense accounts debited on an RSMI, line by line ({ "risId:lineNo": code }), while it waits to be posted. */
export function saveRsmiExpense(id, expense) {
  return wrap(async () => {
    const r = S.d.rsmis.find(x => x.id === id);
    if (r?.status !== "submitted") throw fail("Only an RSMI not yet posted can be changed.");
    await updateDoc(doc(db, "rsmis", id), { expense, updatedAt: serverTimestamp() });
    audit("rsmi_expense", "rsmi", id, {});
  });
}
export function postRsmi(id, posting) {
  return wrap(async () => {
    const r = S.d.rsmis.find(x => x.id === id);
    if (!r || r.status === "cancelled") throw fail("This RSMI is cancelled.");
    if (posting) {
      if (!posting.date) throw fail("Enter the posting date.");
      if (!String(posting.ref || "").trim()) throw fail("Enter the JEV / reference number.");
      const unpostedAir = r.risIds.map(x => S.d.docs.find(d => d.id === x)).find(d => d && !S.d.airs.find(a => a.id === d.airId)?.posting?.posted);
      if (unpostedAir) throw fail(`RIS ${unpostedAir.number} can be posted only once its AIR (${unpostedAir.airNo}) is posted.`);
      const early = r.risIds.map(x => S.d.docs.find(d => d.id === x)).map(d => ({ d, a: S.d.airs.find(a => a.id === d.airId) })).find(({ a }) => a?.posting?.date && posting.date < a.posting.date);
      if (early) throw fail(`The posting date is before AIR ${early.a.airNo} was posted (${early.a.posting.date}) for RIS ${early.d.number}: the RSMI cannot be posted before its supplies are recorded as an asset.`);
    }
    const data = posting ? { posted: true, date: posting.date, ref: String(posting.ref).trim(), remarks: String(posting.remarks || "").trim(), by: me(), at: new Date().toISOString() }
      : { posted: false, unpostedBy: me(), unpostedAt: new Date().toISOString() };
    const { writeBatch } = await import("./fb.js"), b = writeBatch(db);
    b.update(doc(db, "rsmis", id), { posting: data, status: posting ? "posted" : "submitted", updatedAt: serverTimestamp() });
    for (const rid of r.risIds) b.update(doc(db, "issuances", rid), { posting: data, updatedAt: serverTimestamp() });
    await b.commit();
    audit(posting ? "post" : "unpost", "rsmi", id, posting ? { ref: data.ref, date: data.date } : {});
  });
}

/** Posts the ticked items — AIRs, PAR / ICS / RIS, disposals — together, under one JEV. items: [{ kind: "air" | "doc" | "movement", id }] */
/**
 * Lines of a PAR / ICS matched, at posting, to items already in the registry (matches: { new record id: registry item id }):
 * the line's new record is set aside (cancelled, matchedTo the item) so nothing is counted twice, and the registry item
 * takes the PAR / ICS and its accountable officer. Unposting gives both back as they were.
 */
function matchToRegistry(b, d, pairs, ref) {
  const label = `${d.docType.toUpperCase()} ${d.number}`;
  for (const [newId, exId] of pairs) {
    const n = S.d.assets.find(a => a.id === newId), x = S.d.assets.find(a => a.id === exId);
    if (!n || !x || !["active", "returned"].includes(x.status)) throw fail(`${label}: the registry item chosen for “${n?.description || "a line"}” is no longer available.`);
    b.update(doc(db, "assets", newId), { status: "cancelled", matchedTo: exId, history: arrayUnion(stamp(`${label} posted — matched to ${x.propertyNo || "an item"} already in the registry`, ref)), updatedAt: serverTimestamp() });
    b.update(doc(db, "assets", exId), {
      parIcs: { docId: d.id, docType: d.docType, number: d.number, recipient: n.holder?.name || "", prevHolder: x.holder || {}, prevCustodianUid: x.custodianUid || "" },
      holder: n.holder || x.holder || {}, custodianUid: n.custodianUid || "",
      history: arrayUnion(stamp(`${label} posted — matched to this item; accountable officer ${n.holder?.name || ""}`, ref)), updatedAt: serverTimestamp()
    });
  }
}
async function unpostMatched(d, data) {
  const b = writeBatch(db), label = `${d.docType.toUpperCase()} ${d.number}`;
  b.update(doc(db, "issuances", d.id), { posting: data, registryMatches: {}, updatedAt: serverTimestamp() });
  for (const [newId, exId] of Object.entries(d.registryMatches)) {
    b.update(doc(db, "assets", newId), { status: "active", matchedTo: "", history: arrayUnion(stamp(`${label} unposted — no longer matched to a registry item`)), updatedAt: serverTimestamp() });
    const x = S.d.assets.find(a => a.id === exId);
    if (x?.parIcs?.docId === d.id) b.update(doc(db, "assets", exId), { parIcs: null, holder: x.parIcs.prevHolder || x.holder || {}, custodianUid: x.parIcs.prevCustodianUid || "",
      history: arrayUnion(stamp(`${label} unposted — accountable officer back to ${x.parIcs.prevHolder?.name || "the previous holder"}`)), updatedAt: serverTimestamp() });
  }
  await b.commit();
  audit("unpost", "issuance", d.id, { matched: Object.keys(d.registryMatches).length });
}

export function postSelected(items, posting, matches = {}) {
  return wrap(async () => {
    if (!items.length) throw fail("Tick at least one document to post.");
    if (!posting?.date) throw fail("Enter the posting date.");
    const ref = String(posting.ref || "").trim();
    if (!ref) throw fail("Enter the JEV / reference number.");
    for (const i of items) {
      const d = i.kind === "doc" ? S.d.docs.find(x => x.id === i.id) : null;
      if (d?.docType === "ris") throw fail(`RIS ${d.number} is posted with its RSMI — Reports → RSMI.`);
    }
    const { writeBatch } = await import("./fb.js");
    const data = { posted: true, date: posting.date, ref, remarks: String(posting.remarks || "").trim(), by: me(), at: new Date().toISOString() };
    const b = writeBatch(db);
    for (const i of items) {
      if (i.kind === "air") b.update(doc(db, "airs", i.id), { posting: data, history: arrayUnion(stamp("AIR posted by Accounting", ref)), updatedAt: serverTimestamp() });
      else if (i.kind === "repair") b.update(doc(db, "repairs", i.id), { posting: data, status: "posted", updatedAt: serverTimestamp() });
      else if (i.kind === "ccar") b.update(doc(db, "ccars", i.id), { posting: data, updatedAt: serverTimestamp() });
      else if (i.kind === "rsmi") {
        const r = S.d.rsmis.find(x => x.id === i.id);
        for (const rid of r.risIds) {
          const d = S.d.docs.find(x => x.id === rid);
          if (d && !S.d.airs.find(a => a.id === d.airId)?.posting?.posted && !items.some(x => x.kind === "air" && x.id === d.airId))
            throw fail(`RSMI ${r.number}: RIS ${d.number} can be posted only once its AIR (${d.airNo}) is posted.`);
          b.update(doc(db, "issuances", rid), { posting: data, updatedAt: serverTimestamp() });
        }
        b.update(doc(db, "rsmis", i.id), { posting: data, status: "posted", updatedAt: serverTimestamp() });
      }
      else if (i.kind === "doc") {
        const d = S.d.docs.find(x => x.id === i.id);
        const pairs = ["par", "ics"].includes(d?.docType) ? (d.lines || []).filter(l => matches[l.assetId]).map(l => [l.assetId, matches[l.assetId]]) : [];
        b.update(doc(db, "issuances", i.id), { posting: data, ...(pairs.length ? { registryMatches: Object.fromEntries(pairs) } : {}), updatedAt: serverTimestamp() });
        if (pairs.length) matchToRegistry(b, d, pairs, ref);
      }
      else { b.update(doc(db, "movements", i.id), { posting: data, updatedAt: serverTimestamp() }); fundMoveWrites(b, S.d.movements.find(x => x.id === i.id), data); }
    }
    const chosen = Object.values(matches);
    if (new Set(chosen).size !== chosen.length) throw fail("The same registry item is matched to two lines.");
    await b.commit();
    audit("post_selected", "posting", items.map(i => i.id).join(","), { ref, count: items.length });
    return items.length;
  });
}

/* ---------------- attachments (signed PAR / ICS / RIS, PTR, photos…) ---------------- */
// Firebase Storage needs a paid plan, so files are kept in Firestore itself: the attachment record, and the file
// split into pieces of 600 KB (attachments/{id}/chunks/{n}). A link (e.g. Google Drive) can be attached instead.
export const ATTACH_MAX = 75 * 1024 * 1024;
export const ATTACH_TYPES = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
const CHUNK = 600 * 1024;
const b64 = bytes => { let s = ""; for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)); return btoa(s); };
/** target: { type: "issuance" | "asset" | "movement", id, office, fund, label } — f: { label, file } or { label, url } */
export function addAttachment(target, f, onProgress) {
  return wrap(async () => {
    const label = String(f.label || "").trim() || "Document";
    const base = { target: { type: target.type, id: target.id }, office: target.office || "", fund: target.fund || "", label, about: target.label || "",
      uploadedBy: me(), at: serverTimestamp() };
    const ref = doc(collection(db, "attachments"));
    if (f.url) {
      const url = String(f.url).trim();
      if (!/^https:\/\//i.test(url)) throw fail("The link must start with https://");
      await setDoc(ref, { ...base, kind: "link", url, name: url.replace(/^https:\/\//i, "").slice(0, 80), size: 0, chunks: 0 });
    } else {
      const file = f.file;
      if (!file) throw fail("Choose a file to attach.");
      if (!ATTACH_TYPES.includes(file.type)) throw fail("Attach a PDF, JPG or PNG file.");
      if (file.size > ATTACH_MAX) throw fail(`The file is ${(file.size / 1048576).toFixed(1)} MB; the limit is ${ATTACH_MAX / 1048576} MB. Scan it at a lower resolution.`);
      const bytes = new Uint8Array(await file.arrayBuffer()), n = Math.ceil(bytes.length / CHUNK) || 1;
      const { writeBatch } = await import("./fb.js");
      // a Firestore write may carry about 10 MB, so the pieces go up ten at a time (about 8 MB once encoded)
      try {
        for (let i = 0; i < n; i += 10) {
          const b = writeBatch(db);
          for (let k = i; k < Math.min(n, i + 10); k++) b.set(doc(db, "attachments", ref.id, "chunks", String(k)), { data: b64(bytes.subarray(k * CHUNK, (k + 1) * CHUNK)), by: S.user.uid });
          await b.commit();
          onProgress && onProgress(Math.min(n, i + 10) / n);
        }
        // the record last: it only shows once the file is complete
        await setDoc(ref, { ...base, kind: "file", name: file.name.slice(0, 120), mime: file.type, size: file.size, chunks: n });
      } catch (e) {
        // an upload cut off halfway leaves no orphaned pieces behind
        const b = writeBatch(db);
        for (let k = 0; k < n; k++) b.delete(doc(db, "attachments", ref.id, "chunks", String(k)));
        await b.commit().catch(() => {});
        throw e;
      }
    }
    audit("attachment_add", target.type, target.id, { label });
    return ref.id;
  });
}
/** The file as a Blob URL (pieces put back together). */
export async function attachmentUrl(a) {
  if (a.kind === "link") return a.url;
  const { getDocs, collection: col } = await import("./fb.js");
  const snap = await getDocs(col(db, "attachments", a.id, "chunks"));
  const parts = snap.docs.sort((x, y) => Number(x.id) - Number(y.id)).map(d => Uint8Array.from(atob(d.data().data), c => c.charCodeAt(0)));
  return URL.createObjectURL(new Blob(parts, { type: a.mime || "application/octet-stream" }));
}
export function removeAttachment(a) {
  return wrap(async () => {
    const { writeBatch } = await import("./fb.js");
    const b = writeBatch(db);
    for (let i = 0; i < (a.chunks || 0); i++) b.delete(doc(db, "attachments", a.id, "chunks", String(i)));
    b.delete(doc(db, "attachments", a.id));
    await b.commit();
    audit("attachment_remove", a.target?.type || "", a.target?.id || "", { label: a.label, name: a.name });
  });
}

/* ---------------- Accounts and settings ---------------- */
export const isBootstrapEmail = email => SUPERADMIN_EMAILS.includes(String(email || "").toLowerCase());

export function register(data) {
  return wrap(() => setDoc(doc(db, "users", S.user.uid), {
    uid: S.user.uid, email: S.user.email, displayName: String(data.displayName || "").trim(), office: String(data.office || "").trim(),
    position: String(data.position || "").trim(), contact: String(data.contact || "").trim(), photoURL: S.user.photoURL || "",
    role: "enduser", status: "pending", createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  }));
}
/* ---------------- users brought over from PMS ---------------- */
const emailKey = e => String(e || "").trim().toLowerCase();
/**
 * Administrator: PMS users become invitations (invites/{email}) with their role and office. Someone who already
 * registered here with that email is approved right away instead. rows: [{ email, name, role, office, position }]
 */
export function importUsers(rows) {
  return wrap(async () => {
    const { writeBatch } = await import("./fb.js");
    let invited = 0, activated = 0, skipped = 0;
    const byEmail = new Map(S.d.users.map(u => [emailKey(u.email), u]));
    const b = writeBatch(db);
    for (const r of rows) {
      const email = emailKey(r.email), u = byEmail.get(email);
      const office = String(r.office || "").trim(), role = r.role;
      if (u) {
        if (u.status === "active" || u.id === S.user.uid) { skipped++; continue; }
        b.update(doc(db, "users", u.id), { role, status: "active", office: office || u.office || "", note: "Brought over from PMS", reviewedBy: me(), reviewedAt: serverTimestamp(), updatedAt: serverTimestamp() });
        activated++;
      } else {
        b.set(doc(db, "invites", email), { email, displayName: String(r.name || "").trim(), role, office, position: String(r.position || "").trim(), source: "pms", createdBy: me(), createdAt: serverTimestamp() });
        invited++;
      }
    }
    await b.commit();
    audit("users_import", "user", "-", { invited, activated, skipped });
    return { invited, activated, skipped };
  });
}
export const deleteInvite = email => wrap(async () => { await deleteDoc(doc(db, "invites", emailKey(email))); audit("invite_delete", "user", emailKey(email), {}); });
/** The invitation waiting for the signed-in person, if any. */
export async function myInvite() {
  const { getDoc } = await import("./fb.js");
  try { const s = await getDoc(doc(db, "invites", emailKey(S.user.email))); return s.exists() ? s.data() : null; } catch { return null; }
}
/** An invited PMS user activates their account: role and office come from the invitation. */
export function acceptInvite(data, invite) {
  return wrap(async () => {
    await runTransaction(db, async tx => {
      const iref = doc(db, "invites", emailKey(S.user.email));
      const inv = await tx.get(iref);
      if (!inv.exists()) throw fail("The invitation is no longer there. Ask an administrator.");
      const i = inv.data();
      tx.set(doc(db, "users", S.user.uid), {
        uid: S.user.uid, email: S.user.email, displayName: String(data.displayName || i.displayName || "").trim(), office: i.office, position: String(data.position || i.position || "").trim(),
        contact: String(data.contact || "").trim(), photoURL: S.user.photoURL || "", role: i.role, status: "active", note: "Brought over from PMS",
        createdAt: serverTimestamp(), updatedAt: serverTimestamp()
      });
      tx.update(iref, { acceptedUid: S.user.uid, acceptedAt: serverTimestamp() });
    });
    audit("invite_accept", "user", S.user.uid, { role: invite?.role });
  });
}
export function claimSuperadmin(data) {
  return wrap(() => setDoc(doc(db, "users", S.user.uid), {
    uid: S.user.uid, email: S.user.email, displayName: String(data.displayName || S.user.displayName || S.user.email).trim(),
    office: String(data.office || "Accounting Office").trim(), position: String(data.position || "").trim(), contact: "", photoURL: S.user.photoURL || "",
    role: "superadmin", status: "active", createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  }));
}
export function updateProfile(data) {
  return wrap(() => updateDoc(doc(db, "users", S.user.uid), {
    displayName: String(data.displayName || "").trim(), position: String(data.position || "").trim(),
    contact: String(data.contact || "").trim(), updatedAt: serverTimestamp(),
    // administrators set their own office here (an End-User's office decides whose property they see, so theirs is set by an administrator)
    ...(isAdminRole() && data.office ? { office: String(data.office).trim() } : {})
  }));
}
export function setUserAccess(uid, { role, status, note = "", office }) {
  return wrap(async () => {
    await updateDoc(doc(db, "users", uid), { role, status, note, ...(office ? { office } : {}), reviewedBy: me(), reviewedAt: serverTimestamp(), updatedAt: serverTimestamp() });
    audit("user_access", "user", uid, { role, status, office: office || "" });
  });
}
/** Administrator: the next automatic number of a series (fund, document type, ICS class, period of `date`). */
export function setNextNumber(fund, type, date, cls, next) {
  return wrap(async () => {
    const n = Math.floor(Number(next));
    if (!(n >= 1)) throw fail("The next number must be 1 or more.");
    const cfg = numberingFor(S.settings, type), { key } = seriesKey(cfg, fund, type, date, cls);
    await setDoc(doc(db, "counters", key), { seq: n - 1, updatedAt: serverTimestamp(), setBy: me() });
    audit("numbering_next", "counter", key, { next: n });
    return formatDocNo(cfg.format, { date, fund, cls, seq: n });
  });
}
/** Where an office name is kept, by collection (dotted paths are inside a map). */
const OFFICE_FIELDS = [
  ["users", ["office"]], ["invites", ["office"]], ["airs", ["office"]], ["ccars", ["office"]], ["repairs", ["office"]], ["attachments", ["office"]],
  ["issuances", ["office", "recipient.office"]], ["assets", ["holder.office", "location"]], ["movements", ["from.office", "to.office"]]
];
/**
 * An administrator renames an office everywhere: in the Settings list and on every record that carries the old name
 * (users, invitations, AIRs, CARs, PAR / ICS / RIS, property items, transfers, repairs, attachments). Returns how many records changed.
 */
export function renameOffice(from, to) {
  return wrap(async () => {
    from = String(from || "").trim(); to = String(to || "").trim();
    if (!from || !to) throw fail("Choose the office and type its new name.");
    if (from === to) throw fail("The new name is the same as the old one.");
    const list = settings().offices || [];
    const offices = [...new Set(list.includes(from) ? list.map(o => o === from ? to : o) : [...list, to])];
    await setDoc(doc(db, "settings", "app"), { offices, updatedAt: serverTimestamp(), updatedBy: me() }, { merge: true });
    const patches = new Map();
    for (const [coll, paths] of OFFICE_FIELDS) for (const p of paths) {
      const snap = await getDocs(query(collection(db, coll), where(p, "==", from)));
      snap.forEach(d => { const k = `${coll}/${d.id}`; patches.set(k, { ...(patches.get(k) || {}), [p]: to }); });
    }
    const entries = [...patches.entries()];
    for (let i = 0; i < entries.length; i += 400) {
      const b = writeBatch(db);
      for (const [path, patch] of entries.slice(i, i + 400)) b.update(doc(db, path), { ...patch, updatedAt: serverTimestamp() });
      await b.commit();
    }
    audit("office_rename", "settings", "app", { from, to, records: entries.length });
    return entries.length;
  });
}
export function saveSettings(patch) {
  return wrap(async () => {
    await setDoc(doc(db, "settings", "app"), { ...patch, updatedAt: serverTimestamp(), updatedBy: me() }, { merge: true });
    audit("settings_update", "settings", "app", {});
  });
}

/* ---------------- property movements: transfers, returns, disposals ---------------- */
/**
 * kind: "transfer" (PTR / ITR), "return" (PRS / RRSP) or "dispose".
 * h: { date, to:{name,position,office,uid}, location, transferType, typeOther, reason, mode, ref, approvedBy, issuedBy,
 *      lines: { [assetId]: { condition, qty, carrying } } }
 * Semi-expendable items may be moved in part (qty below what the record holds): the record is split.
 */
export function saveMovement(kind, assetIds, h) {
  return wrap(async () => {
    if (!h.date) throw fail("Enter the date.");
    if (kind === "transfer" && !String(h.to?.name || "").trim()) throw fail("Enter who receives the property.");
    if (kind === "transfer" && h.transferType === "others" && !String(h.typeOther || "").trim()) throw fail("Specify the transfer type.");
    if (kind === "dispose" && !h.mode) throw fail("Choose how the property was disposed of.");
    // Trust Fund property to the General Fund: one transfer at a time per item (Accounting posts it, then the item moves)
    const waiting = kind === "fund" && S.d.movements.find(m => m.fundTransfer && m.status !== "cancelled" && !m.posting?.posted && (m.lines || []).some(l => assetIds.includes(l.assetId)));
    if (waiting) throw fail("Already transferred to the General Fund, waiting for Accounting to post it.");
    const sg = settings().signatories;
    let out = null;
    await runTransaction(db, async tx => {
      const snaps = [];
      for (const id of assetIds) snaps.push(await tx.get(doc(db, "assets", id)));
      if (snaps.some(x => !x.exists())) throw fail("An item no longer exists.");
      const assets = snaps.map(x => ({ id: x.id, ...x.data() }));
      const err = checkMovement(assets, kind === "dispose" ? "dispose" : kind); if (err) throw fail(err);
      const itemType = assets[0].itemType, docType = movementDocType(kind, itemType);
      // a fund transfer has no form and no number of its own
      const c = kind === "fund" ? { number: "" } : await readCounter(tx, assets[0].fund, docType, h.date, "", h.number);
      const mref = doc(collection(db, "movements"));
      if (kind !== "fund") useNumber(tx, c, mref, docType);
      const donation = kind === "transfer" && h.transferType === "donation";
      const custody = { name: sg.propertyCustodian || "GSO — Property Custodian", position: sg.propertyCustodianPosition, office: "General Services Office", uid: "" };
      const fundMove = kind === "fund";
      const one = new Set(assets.map(a => String(a.holder?.name || "").trim().toLowerCase())).size === 1;
      const keeper = one ? { name: assets[0].holder?.name || "", position: assets[0].holder?.position || "", office: assets[0].holder?.office || "", uid: "" } : { name: "Various accountable officers", position: "", office: "", uid: "" };
      const to = kind === "return" ? custody : kind === "transfer" ? { name: h.to.name.trim(), position: h.to.position || "", office: h.to.office || "", uid: h.to.uid || "" } : fundMove ? keeper : null;
      const label = movementLabel({ docType, number: c.number });
      const lines = [];
      for (const a of assets) {
        const li = h.lines?.[a.id] || {};
        const q = Number(li.qty) || a.qty;
        const split = !fundMove && q < a.qty;
        if (split) {
          if (a.itemType === "ppe") throw fail(`${a.description}: PPE moves as a whole record.`);
          if (!(q > 0) || !Number.isInteger(q)) throw fail(`${a.description}: enter a whole quantity.`);
        }
        const cost = split ? round2(a.unitCost * q) : a.cost;
        const hist = [...(a.history || []), ...(split ? [stamp(`Split from item ${a.propertyNo || a.id} (${q} of ${a.qty})`)] : [])];
        const patch = { updatedAt: serverTimestamp() };
        if (fundMove) hist.push(stamp("Transfer to the General Fund — moves once Accounting posts it", h.reason || ""));
        else if (kind === "dispose" || donation) {
          Object.assign(patch, { status: "disposed", disposal: { date: h.date, reason: donation ? "Donated out" : h.mode, ref: h.ref || label, movementId: mref.id } });
          hist.push(stamp(`${donation ? "Donated" : "Disposed"} — ${label}`, h.reason || h.mode || ""));
          if (donation) Object.assign(patch, { holder: { name: to.name, position: to.position, office: to.office }, custodianUid: "" });
        } else {
          Object.assign(patch, { holder: { name: to.name, position: to.position, office: to.office }, custodianUid: to.uid || "", location: h.location || to.office || a.location || "",
            status: kind === "return" ? "returned" : "active", condition: li.condition || a.condition || "Serviceable" });
          hist.push(stamp(`${kind === "return" ? "Returned to the GSO" : `Transferred to ${to.name}`} — ${label}`, h.reason || ""));
        }
        patch.history = hist;
        let targetId = a.id;
        if (split) {
          // the moved part becomes its own record; the rest stays where it is
          const nref = doc(collection(db, "assets")); targetId = nref.id;
          const rest = { ...a }; delete rest.id;
          tx.set(nref, { ...rest, qty: q, cost, ...patch, splitFrom: a.id, createdAt: serverTimestamp() });
          tx.update(doc(db, "assets", a.id), { qty: a.qty - q, cost: round2(a.cost - cost), history: [...(a.history || []), stamp(`${q} ${a.unit} moved out on ${label}`)], updatedAt: serverTimestamp() });
        } else tx.update(doc(db, "assets", a.id), patch);
        lines.push({ assetId: targetId, propertyNo: a.propertyNo || "", parIcsNo: a.source?.number || "", description: a.description, dateAcquired: a.dateAcquired || "",
          qty: q, unit: a.unit, amount: cost, accountCode: a.accountCode, condition: li.condition || a.condition || "Serviceable",
          carrying: round2(Number(li.carrying ?? cost) || 0), prevStatus: a.status, prevHolder: a.holder || {}, prevCustodianUid: a.custodianUid || "", prevLocation: a.location || "", prevCondition: a.condition || "" });
      }
      const needsPosting = kind === "dispose" || donation || fundMove;
      tx.set(mref, {
        docType, kind: fundMove ? "transfer" : kind, number: c.number, fund: assets[0].fund, itemType, date: h.date,
        from: fundMove ? { name: to.name, position: to.position, office: to.office } : { name: assets[0].holder?.name || "", position: assets[0].holder?.position || "", office: assets[0].holder?.office || "" }, to,
        ...(fundMove ? { fundTransfer: { from: assets[0].fund, to: "GF" } } : {}),
        transferType: fundMove ? "" : h.transferType || "", typeOther: fundMove ? "" : h.typeOther || "", reason: h.reason || "", mode: h.mode || "", ref: h.ref || "", location: h.location || "",
        approvedBy: h.approvedBy || {}, issuedBy: h.issuedBy || {}, lines, total: round2(lines.reduce((t, l) => t + l.amount, 0)),
        carryingTotal: round2(lines.reduce((t, l) => t + l.carrying, 0)),
        status: "done", needsPosting, posting: { posted: false }, createdBy: me(), createdAt: serverTimestamp(), updatedAt: serverTimestamp()
      });
      out = { id: mref.id, number: c.number, docType };
    });
    audit(`${out.docType}_save`, "movement", out.id, { number: out.number, items: assetIds.length });
    return out;
  });
}

/** Cancels a disposal (or a donation) that Accounting has not posted: the items go back as they were. */
export function cancelMovement(id, reason) {
  return wrap(async () => {
    await runTransaction(db, async tx => {
      const ref = doc(db, "movements", id); const m = (await tx.get(ref)).data();
      if (!m || m.status === "cancelled") throw fail("Already cancelled.");
      if (m.posting?.posted) throw fail("Accounting has already posted this. Ask Accounting to unpost it first.");
      if (!m.needsPosting) return reverseMove(tx, ref, m, id, reason);
      const snaps = [];
      for (const l of m.lines) snaps.push(await tx.get(doc(db, "assets", l.assetId)));
      snaps.forEach((x, i) => {
        const l = m.lines[i], a = x.data();
        tx.update(x.ref, { status: l.prevStatus || "active", disposal: null, holder: l.prevHolder || a.holder, history: [...(a.history || []), stamp(`${movementLabel(m)} cancelled`, reason)], updatedAt: serverTimestamp() });
      });
      tx.update(ref, { status: "cancelled", cancel: { reason, by: me(), at: new Date().toISOString() }, updatedAt: serverTimestamp() });
    });
    audit("movement_cancel", "movement", id, { reason });
  });
}

/** Cancel a transfer or return (PTR / ITR / PRS / RRSP) made in error: each item goes back to its holder, custodian,
 *  location and status before it; a part moved out (split) goes back into the record it came from. Refused when an item
 *  was moved again afterwards (cancel the later one first) or is disposed. */
async function reverseMove(tx, ref, m, id, reason) {
  const label = `${m.docType.toUpperCase()} ${m.number}`, when = m.createdAt?.seconds || 0;
  const later = S.d.movements.filter(o => o.id !== id && o.status !== "cancelled" && (o.createdAt?.seconds || 0) > when);
  const reads = [];
  for (const l of m.lines) {
    const x = await tx.get(doc(db, "assets", l.assetId)); const a = x.data();
    if (!a) throw fail(`${l.propertyNo || l.description} no longer exists.`);
    const again = later.find(o => o.lines.some(y => y.assetId === l.assetId));
    if (again) throw fail(`${l.propertyNo || l.description} was moved again on ${again.docType.toUpperCase()} ${again.number}: cancel that first.`);
    if (["disposed", "cancelled"].includes(a.status)) throw fail(`${l.propertyNo || l.description} is ${a.status}: reverse that first.`);
    // moved out of a larger record on this document: it goes back into that record
    const parent = a.splitFrom ? await tx.get(doc(db, "assets", a.splitFrom)) : null;
    const split = !!(parent?.exists() && (parent.data().history || []).some(h => String(h.action || "").endsWith(`moved out on ${label}`)));
    reads.push({ l, x, a, parent: split ? parent : null });
  }
  const users = S.d.users || [];
  for (const { l, x, a, parent } of reads) {
    if (parent) {
      const p = parent.data();
      tx.update(parent.ref, { qty: (Number(p.qty) || 0) + (Number(a.qty) || 0), cost: round2((Number(p.cost) || 0) + (Number(a.cost) || 0)),
        history: [...(p.history || []), stamp(`${a.qty} ${a.unit} back from ${label} (cancelled)`, reason)], updatedAt: serverTimestamp() });
      tx.update(x.ref, { status: "cancelled", history: [...(a.history || []), stamp(`${label} cancelled: back into ${p.propertyNo || "the record it came from"}`, reason)], updatedAt: serverTimestamp() });
      continue;
    }
    const h = l.prevHolder || {};
    // documents saved before the custodian was kept: found by name among the users, if listed
    const uid = l.prevCustodianUid ?? (users.find(u => u.displayName && u.displayName === h.name)?.uid || "");
    tx.update(x.ref, { status: l.prevStatus || "active", holder: { name: h.name || "", position: h.position || "", office: h.office || "" }, custodianUid: uid,
      location: l.prevLocation ?? (h.office || a.location || ""), ...(l.prevCondition ? { condition: l.prevCondition } : {}),
      history: [...(a.history || []), stamp(`${label} cancelled`, reason)], updatedAt: serverTimestamp() });
  }
  tx.update(ref, { status: "cancelled", cancel: { reason, by: me(), at: new Date().toISOString() }, updatedAt: serverTimestamp() });
}

/* ---------------- register maintenance (PMS): corrections, revaluation, ledger entries ---------------- */
const str = v => String(v ?? "").trim();
const DESCRIPTIVE = ["propertyNo", "location", "condition", "estimatedLife", "description", "specs", "articleType", "remarks", "dvNo", "photoUrl", "docUrl", "unit"];
const linkOk = v => !v || /^https:\/\//i.test(v);
function cleanSpecial(v) { return v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, str(x)]).filter(([, x]) => x)) : null; }
function cleanComponents(v) {
  if (!v || typeof v !== "object") return null;
  const out = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== "" && x != null).map(([k, x]) => [k, round2(x)]));
  return Object.keys(out).length ? out : null;
}
/** Residual value: 5% of cost (zero for infrastructure); for a road, the Road Lot value (land is never depreciated). */
function residualOf(code, cost, components) {
  return specialGroup(code) === "road" && components?.lot ? round2(Math.min(cost, components.lot)) : residualFor(code, cost);
}

/**
 * Corrections to a register item. The GSO keeps custody data and descriptions; Accounting can also correct cost,
 * account, date acquired and the opening balances — but only while no depreciation has been posted for the item
 * (after that, use Revalue / Reclassify so the change is dated).
 */
export function updateAsset(id, patch, note) {
  return wrap(async () => {
    if (!str(note)) throw fail("Enter the reason for the correction.");
    if (!linkOk(patch.photoUrl) || !linkOk(patch.docUrl)) throw fail("Photo and document links must start with https://");
    const acct = can("post") || can("manageUsers"), runs = S.d.depr;
    await runTransaction(db, async tx => {
      const ref = doc(db, "assets", id); const snap = await tx.get(ref);
      if (!snap.exists()) throw fail("Record not found.");
      const a = { id, ...snap.data() }, ppe = a.itemType === "ppe";
      const clean = {};
      for (const k of DESCRIPTIVE) if (k in patch) clean[k] = str(patch[k]);
      if ("special" in patch) clean.special = cleanSpecial(patch.special);
      if ("acquisitionType" in patch) clean.acquisition = { type: patch.acquisitionType || "purchased", source: str(patch.acquisitionSource) };
      if (ppe) for (const k of ["usefulLifeYears", "residualValue"]) if (k in patch && patch[k] !== "") clean[k] = k === "residualValue" ? round2(patch[k]) : Number(patch[k]) || 0;
      if ("office" in patch && patch.office !== (a.holder?.office || "")) clean.holder = { ...(a.holder || {}), office: patch.office };
      if ("holderName" in patch && (str(patch.holderName) !== (a.holder?.name || "") || str(patch.holderPosition) !== (a.holder?.position || "")))
        clean.holder = { ...(clean.holder || a.holder || {}), name: str(patch.holderName), position: str(patch.holderPosition) };
      if (acct) {
        if ("components" in patch) clean.components = cleanComponents(patch.components);
        const locked = hasPostedDepreciation(a, runs);
        const money = { cost: "cost", dateAcquired: "date acquired", accountCode: "account" };
        for (const [k, label] of Object.entries(money)) {
          if (!(k in patch) || patch[k] === "" || String(patch[k]) === String(a[k] ?? "")) continue;
          if (locked) throw fail(`Depreciation has been posted for this item, so its ${label} can't be corrected here. Use ${k === "accountCode" ? "Reclassify" : "Revalue"} instead.`);
          clean[k] = k === "cost" ? round2(patch[k]) : String(patch[k]);
        }
        if (clean.accountCode && (ppe ? !ppeAccount(clean.accountCode) : !isSxAccount(clean.accountCode))) throw fail("Choose an account of the same kind (PPE or semi-expendable).");
        if ("cost" in clean) clean.unitCost = round2(clean.cost / (Number(a.qty) || 1));
        if (ppe && "depBaseline" in patch) {
          const b = patch.depBaseline;
          if (locked && JSON.stringify(b || null) !== JSON.stringify(a.depBaseline || null)) throw fail("Depreciation has been posted, so the opening accumulated depreciation can't change.");
          clean.depBaseline = b && Number(b.amount) > 0 ? { period: b.period, amount: round2(b.amount) } : null;
          if (clean.depBaseline && !isPeriod(clean.depBaseline.period)) throw fail("Enter the month the opening accumulated depreciation is as of.");
        }
        if (!ppe && "priorAdjustment" in patch) clean.priorAdjustment = round2(patch.priorAdjustment || 0);
      }
      if (ppe) clean.depreciable = isDepreciable({ ...a, ...clean, depreciable: true });
      tx.update(ref, { ...clean, history: [...(a.history || []), stamp("Record corrected", `${note} (${Object.keys(clean).filter(k => k !== "depreciable").join(", ")})`)], updatedAt: serverTimestamp() });
    });
    audit("asset_update", "asset", id, { ...patch, note });
  });
}

/** Revaluation (new appraisal or zonal value): the new cost and residual apply from the effective date — Accounting. */
export function revalueAsset(id, f) {
  return wrap(async () => {
    if (!f.date) throw fail("Enter the effective date.");
    if (!(Number(f.newCost) > 0)) throw fail("Enter the new value.");
    if (!str(f.reason)) throw fail("Enter the reason (appraisal, zonal valuation…).");
    await runTransaction(db, async tx => {
      const ref = doc(db, "assets", id); const a = (await tx.get(ref)).data();
      if (a.itemType !== "ppe") throw fail("Only PPE is revalued.");
      if (a.status === "disposed") throw fail("This item is disposed.");
      const newCost = round2(f.newCost), newResidual = f.newResidual === "" || f.newResidual == null ? round2(a.residualValue) : round2(f.newResidual);
      if (newResidual > newCost) throw fail("The residual value can't be more than the new value.");
      const entry = { date: f.date, oldCost: a.cost, newCost, oldResidual: a.residualValue || 0, newResidual, reason: str(f.reason), ref: str(f.ref), kind: "revaluation", by: me().name, at: new Date().toISOString() };
      tx.update(ref, { cost: newCost, unitCost: round2(newCost / (Number(a.qty) || 1)), residualValue: newResidual, revaluations: [...(a.revaluations || []), entry],
        history: [...(a.history || []), stamp(`Revalued ${a.cost} → ${newCost}`, entry.reason)], updatedAt: serverTimestamp() });
    });
    audit("asset_revalue", "asset", id, f);
  });
}

/** Ledger entry: an adjustment (write-up / write-down; negative lowers the cost) or an impairment loss — Accounting. */
export function addLedgerEntry(id, f) {
  return wrap(async () => {
    if (!["adjustment", "impairment"].includes(f.type)) throw fail("Choose the entry type.");
    if (!f.date) throw fail("Enter the date.");
    const amount = round2(f.amount);
    if (!amount) throw fail("Enter the amount.");
    if (f.type === "impairment" && amount < 0) throw fail("Enter the impairment loss as a positive amount.");
    await runTransaction(db, async tx => {
      const ref = doc(db, "assets", id); const a = (await tx.get(ref)).data();
      const entry = { type: f.type, date: f.date, amount, ref: str(f.ref), note: str(f.note), by: me().name, at: new Date().toISOString() };
      tx.update(ref, { adjustments: [...(a.adjustments || []), entry], history: [...(a.history || []), stamp(f.type === "impairment" ? `Impairment loss ${amount}` : `Adjustment ${amount}`, entry.note)], updatedAt: serverTimestamp() });
    });
    audit("asset_ledger_entry", "asset", id, f);
  });
}
/** Removes a ledger entry recorded by mistake (by its timestamp) — Accounting. */
export function removeLedgerEntry(id, at, reason) {
  return wrap(async () => {
    await runTransaction(db, async tx => {
      const ref = doc(db, "assets", id); const a = (await tx.get(ref)).data();
      const e = (a.adjustments || []).find(x => x.at === at); if (!e) throw fail("Entry not found.");
      tx.update(ref, { adjustments: a.adjustments.filter(x => x.at !== at), history: [...(a.history || []), stamp(`Removed ${e.type} of ${e.amount} dated ${e.date}`, reason)], updatedAt: serverTimestamp() });
    });
    audit("asset_ledger_remove", "asset", id, { at, reason });
  });
}

/** Account reclassification and/or fund transfer, effective from a date (depreciation and reconciliation follow it) — Accounting. */
export function reclassifyAsset(id, f) {
  return wrap(async () => {
    if (!f.date) throw fail("Enter the effective date.");
    if (!str(f.reason)) throw fail("Enter the reason.");
    await runTransaction(db, async tx => {
      const ref = doc(db, "assets", id); const a = (await tx.get(ref)).data();
      const patch = {}, notes = [];
      if (f.accountCode && f.accountCode !== a.accountCode) {
        if (a.itemType === "ppe" ? !ppeAccount(f.accountCode) : !isSxAccount(f.accountCode)) throw fail("Choose an account of the same kind (PPE or semi-expendable).");
        patch.accountCode = f.accountCode;
        patch.accountChanges = [...(a.accountChanges || []), { date: f.date, oldCode: a.accountCode, newCode: f.accountCode, reason: str(f.reason), by: me().name, at: new Date().toISOString() }];
        if (a.itemType === "ppe") patch.depreciable = isDepreciable({ ...a, accountCode: f.accountCode, depreciable: true });
        notes.push(`account ${a.accountCode} → ${f.accountCode}`);
      }
      if (f.fund && f.fund !== a.fund) {
        patch.fund = f.fund;
        patch.fundChanges = [...(a.fundChanges || []), { date: f.date, oldFund: a.fund, newFund: f.fund, reason: str(f.reason), by: me().name, at: new Date().toISOString() }];
        notes.push(`fund ${a.fund} → ${f.fund}`);
      }
      if (!notes.length) throw fail("Choose a different account or fund.");
      tx.update(ref, { ...patch, history: [...(a.history || []), stamp(`Reclassified: ${notes.join("; ")}`, str(f.reason))], updatedAt: serverTimestamp() });
    });
    audit("asset_reclassify", "asset", id, f);
  });
}

/** Brings a disposed item back (disposed by mistake, found again): the earlier disposal stays on record — Accounting. */
export function reactivateAsset(id, f) {
  return wrap(async () => {
    if (!f.date) throw fail("Enter the date.");
    if (!str(f.reason)) throw fail("Enter the reason.");
    await runTransaction(db, async tx => {
      const ref = doc(db, "assets", id); const a = (await tx.get(ref)).data();
      if (a.status !== "disposed") throw fail("Only a disposed item can be reactivated.");
      tx.update(ref, { status: "active", disposal: null, reactivations: [...(a.reactivations || []), { date: f.date, reason: str(f.reason), previousDisposal: a.disposal || null, by: me().name, at: new Date().toISOString() }],
        history: [...(a.history || []), stamp("Reactivated", str(f.reason))], updatedAt: serverTimestamp() });
    });
    audit("asset_reactivate", "asset", id, f);
  });
}

/** Edits the printed details of a PTR / ITR / PRS / RRSP / disposal (signatories, reason, reference) — the items are not touched. */
export function editMovementDetails(id, f) {
  return wrap(async () => {
    const patch = { reason: str(f.reason), ref: str(f.ref), typeOther: str(f.typeOther), ...(f.date ? { date: f.date } : {}),
      approvedBy: { name: str(f.approvedBy?.name), position: str(f.approvedBy?.position) }, issuedBy: { name: str(f.issuedBy?.name), position: str(f.issuedBy?.position) },
      edited: arrayUnion({ by: me().name, at: new Date().toISOString() }), updatedAt: serverTimestamp() };
    await updateDoc(doc(db, "movements", id), patch);
    audit("movement_edit", "movement", id, {});
  });
}

/* ---------------- depreciation and Trial Balance ---------------- */
/** override: { reason } when an administrator posts although the prior month's Trial Balance doesn't tie out. */
/**
 * Administrators: the month the imported opening accumulated depreciation is as of, changed for every PPE item of a fund
 * that has it as `from` (e.g. entered as October at import when PMS was depreciated only to September). The amounts stay.
 * Refused while a depreciation period after `to` is posted in the fund (unpost it first); items with posted
 * depreciation are left as they are. Returns how many changed and how many were left.
 */
export function changeBaselineMonth(fund, from, to) {
  return wrap(async () => {
    if (!isPeriod(from) || !isPeriod(to)) throw fail("Choose both months.");
    if (from === to) throw fail("Choose a different month.");
    const runs = S.d.depr.filter(r => r.fund === fund);
    const after = runs.map(r => r.period).filter(p => p > to).sort();
    if (after.length) throw fail(`Depreciation for ${after.join(", ")} is posted in this fund. Unpost ${after.length === 1 ? "it" : "them, latest first,"} on this page, then change the month.`);
    const items = S.d.assets.filter(a => a.fund === fund && a.itemType === "ppe" && a.depBaseline?.period === from);
    const free = items.filter(a => !hasPostedDepreciation(a, runs));
    if (!free.length) throw fail(`No PPE item in this fund has its opening accumulated depreciation as of ${from}${items.length ? " without depreciation posted" : ""}.`);
    const note = `Opening accumulated depreciation now as of ${to} (was ${from})`;
    for (let i = 0; i < free.length; i += 400) {
      const b = writeBatch(db);
      for (const a of free.slice(i, i + 400))
        b.update(doc(db, "assets", a.id), { depBaseline: { ...a.depBaseline, period: to }, history: [...(a.history || []), stamp(note, "changed for the whole fund by an administrator")], updatedAt: serverTimestamp() });
      await b.commit();
    }
    audit("baseline_month", "assets", fund, { from, to, count: free.length });
    return { changed: free.length, left: items.length - free.length };
  });
}

export function postDepreciation(fund, period, jevNo, preview, override = null) {
  return wrap(async () => {
    if (!String(jevNo || "").trim()) throw fail("Enter the JEV number.");
    if (override && !str(override.reason)) throw fail("Enter the reason for posting without a tied-out Trial Balance.");
    const ref = doc(db, "depreciation", `${fund}_${period}`);
    await runTransaction(db, async tx => {
      if ((await tx.get(ref)).exists()) throw fail(`${period} is already posted.`);
      tx.set(ref, { fund, period, jevNo: jevNo.trim(), amounts: Object.fromEntries(preview.rows.map(r => [r.id, r.amount])),
        byAccount: preview.byAccount, total: preview.total, count: preview.rows.length, postedBy: me(), postedAt: serverTimestamp(),
        ...(override ? { override: { reason: str(override.reason), by: me(), at: new Date().toISOString() } } : {}) });
    });
    audit(override ? "depreciation_post_override" : "depreciation_post", "depreciation", `${fund}_${period}`, { total: preview.total, jevNo, ...(override ? { reason: override.reason } : {}) });
  });
}
export function unpostDepreciation(fund, period) {
  return wrap(async () => { await deleteDoc(doc(db, "depreciation", `${fund}_${period}`)); audit("depreciation_unpost", "depreciation", `${fund}_${period}`, {}); });
}
export function saveTrialBalance(fund, period, accounts, source) {
  return wrap(async () => {
    if (!Object.keys(accounts).length) throw fail("No account lines were found. Each line needs an 8-digit account code, then debit and credit.");
    await setDoc(doc(db, "tbSnapshots", `${fund}_${period}`), { fund, period, accounts, source, enteredBy: me(), enteredAt: serverTimestamp() });
    audit("tb_save", "tb", `${fund}_${period}`, { accounts: Object.keys(accounts).length });
  });
}

/* ---------------- import of existing PMS / IMS records ---------------- */
/** Writes in batches of 400 (Firestore allows 500 per batch). onProgress(done, total). */
export function importAssets(items, onProgress) {
  return wrap(async () => {
    const { writeBatch } = await import("./fb.js");
    for (let i = 0; i < items.length; i += 400) {
      const b = writeBatch(db);
      for (const it of items.slice(i, i + 400)) {
        const { legacyRef, ...a } = it;
        b.set(doc(collection(db, "assets")), {
          ...a, specs: a.specs || "", estimatedLife: "", custodianUid: "", condition: "Serviceable",
          source: { kind: "import", ref: legacyRef || "", importedAt: new Date().toISOString(), by: me().name },
          history: [stamp("Imported from PMS", legacyRef || "")], createdAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
      }
      await b.commit();
      onProgress && onProgress(Math.min(items.length, i + 400), items.length);
    }
    audit("import_assets", "asset", "-", { count: items.length });
  });
}

/** Supplies on hand come in as an approved "beginning balance" AIR per fund (up to 300 lines each), already
 *  posted, so the normal RIS issuance draws from them exactly like from a delivery. */
const itemDocId = d => encodeURIComponent(itemKey(d)).slice(0, 700);
const itemEntry = (l, at) => ({ description: String(l.description || "").trim(), unit: l.unit || "", stockNo: l.stockNo || "", category: l.category || "", accountCode: l.accountCode || "", at: String(at || ""), updatedAt: serverTimestamp() });
/** Administrator: fills the item list from every approved AIR already in the system (run once after updating). */
export function rebuildItemList() {
  return wrap(async () => {
    const { writeBatch } = await import("./fb.js");
    const cat = [...buildItemCatalog([], S.d.airs).values()];
    for (let i = 0; i < cat.length; i += 400) {
      const b = writeBatch(db);
      cat.slice(i, i + 400).forEach(e => b.set(doc(db, "items", itemDocId(e.description)), itemEntry(e, e.at)));
      await b.commit();
    }
    audit("items_rebuild", "items", "-", { count: cat.length });
    return cat.length;
  });
}
export function importStock(items, asOf) {
  return wrap(async () => {
    const byFund = new Map();
    for (const it of items) { if (!byFund.has(it.fund)) byFund.set(it.fund, []); byFund.get(it.fund).push(it); }
    let n = 0;
    for (const [fund, list] of byFund) {
      // a second beginning balance on the same date gets its own number (BB-<date>-2, …)
      const taken = new Set(S.d.airs.filter(a => a.fund === fund).map(a => a.airNo));
      let base = `BB-${asOf}`;
      for (let k = 2; taken.has(base) || taken.has(`${base}-1`); k++) base = `BB-${asOf}-${k}`;
      for (let i = 0; i < list.length; i += 300) {
        const part = list.slice(i, i + 300), seq = i / 300 + 1;
        const lines = part.map((it, k) => ({ id: `bb${seq}-${k}`, description: it.description, specs: "", unit: it.unit, qty: it.qty, unitCost: it.unitCost,
          amount: round2(it.qty * it.unitCost), kind: "supplies", category: "cons", accountCode: it.accountCode, stockNo: it.stockNo, propertyNo: "", usefulLife: "", issuedQty: 0 }));
        await setDoc(doc(collection(db, "airs")), {
          fund, airNo: `${base}${list.length > 300 ? `-${seq}` : ""}`, date: asOf, office: "Beginning balance (imported from IMS)", supplier: "Beginning balance",
          poNo: "", poDate: "", invNo: "", invDate: "", purpose: "Supplies on hand brought over from IMS", imported: true,
          lines, total: linesTotal(lines), status: "approved", endUserUid: S.user.uid, endUserName: me().name, endUserEmail: S.user.email,
          inspection: { dateInspected: asOf, inspectorName: "Imported", inspectedOk: true }, acceptance: { dateReceived: asOf, status: "complete", partialNote: "", custodianName: "" },
          posting: { posted: true, date: asOf, ref: "Beginning balance", remarks: "Imported from IMS", by: me(), at: new Date().toISOString() },
          history: [stamp("Imported from IMS as a beginning balance")], approvedBy: me(), approvedAt: serverTimestamp(), createdAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
        const { writeBatch } = await import("./fb.js"), ib = writeBatch(db);
        lines.forEach(l => ib.set(doc(db, "items", itemDocId(l.description)), itemEntry(l, asOf)));
        await ib.commit();
        n += part.length;
      }
    }
    audit("import_stock", "air", "-", { count: n, asOf });
  });
}

/** PAR / ICS still pending in PMS come in as issued documents without an AIR, with their property, waiting for
 *  Accounting to post them (the property enters the registry then). Their PMS numbers are kept and claimed. */
export function importParIcs(docs, onProgress) {
  return wrap(async () => {
    const { writeBatch } = await import("./fb.js");
    for (let i = 0; i < docs.length; i += 120) {
      const b = writeBatch(db);
      for (const d of docs.slice(i, i + 120)) {
        const ref = doc(collection(db, "issuances")), assetRef = doc(collection(db, "assets")), ppe = d.docType === "par";
        const life = ppe ? (Number(String(d.usefulLife).replace(/[^\d.]/g, "")) || defaultLife(d.accountCode)) : 0;
        const line = { assetId: assetRef.id, airLineId: "", description: d.description, specs: d.specs, unit: d.unit, qty: d.qty, unitCost: d.unitCost, amount: d.amount,
          accountCode: d.accountCode, stockNo: "", propertyNo: d.propertyNo, usefulLife: d.usefulLife, qtyRequested: d.qty };
        b.set(ref, {
          docType: d.docType, number: d.number, fund: d.fund, date: d.date, sxClass: d.sxClass, origin: "pms", legacy: { pmsId: d.pmsId, importedAt: new Date().toISOString(), by: me().name },
          airId: null, airNo: "", endUserUid: "", office: d.recipient.office, supplier: "",
          recipient: d.recipient, issuedBy: d.issuedBy, approvedBy: {}, purpose: "",
          lines: [line], total: d.amount, status: "issued", posting: { posted: false }, createdBy: me(), createdAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
        b.set(assetRef, {
          fund: d.fund, itemType: ppe ? "ppe" : "sx", accountCode: d.accountCode, propertyNo: d.propertyNo, description: d.description, specs: d.specs,
          unit: d.unit, qty: d.qty, unitCost: d.unitCost, cost: d.amount, residualValue: ppe ? residualFor(d.accountCode, d.amount) : 0,
          usefulLifeYears: life, estimatedLife: ppe ? "" : d.usefulLife, depreciable: ppe && !!ppeAccount(d.accountCode)?.depreciable && life > 0,
          dateAcquired: d.dateAcquired || d.date, holder: { ...d.recipient }, custodianUid: "", location: d.recipient.office || "", status: "active", condition: "Serviceable",
          source: { kind: d.docType, docId: ref.id, number: d.number, airId: null, airNo: "", imported: true }, depBaseline: null, disposal: null,
          history: [stamp(`${d.docType.toUpperCase()} ${d.number} brought over from PMS (pending there)`)], createdAt: serverTimestamp(), updatedAt: serverTimestamp()
        });
        b.set(doc(db, "docNumbers", `${d.fund}_${d.docType}_${encodeURIComponent(d.number)}`), { number: d.number, type: d.docType, path: ref.path, by: S.user.uid, at: serverTimestamp() });
      }
      await b.commit();
      onProgress && onProgress(Math.min(docs.length, i + 120), docs.length);
    }
    audit("import_par_ics", "issuance", "-", { count: docs.length });
  });
}

/* ---------------- Construction in Progress and SWA ---------------- */
const cipFields = f => ({ fund: f.fund, accountCode: f.accountCode, cipNo: String(f.cipNo || "").trim(), name: String(f.name || "").trim(), location: String(f.location || "").trim(),
  contractor: String(f.contractor || "").trim(), contractPeriod: String(f.contractPeriod || "").trim(), projectCost: round2(f.projectCost) });

export function saveCip(id, f) {
  return wrap(async () => {
    const data = cipFields(f);
    if (!data.cipNo) throw fail("Enter the CIP No.");
    if (!data.name) throw fail("Enter the name of the project.");
    if (id) await updateDoc(doc(db, "cipProjects", id), { ...data, updatedAt: serverTimestamp(), updatedBy: me() });
    else {
      const ref = await addDoc(collection(db, "cipProjects"), { ...data, status: "in_progress", statusOverride: null, billings: [], completed: null, createdBy: me(), createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      id = ref.id;
    }
    audit("cip_save", "cip", id, { cipNo: data.cipNo });
    return id;
  });
}
export function importCip(projects) {
  return wrap(async () => {
    const { writeBatch } = await import("./fb.js");
    for (let i = 0; i < projects.length; i += 400) {
      const b = writeBatch(db);
      for (const p of projects.slice(i, i + 400))
        b.set(doc(collection(db, "cipProjects")), { ...p, status: "in_progress", statusOverride: null, completed: null, imported: true, createdBy: me(), createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      await b.commit();
    }
    audit("import_cip", "cip", "-", { count: projects.length });
  });
}
export const setCipOverride = (id, v) => wrap(() => updateDoc(doc(db, "cipProjects", id), { statusOverride: v || null, updatedAt: serverTimestamp() }));

/** Adds or edits a billing; matching an SWA locks that SWA to this billing (and releases the one it replaces). */
export function saveBilling(projectId, billingId, entry, swaId) {
  return wrap(async () => {
    if (!entry.date) throw fail("Enter the transaction date.");
    await runTransaction(db, async tx => {
      const pref = doc(db, "cipProjects", projectId); const p = (await tx.get(pref)).data();
      if (p.status === "completed") throw fail("This project was already transferred to PPE.");
      const billings = [...(p.billings || [])];
      const i = billingId ? billings.findIndex(b => b.id === billingId) : -1;
      const old = i >= 0 ? billings[i] : null;
      const prevSwa = old?.swaId || null, nextSwa = swaId || null;
      let swaDoc = null;
      if (nextSwa && nextSwa !== prevSwa) {
        swaDoc = await tx.get(doc(db, "swa", nextSwa));
        if (!swaDoc.exists() || swaDoc.data().matched) throw fail("That SWA is already matched to another billing.");
      }
      const id = old?.id || uidLocal();
      const clean = { id, date: entry.date, ref: String(entry.ref || "").trim(), particulars: String(entry.particulars || "").trim(), remarks: String(entry.remarks || "").trim(),
        ...Object.fromEntries(CIP_COST_FIELDS.map(([k]) => [k, round2(entry[k])])), swaId: nextSwa, swaNo: nextSwa ? (swaDoc?.data().swaNo || old?.swaNo || "") : "", by: me().name, at: new Date().toISOString() };
      if (i >= 0) billings[i] = clean; else billings.push(clean);
      tx.update(pref, { billings, updatedAt: serverTimestamp() });
      if (prevSwa && prevSwa !== nextSwa) tx.update(doc(db, "swa", prevSwa), { matched: false, matchedProjectId: null, matchedBillingId: null, updatedAt: serverTimestamp() });
      if (nextSwa && nextSwa !== prevSwa) tx.update(doc(db, "swa", nextSwa), { matched: true, matchedProjectId: projectId, matchedBillingId: id, updatedAt: serverTimestamp() });
    });
    audit("cip_billing", "cip", projectId, { ref: entry.ref });
  });
}
export function deleteBilling(projectId, billingId) {
  return wrap(async () => {
    await runTransaction(db, async tx => {
      const pref = doc(db, "cipProjects", projectId); const p = (await tx.get(pref)).data();
      if (p.status === "completed") throw fail("This project was already transferred to PPE.");
      const b = (p.billings || []).find(x => x.id === billingId);
      tx.update(pref, { billings: p.billings.filter(x => x.id !== billingId), updatedAt: serverTimestamp() });
      if (b?.swaId) tx.update(doc(db, "swa", b.swaId), { matched: false, matchedProjectId: null, matchedBillingId: null, updatedAt: serverTimestamp() });
    });
    audit("cip_billing_delete", "cip", projectId, {});
  });
}
const uidLocal = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/** Complete → transfer to PPE: the billed total becomes a new PPE record (split into building / road components
 *  when given), or is added to an existing PPE record (road, building, plaza…): either to its cost, depreciated together
 *  with it, or as a record of its own attached to it (parentAssetId), with its own useful life (f.separate). */
export function completeCip(id, f) {
  return wrap(async () => {
    if (!f.date) throw fail("Enter the date completed.");
    if (f.mode === "link") return linkCip(id, f);
    if (f.mode === "subsidy") return subsidyCip(id, f);
    const addTo = f.mode === "add" && f.targetAssetId;
    if (f.mode === "add" && !f.targetAssetId) throw fail("Choose the PPE record to add to.");
    if (!addTo && !ppeAccount(f.accountCode)) throw fail("Choose the PPE account.");
    let assetId = null, parent = null, target = null;
    await runTransaction(db, async tx => {
      const pref = doc(db, "cipProjects", id); const p = (await tx.get(pref)).data();
      if (p.status === "completed") throw fail("Already transferred.");
      const total = cipTotal(p);
      if (total <= 0) throw fail("This project has no billings to transfer yet.");
      if (addTo) {
        const aref = doc(db, "assets", f.targetAssetId); const snap = await tx.get(aref);
        if (!snap.exists()) throw fail("Choose the PPE record to add to.");
        const a = snap.data(); assetId = aref.id;
        if (a.status === "disposed" || a.status === "cancelled") throw fail("That item is disposed.");
        if (a.fund !== p.fund) throw fail("That PPE record is in another fund.");
        if (a.itemType !== "ppe") throw fail("Choose a PPE record.");
        if (f.separate === "1") parent = { id: aref.id, ref: aref, ...a };
        else target = { aref, a };
      }
      if (target) {
        const { aref, a } = target;
        const comp = f.component || (specialGroup(a.accountCode) === "road" ? "pavement" : "");
        const components = { ...(a.components || {}) };
        if (comp) components[comp] = round2((Number(components[comp]) || 0) + total);
        const newCost = round2(a.cost + total), newResidual = comp === "lot" ? round2((a.residualValue || 0) + total) : a.residualValue || 0;
        const entry = { date: f.date, oldCost: a.cost, newCost, oldResidual: a.residualValue || 0, newResidual, reason: `CIP transfer — CIP ${p.cipNo} ${p.name}`, ref: `CIP ${p.cipNo}`, kind: "addition", cipId: id, by: me().name, at: new Date().toISOString() };
        tx.update(aref, { cost: newCost, unitCost: round2(newCost / (Number(a.qty) || 1)), residualValue: newResidual, components, revaluations: [...(a.revaluations || []), entry],
          history: [...(a.history || []), stamp(`Addition from CIP ${p.cipNo}: ${total}`, comp ? `component: ${comp}` : "")], updatedAt: serverTimestamp() });
        tx.update(pref, { status: "completed", completed: { date: f.date, assetId, accountCode: a.accountCode, total, mode: "add", by: me() }, updatedAt: serverTimestamp() });
        return;
      }
      const aref = doc(collection(db, "assets")); assetId = aref.id;
      // an addition depreciated separately: a record of its own on the same account, where the record it is attached to is
      if (parent) Object.assign(f, { accountCode: parent.accountCode, location: parent.location || parent.holder?.office || "", holder: parent.holder?.name || "", components: null, special: null });
      const life = Number(f.life) || defaultLife(f.accountCode);
      const components = cleanComponents(f.components);
      if (components && Math.abs(Object.values(components).reduce((t, v) => t + v, 0) - total) >= 0.01) throw fail(`The components must add up to the billed total (${total}).`);
      tx.set(aref, {
        fund: p.fund, itemType: "ppe", accountCode: f.accountCode, propertyNo: str(f.propertyNo), description: p.name,
        specs: `${parent ? `Addition to ${parent.propertyNo || parent.description} · ` : ""}Transferred from CIP ${p.cipNo}${p.contractor ? ` · ${p.contractor}` : ""}`,
        ...(parent ? { parentAssetId: parent.id } : {}),
        unit: "lot", qty: 1, unitCost: total, cost: total, residualValue: f.residual !== "" && f.residual != null ? round2(f.residual) : residualOf(f.accountCode, total, components),
        usefulLifeYears: life, estimatedLife: "", depreciable: !!ppeAccount(f.accountCode).depreciable && life > 0, dateAcquired: f.date,
        holder: parent ? { ...(parent.holder || {}) } : { name: str(f.holder), position: "", office: str(f.location || p.location) }, custodianUid: parent?.custodianUid || "", location: str(f.location || p.location),
        status: "active", condition: "Serviceable", source: { kind: "cip", docId: id, number: p.cipNo }, depBaseline: null, disposal: null,
        components, special: cleanSpecial(f.special), revaluations: [], adjustments: [],
        history: [stamp(`Transferred from CIP ${p.cipNo} (${p.billings.length} billings)`)], createdAt: serverTimestamp(), updatedAt: serverTimestamp()
      });
      if (parent) tx.update(parent.ref, { history: [...(parent.history || []), stamp(`Addition from CIP ${p.cipNo}: ${total}`, "depreciated separately as its own record")], updatedAt: serverTimestamp() });
      tx.update(pref, { status: "completed", completed: { date: f.date, assetId: aref.id, accountCode: f.accountCode, total, mode: "new", ...(parent ? { parentAssetId: parent.id } : {}), by: me() }, updatedAt: serverTimestamp() });
    });
    audit("cip_complete", "cip", id, { assetId, mode: parent ? "add-separate" : addTo ? "add" : "new" });
    return assetId;
  });
}

/**
 * Accounting corrects the date a CIP project was transferred to PPE. A new PPE record made from it takes the date as its
 * date acquired; an addition to a road moves with it; a link changes only the project. Refused while depreciation is posted
 * for any month from the earlier of the two dates (unpost it first), so no month is skipped or counted twice.
 */
export function changeCipTransferDate(id, date) {
  return wrap(async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) throw fail("Enter the date transferred.");
    let note = "";
    await runTransaction(db, async tx => {
      const pref = doc(db, "cipProjects", id); const p = (await tx.get(pref)).data();
      if (p?.status !== "completed" || !p.completed) throw fail("This project hasn't been transferred yet.");
      const old = p.completed.date;
      if (old === date) throw fail("That is already its date.");
      const lastBilling = (p.billings || []).map(b => String(b.date || "")).sort().at(-1) || "";
      if (p.completed.mode !== "link" && lastBilling && date < lastBilling) throw fail(`The date can't be before its last billing (${lastBilling}).`);
      const from = String(old < date ? old : date).slice(0, 7);
      const posted = S.d.depr.filter(r => r.fund === p.fund && r.period >= from).map(r => r.period).sort();
      if (!["link", "subsidy"].includes(p.completed.mode) && posted.length) throw fail(`Depreciation for ${posted.join(", ")} is posted in this fund. Unpost it on the Depreciation page (latest first), then change the date.`);
      note = `CIP ${p.cipNo}: date transferred ${old} → ${date}`;
      if (p.completed.mode !== "link" && p.completed.assetId) {
        const aref = doc(db, "assets", p.completed.assetId), snap = await tx.get(aref);
        if (snap.exists()) {
          const a = snap.data();
          if (p.completed.mode === "add") tx.update(aref, { revaluations: (a.revaluations || []).map(r => r.cipId === id ? { ...r, date } : r), history: [...(a.history || []), stamp(note)], updatedAt: serverTimestamp() });
          else tx.update(aref, { dateAcquired: date, history: [...(a.history || []), stamp(note)], updatedAt: serverTimestamp() });
        }
      }
      tx.update(pref, { completed: { ...p.completed, date, dateChanges: [...(p.completed.dateChanges || []), { from: old, to: date, by: me().name, at: new Date().toISOString() }] }, updatedAt: serverTimestamp() });
    });
    audit("cip_transfer_date", "cip", id, { date });
  });
}

/** A project built for a barangay or another LGU: given to it as a subsidy, so it is not recorded as PPE. The project
 *  closes with the recipient and reference noted; no asset is made. */
async function subsidyCip(id, f) {
  const recipient = str(f.recipient);
  if (!recipient) throw fail("Enter the barangay or LGU it was given to.");
  await runTransaction(db, async tx => {
    const pref = doc(db, "cipProjects", id); const p = (await tx.get(pref)).data();
    if (p.status === "completed") throw fail("Already transferred.");
    const total = cipTotal(p);
    if (total <= 0) throw fail("This project has no billings to transfer yet.");
    tx.update(pref, { status: "completed", completed: { date: f.date, assetId: null, accountCode: null, total, mode: "subsidy", recipient, ref: str(f.ref), remarks: str(f.remarks), by: me() }, updatedAt: serverTimestamp() });
  });
  audit("cip_complete", "cip", id, { mode: "subsidy" });
  return null;
}

/** A project completed and transferred before PIMS (its PPE record is already in the registry): linked to that record,
 *  which keeps its cost as it is; the project closes. */
async function linkCip(id, f) {
  if (!f.linkAssetId) throw fail("Choose its PPE record in the registry.");
  await runTransaction(db, async tx => {
    const pref = doc(db, "cipProjects", id); const p = (await tx.get(pref)).data();
    if (p.status === "completed") throw fail("Already transferred.");
    const aref = doc(db, "assets", f.linkAssetId); const snap = await tx.get(aref);
    if (!snap.exists() || snap.data().itemType !== "ppe" || snap.data().status === "cancelled") throw fail("Choose its PPE record in the registry.");
    const a = snap.data();
    if (a.fund !== p.fund) throw fail("That PPE record is in another fund.");
    tx.update(aref, { history: [...(a.history || []), stamp(`Linked to CIP ${p.cipNo} ${p.name}`, "transferred before PIMS; its cost is unchanged")], updatedAt: serverTimestamp() });
    tx.update(pref, { status: "completed", completed: { date: f.date, assetId: aref.id, accountCode: a.accountCode, total: cipTotal(p), mode: "link", by: me() }, updatedAt: serverTimestamp() });
  });
  audit("cip_complete", "cip", id, { assetId: f.linkAssetId, mode: "link" });
  return f.linkAssetId;
}

/** Undo a link: a project closed with "Already in the registry — link its PPE record" by mistake opens again, with its
 *  billings, to be transferred the right way. The link changed no cost, so only the project and a note on the record change. */
export function unlinkCip(id) {
  return wrap(async () => {
    await runTransaction(db, async tx => {
      const pref = doc(db, "cipProjects", id); const p = (await tx.get(pref)).data();
      if (p?.status !== "completed" || p.completed?.mode !== "link") throw fail("Only a project linked to its PPE record can be undone.");
      const aref = doc(db, "assets", p.completed.assetId), snap = await tx.get(aref);
      if (snap.exists()) tx.update(aref, { history: [...(snap.data().history || []), stamp(`Link to CIP ${p.cipNo} ${p.name} undone`, "the project is open again; its cost is unchanged")], updatedAt: serverTimestamp() });
      tx.update(pref, { status: "in_progress", completed: null,
        unlinks: [...(p.unlinks || []), { assetId: p.completed.assetId, date: p.completed.date, by: me().name, at: new Date().toISOString() }], updatedAt: serverTimestamp() });
    });
    audit("cip_unlink", "cip", id, {});
  });
}

/* For Posting remarks: one document per remark (key "air:ID", "doc:ID", …). Its author edits or deletes it; anyone of the
   GSO or Accounting marks it resolved (or reopens it). Remarks saved the first way (a list per row) are moved over once. */
const noteText = text => { const t = String(text || "").trim().slice(0, 500); if (!t) throw fail("Write the remark."); return t; };
export const addPostingNote = (key, text) => wrap(async () => {
  const t = noteText(text);
  await addDoc(collection(db, "postingNotes"), { key, uid: S.user.uid, name: me().name, role: S.account?.role || "", text: t, at: new Date().toISOString(), editedAt: null, resolved: null });
});
export const editPostingNote = (id, text) => wrap(async () => { const t = noteText(text); await updateDoc(doc(db, "postingNotes", id), { text: t, editedAt: new Date().toISOString() }); });
export const resolvePostingNote = (id, on) => wrap(() => updateDoc(doc(db, "postingNotes", id), { resolved: on ? { uid: S.user.uid, name: me().name, at: new Date().toISOString() } : null }));
export const deletePostingNote = id => wrap(() => deleteDoc(doc(db, "postingNotes", id)));
/** A row's remarks saved as a list (before remarks could be edited): each becomes a remark of its own, by the same author. */
export function convertPostingNotes(old) {
  return runTransaction(db, async tx => {
    const ref = doc(db, "postingNotes", old.id), cur = await tx.get(ref);
    if (!cur.exists() || cur.data().converted || !Array.isArray(cur.data().notes)) return;
    const notes = cur.data().notes, targets = notes.map((_, i) => doc(db, "postingNotes", `${old.id}__${i}`));
    const have = []; for (const t of targets) have.push((await tx.get(t)).exists());
    notes.forEach((n, i) => { if (!have[i]) tx.set(targets[i], { key: cur.data().key, uid: n.uid, name: n.name || "", role: n.role || "", text: n.text, at: n.at, editedAt: null, resolved: null, legacyOf: old.id, orig: n }); });
    tx.update(ref, { converted: true });
  }).catch(() => {});
}

/** Releases an SWA from the billing it was matched to (the billing stays, without the SWA). */
export function unmatchSwa(swaId) {
  return wrap(async () => {
    await runTransaction(db, async tx => {
      const sref = doc(db, "swa", swaId); const w = (await tx.get(sref)).data();
      if (!w?.matched) throw fail("This SWA isn't matched.");
      if (w.matchedProjectId) {
        const pref = doc(db, "cipProjects", w.matchedProjectId); const p = (await tx.get(pref)).data();
        if (p?.status === "completed") throw fail("That project was already transferred to PPE, so its billings are closed.");
        if (p) tx.update(pref, { billings: (p.billings || []).map(b => b.swaId === swaId ? { ...b, swaId: null, swaNo: "" } : b), updatedAt: serverTimestamp() });
      }
      tx.update(sref, { matched: false, matchedProjectId: null, matchedBillingId: null, updatedAt: serverTimestamp() });
    });
    audit("swa_unmatch", "swa", swaId, {});
  });
}

export function saveSwa(id, f) {
  return wrap(async () => {
    const data = { fund: f.fund, date: f.date, cipNo: String(f.cipNo || "").trim(), swaNo: String(f.swaNo || "").trim(), contractor: String(f.contractor || "").trim(),
      cost: round2(f.cost), percent: f.percent === "" || f.percent == null ? null : round2(f.percent), particulars: String(f.particulars || "").trim(), docLink: String(f.docLink || "").trim(), remarks: String(f.remarks || "").trim() };
    if (!data.swaNo) throw fail("Enter the SWA No.");
    if (data.docLink && !/^https?:\/\//i.test(data.docLink)) throw fail("The document link must start with https://");
    if (id) await updateDoc(doc(db, "swa", id), { ...data, updatedAt: serverTimestamp() });
    else id = (await addDoc(collection(db, "swa"), { ...data, matched: false, matchedProjectId: null, matchedBillingId: null, createdBy: me(), createdAt: serverTimestamp(), updatedAt: serverTimestamp() })).id;
    audit("swa_save", "swa", id, { swaNo: data.swaNo });
    return id;
  });
}
export const deleteSwa = id => wrap(() => deleteDoc(doc(db, "swa", id)));
/** Data Import: brings in many SWAs at once, each unmatched (Accounting matches them to CIP billings as usual). */
export function importSwa(swas) {
  return wrap(async () => {
    const { writeBatch } = await import("./fb.js");
    for (let i = 0; i < swas.length; i += 400) {
      const b = writeBatch(db);
      for (const w of swas.slice(i, i + 400))
        b.set(doc(collection(db, "swa")), { ...w, matched: false, matchedProjectId: null, matchedBillingId: null, imported: true, createdBy: me(), createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      await b.commit();
    }
    audit("import_swa", "swa", "-", { count: swas.length });
  });
}

/* ---------------- History of Repair ---------------- */
/** End-Users record repairs of property under their name; the GSO verifies (or returns) them. */
/**
 * Saves a repair. Before the pre-repair inspection it is the request (complaints / defects, parts to repair or replace);
 * once approved for repair, the job order (supplier, invoice, spare parts and labor) is recorded and the repair goes to
 * the GSO for the post-repair inspection.
 */
export function saveRepair(id, f, asset) {
  return wrap(async () => {
    const cur = id ? S.d.repairs.find(x => x.id === id) : null, stage = repairStage(cur);
    const parts = (f.parts || []).map(l => ({ qty: Number(l.qty) || 0, unit: String(l.unit || "").trim(), description: String(l.description || "").trim(), cost: round2(l.cost), remarks: String(l.remarks || "").trim() }))
      .filter(l => l.description || l.cost || l.qty);
    if (!asset) throw fail("Choose the item to be repaired.");
    const t = k => String(f[k] || "").trim();
    if (stage === "request" && !t("complaints")) throw fail("Describe the complaints / defects.");
    if (stage === "repair") {
      if (!t("jobOrderNo")) throw fail("Enter the Job Order No.");
      if (!f.jobOrderDate) throw fail("Enter the Job Order date.");
      if (!parts.length) throw fail("Add at least one spare part, material or labor line.");
    }
    const data = {
      fund: asset.fund, assetId: asset.id, propertyNo: asset.propertyNo || "", description: asset.description,
      makeModel: t("makeModel"), unitSerialNo: t("unitSerialNo"), engineSerialNo: t("engineSerialNo"), plateNo: t("plateNo"),
      endUser: t("endUser"), designation: t("designation"), office: t("office"),
      complaints: t("complaints"), partsToRepair: t("partsToRepair"), lastRepair: t("lastRepair"),
      jobOrderNo: t("jobOrderNo"), jobOrderDate: f.jobOrderDate || "", invoiceNo: t("invoiceNo"), invoiceDate: f.invoiceDate || "", supplier: t("supplier"),
      nature: t("nature"), parts, totalCost: repairTotal({ parts }),
      // the CAR whose items (marked for the History of Repair) this repair includes
      ccarId: t("ccarId"), ccarNo: (S.d.ccars || []).find(c => c.id === t("ccarId"))?.number || "", preparedBy: { name: t("preparedBy"), position: t("preparedByPos") },
      notedBy: { name: t("notedBy"), position: t("notedByPos") }, status: stage === "request" ? "requested" : "repaired", updatedAt: serverTimestamp()
    };
    if (id) await updateDoc(doc(db, "repairs", id), data);
    else id = (await addDoc(collection(db, "repairs"), { ...data, endUserUid: asset.custodianUid === S.user.uid ? S.user.uid : (asset.custodianUid || ""), encodedBy: me(), createdAt: serverTimestamp() })).id;
    audit(stage === "request" ? "repair_request" : "repair_save", "repair", id, { jobOrderNo: data.jobOrderNo, total: data.totalCost });
    return id;
  });
}
/**
 * The GSO's inspections. which: "pre" (before the repair: approve it, or return the request) or "post" (after the repair:
 * accept it for Accounting posting — with a Waste Materials Report if parts were replaced — or return it).
 * f: { findings, inspector, date, wmr? }
 */
export function inspectRepair(id, which, approve, f) {
  return wrap(async () => {
    const r = S.d.repairs.find(x => x.id === id);
    if (!r) throw fail("This repair no longer exists.");
    const okFrom = which === "pre" ? ["requested"] : ["repaired", "submitted"];
    if (!okFrom.includes(r.status)) throw fail(which === "pre" ? "Only a requested repair gets a pre-repair inspection." : "Only a repair with its job order gets a post-repair inspection.");
    if (!String(f.findings || "").trim()) throw fail("Write the findings / observations.");
    if (!f.date) throw fail("Enter the date of the inspection.");
    const ins = { findings: String(f.findings).trim(), inspector: String(f.inspector || "").trim(), date: f.date, approved: !!approve, by: me(), at: new Date().toISOString() };
    const patch = { [which === "pre" ? "preInspection" : "postInspection"]: ins, status: approve ? (which === "pre" ? "preinspected" : "inspected") : "returned",
      gsoRemarks: approve ? "" : ins.findings, reviewedBy: me(), reviewedAt: serverTimestamp(), updatedAt: serverTimestamp() };
    if (which === "post") {
      const items = (f.wmr?.items || []).map(l => ({ qty: Number(l.qty) || 0, unit: String(l.unit || "").trim(), description: String(l.description || "").trim(),
        orNo: String(l.orNo || "").trim(), orDate: l.orDate || "", amount: round2(l.amount) })).filter(l => l.description);
      patch.wmr = items.length ? { items, placeOfStorage: String(f.wmr.placeOfStorage || "").trim(), date: f.wmr.date || f.date, disposal: f.wmr.disposal || "", transferredTo: String(f.wmr.transferredTo || "").trim() } : null;
    }
    await updateDoc(doc(db, "repairs", id), patch);
    audit(`repair_${which}_inspection`, "repair", id, { approve });
  });
}
export const deleteRepair = id => wrap(() => deleteDoc(doc(db, "repairs", id)));
/** The GSO verifies a repair Accounting has posted: it is added to the item's history. */
export function reviewRepair(id, verify, remarks, verifiedBy) {
  return wrap(async () => {
    await runTransaction(db, async tx => {
      const rref = doc(db, "repairs", id); const r = (await tx.get(rref)).data();
      if (r.status !== "posted") throw fail("A repair is verified after Accounting posts it.");
      const aref = doc(db, "assets", r.assetId); const a = (await tx.get(aref)).data();
      tx.update(rref, { status: "verified", gsoRemarks: remarks || "", verifiedBy, reviewedBy: me(), reviewedAt: serverTimestamp(), updatedAt: serverTimestamp() });
      if (a) tx.update(aref, { history: [...(a.history || []), stamp(`Repaired — JO ${r.jobOrderNo} (₱${r.totalCost.toLocaleString("en-PH", { minimumFractionDigits: 2 })})`, r.nature || r.parts.map(l => l.description).join(", "))], updatedAt: serverTimestamp() });
    });
    audit("repair_verify", "repair", id, { remarks });
  });
}

export { remainingQty };

// ---------------- clearing the records (Super Administrator) ----------------
// Everything recorded in the app. Users, invitations, settings and the audit trail are kept.
export const RECORD_COLLECTIONS = ["airs", "issuances", "assets", "movements", "repairs", "cipProjects", "swa", "depreciation", "tbSnapshots", "attachments", "items", "docNumbers", "counters", "rsmis", "ccars"];

/** Deletes every record in RECORD_COLLECTIONS (attachments with their file chunks); onStep(name, count) after each. */
export async function clearRecords(onStep = () => {}) {
  if (!isSuper()) throw fail("Only the Super Administrator can clear the recorded data.");
  return wrap(async () => {
    let total = 0;
    for (const name of RECORD_COLLECTIONS) {
      const snap = await getDocs(collection(db, name)), refs = [];
      for (const d of snap.docs) {
        if (name === "attachments") (await getDocs(collection(db, "attachments", d.id, "chunks"))).forEach(c => refs.push(c.ref));
        refs.push(d.ref);
      }
      for (let i = 0; i < refs.length; i += 400) { const b = writeBatch(db); refs.slice(i, i + 400).forEach(r => b.delete(r)); await b.commit(); }
      total += snap.size; onStep(name, snap.size);
    }
    await audit("records cleared", "app", "records", { deleted: total });
    return total;
  });
}
