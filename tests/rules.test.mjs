// Security-rules tests on the Firestore emulator (needs Java 11+):  npm run test:rules
import { test, before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { initializeTestEnvironment, assertSucceeds, assertFails } from "@firebase/rules-unit-testing";
import { doc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection, query, where, runTransaction, addDoc } from "firebase/firestore";

let env;
const ctx = (uid, email = `${uid}@x.com`, verified = true) => env.authenticatedContext(uid, { email, email_verified: verified }).firestore();
const USERS = {
  sa: { role: "superadmin", status: "active" }, ad: { role: "admin", status: "active" }, ad2: { role: "admin", status: "active" },
  gso: { role: "gso", status: "active" }, acc: { role: "accounting", status: "active" },
  eu: { role: "enduser", status: "active" }, eu2: { role: "enduser", status: "active" },
  pend: { role: "enduser", status: "pending" }, off: { role: "gso", status: "disabled" }
};
const line = (o = {}) => ({ id: "L1", description: "Laptop", unit: "unit", qty: 2, unitCost: 65000, amount: 130000, category: "ppe", accountCode: "10705030", issuedQty: 0, ...o });
const baseAir = (o = {}) => ({ fund: "GF", airNo: "2026-10-0001", date: "2026-10-01", office: "MHO", supplier: "ABC", endUserUid: "eu", status: "submitted", lines: [line()], total: 130000, history: [], ...o });
const baseDoc = (o = {}) => ({ docType: "par", number: "2026-10-0001", fund: "GF", airId: "A_APPR", airNo: "2026-10-0002", endUserUid: "eu", status: "issued", posting: { posted: false }, lines: [], total: 0, ...o });

before(async () => {
  env = await initializeTestEnvironment({ projectId: "demo-pmsims", firestore: { rules: readFileSync("firestore.rules", "utf8"), host: "127.0.0.1", port: 8080 } });
});
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async c => {
    const d = c.firestore();
    for (const [uid, u] of Object.entries(USERS)) await setDoc(doc(d, `users/${uid}`), { uid, email: `${uid}@x.com`, displayName: uid, ...u });
    await setDoc(doc(d, "airs/A_SUB"), baseAir());
    await setDoc(doc(d, "airs/A_APPR"), baseAir({ airNo: "2026-10-0002", status: "approved", lines: [line(), line({ id: "L2", category: "cons", accountCode: "10404010", qty: 10, unitCost: 250, stockNo: "OS-1" })] }));
    await setDoc(doc(d, "airs/A_DRAFT"), baseAir({ airNo: "", status: "draft" }));
    await setDoc(doc(d, "airs/A_OTHER"), baseAir({ endUserUid: "eu2", airNo: "2026-10-0003" }));
    await setDoc(doc(d, "issuances/D1"), baseDoc());
    await setDoc(doc(d, "issuances/D_OTHER"), baseDoc({ endUserUid: "eu2", number: "2026-10-0009" }));
    await setDoc(doc(d, "counters/GF_AIR_2026-10"), { seq: 3 });
    await setDoc(doc(d, "settings/app"), { entityName: "Candoni" });
  });
});
after(async () => { await env?.cleanup(); });

let anonDb;
const anon = () => (anonDb ??= env.unauthenticatedContext().firestore());

test("signed-out users can read nothing", async () => {
  const d = anon();
  await assertFails(getDoc(doc(d, "airs/A_SUB")));
  await assertFails(getDoc(doc(d, "settings/app")));
});

test("registration: only as a pending end-user; the designated email may claim Super Administrator", async () => {
  await assertSucceeds(setDoc(doc(ctx("new"), "users/new"), { uid: "new", email: "new@x.com", role: "enduser", status: "pending" }));
  await assertFails(setDoc(doc(ctx("new2"), "users/new2"), { uid: "new2", email: "new2@x.com", role: "gso", status: "pending" }));
  await assertFails(setDoc(doc(ctx("new3"), "users/new3"), { uid: "new3", email: "new3@x.com", role: "enduser", status: "active" }));
  await assertFails(setDoc(doc(ctx("new4"), "users/other"), { uid: "other", email: "new4@x.com", role: "enduser", status: "pending" }));
  await assertSucceeds(setDoc(doc(ctx("boss", "npp@mgocandoniaccounting.org"), "users/boss"), { uid: "boss", email: "npp@mgocandoniaccounting.org", role: "superadmin", status: "active" }));
  await assertFails(setDoc(doc(ctx("fake", "npp@mgocandoniaccounting.org", false), "users/fake"), { uid: "fake", email: "npp@mgocandoniaccounting.org", role: "superadmin", status: "active" }));
  await assertFails(setDoc(doc(ctx("x", "someone@x.com"), "users/x"), { uid: "x", email: "someone@x.com", role: "superadmin", status: "active" }));
});

test("users: pending users can't promote themselves; admins manage roles within their limits", async () => {
  await assertFails(updateDoc(doc(ctx("pend"), "users/pend"), { status: "active" }));
  await assertFails(updateDoc(doc(ctx("eu"), "users/eu"), { role: "gso" }));
  await assertSucceeds(updateDoc(doc(ctx("eu"), "users/eu"), { contact: "0917", updatedAt: 1 }));
  await assertFails(updateDoc(doc(ctx("eu"), "users/eu"), { office: "MTO", updatedAt: 1 }), "office is set by an administrator");
  await assertFails(getDoc(doc(ctx("eu"), "users/gso")));
  await assertSucceeds(getDocs(collection(ctx("ad"), "users")));
  await assertSucceeds(updateDoc(doc(ctx("ad"), "users/pend"), { role: "gso", status: "active" }));
  await assertFails(updateDoc(doc(ctx("ad"), "users/eu"), { role: "admin" }));
  await assertFails(updateDoc(doc(ctx("ad"), "users/ad2"), { status: "disabled" }));
  await assertFails(updateDoc(doc(ctx("ad"), "users/ad"), { role: "superadmin" }));
  await assertSucceeds(updateDoc(doc(ctx("sa"), "users/ad2"), { status: "disabled" }));
  await assertSucceeds(updateDoc(doc(ctx("sa"), "users/eu"), { role: "admin" }));
  await assertFails(updateDoc(doc(ctx("gso"), "users/pend"), { role: "gso", status: "active" }));
  await assertFails(deleteDoc(doc(ctx("sa"), "users/eu")));
});

test("end-users see only their own AIRs and documents", async () => {
  const d = ctx("eu");
  await assertSucceeds(getDocs(query(collection(d, "airs"), where("endUserUid", "==", "eu"))));
  await assertFails(getDocs(collection(d, "airs")));
  await assertFails(getDoc(doc(d, "airs/A_OTHER")));
  await assertSucceeds(getDocs(query(collection(d, "issuances"), where("endUserUid", "==", "eu"))));
  await assertFails(getDoc(doc(d, "issuances/D_OTHER")));
  await assertSucceeds(getDocs(collection(ctx("gso"), "airs")));
  await assertSucceeds(getDocs(collection(ctx("acc"), "issuances")));
  await assertFails(getDocs(query(collection(ctx("pend"), "airs"), where("endUserUid", "==", "pend"))));
  await assertFails(getDocs(collection(ctx("off"), "airs")));
});

test("end-user encodes, submits and edits only drafts or returned AIRs", async () => {
  const d = ctx("eu");
  await assertSucceeds(setDoc(doc(d, "airs/N1"), baseAir({ airNo: "", status: "draft" })));
  await assertFails(setDoc(doc(d, "airs/N2"), baseAir({ endUserUid: "eu2", airNo: "", status: "draft" })));
  await assertFails(setDoc(doc(d, "airs/N3"), baseAir({ status: "approved" })));
  await assertSucceeds(setDoc(doc(d, "airs/N4"), baseAir({ airNo: "", status: "submitted" })), "submitted without a number: the GSO gives it");
  await assertFails(setDoc(doc(d, "airs/N4b"), baseAir({ airNo: "2026-10-0050", status: "submitted" })), "End-Users don't number AIRs");
  await assertFails(setDoc(doc(d, "airs/N5"), baseAir({ status: "submitted", inspection: { inspectedOk: true } })));
  await assertFails(setDoc(doc(d, "airs/N6"), baseAir({ fund: "XX", airNo: "", status: "draft" })));
  await assertFails(updateDoc(doc(d, "airs/A_DRAFT"), { airNo: "2026-10-0004", status: "submitted" }));
  await assertSucceeds(updateDoc(doc(d, "airs/A_DRAFT"), { status: "submitted" }));
  await assertFails(updateDoc(doc(d, "airs/A_SUB"), { supplier: "Changed" }));
  await assertFails(updateDoc(doc(d, "airs/A_APPR"), { status: "submitted" }));
  // the GSO encodes Delivery Reports too (the user's decision), under their own name, and may inspect their own
  await assertSucceeds(setDoc(doc(ctx("gso"), "airs/N7"), baseAir({ endUserUid: "gso", airNo: "", status: "draft" })));
  await assertFails(setDoc(doc(ctx("gso"), "airs/N8"), baseAir({ endUserUid: "eu", airNo: "", status: "draft" })), "never in someone else's name");
  await assertSucceeds(updateDoc(doc(ctx("gso"), "airs/N7"), { status: "submitted" }));
});

test("a submitted or returned AIR keeps its number and fund", async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "airs/A_RET"), baseAir({ status: "returned" })));
  const d = ctx("eu");
  await assertFails(updateDoc(doc(d, "airs/A_RET"), { airNo: "2026-10-0099", status: "submitted" }));
  await assertFails(updateDoc(doc(d, "airs/A_RET"), { fund: "SEF", status: "submitted" }));
  await assertSucceeds(updateDoc(doc(d, "airs/A_RET"), { supplier: "Fixed", status: "submitted" }));
});

test("the GSO edits the whole AIR while it is with the GSO; status, number and fund stay", async () => {
  const g = ctx("gso"), e = ctx("eu"), acc = ctx("acc");
  await assertSucceeds(updateDoc(doc(g, "airs/A_SUB"), { supplier: "Corrected supplier", poNo: "PO-9", total: 1 }), "GSO edits a submitted AIR");
  await assertSucceeds(updateDoc(doc(g, "airs/A_APPR"), { invNo: "SI-9", office: "Municipal Health Office" }), "GSO edits an approved AIR");
  await assertFails(updateDoc(doc(g, "airs/A_SUB"), { supplier: "X", fund: "SEF" }), "not its fund in the same save");
  await assertFails(updateDoc(doc(g, "airs/A_APPR"), { supplier: "X", airNo: "2026-10-0099" }), "not its number");
  await assertFails(updateDoc(doc(g, "airs/A_DRAFT"), { supplier: "X" }), "not an End-User's draft");
  await assertFails(updateDoc(doc(e, "airs/A_SUB"), { supplier: "X" }), "the End-User cannot once submitted");
  await assertFails(updateDoc(doc(acc, "airs/A_SUB"), { supplier: "X" }), "Accounting cannot");
});

test("an issued AIR edited by the GSO: its unposted documents follow; never once posted", async () => {
  const g = ctx("gso");
  await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "airs/A_APPR"), { status: "issued" }));
  await assertSucceeds(updateDoc(doc(g, "airs/A_APPR"), { supplier: "Corrected", total: 2 }), "the issued AIR");
  await assertSucceeds(updateDoc(doc(g, "issuances/D1"), { supplier: "Corrected", office: "X", lines: [{ description: "Laptop", unitCost: 2 }], total: 2 }), "its PAR follows");
  await assertFails(updateDoc(doc(g, "issuances/D1"), { recipient: { name: "Someone else" } }), "not the recipient");
  await assertFails(updateDoc(doc(g, "issuances/D1"), { number: "2026-10-0777", supplier: "Y" }), "not the number");
  await assertFails(updateDoc(doc(ctx("acc"), "issuances/D1"), { supplier: "Y" }), "Accounting does not");
  await assertFails(updateDoc(doc(ctx("eu"), "issuances/D1"), { supplier: "Y" }), "the End-User does not");
  await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "issuances/D1"), { posting: { posted: true } }));
  await assertFails(updateDoc(doc(g, "issuances/D1"), { supplier: "Z" }), "posted: no more");
});

test("the GSO's AIR edit changes a property record's account while its PAR / ICS is not posted", async () => {
  const g = ctx("gso");
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "assets/AC1"), asset({ source: { kind: "par", docId: "D1", number: "2026-10-0001" } })));
  await assertSucceeds(updateDoc(doc(g, "assets/AC1"), { accountCode: "10705020", residualValue: 1, usefulLifeYears: 10, depreciable: true }), "PAR not posted");
  await assertFails(updateDoc(doc(g, "assets/AC1"), { accountCode: "10705030", fund: "SEF" }), "never the fund with it");
  await assertFails(updateDoc(doc(ctx("eu"), "assets/AC1"), { accountCode: "10705030" }), "the End-User does not");
  await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "issuances/D1"), { posting: { posted: true } }));
  await assertFails(updateDoc(doc(g, "assets/AC1"), { accountCode: "10705030" }), "PAR posted: Accounting reclassifies");
});

test("Accounting changes the accounts of an unposted AIR and its documents; never once posted", async () => {
  const acc = ctx("acc");
  await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "airs/A_APPR"), { status: "issued" }));
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "assets/AC2"), asset({ source: { kind: "par", docId: "D1", number: "2026-10-0001" } })));
  await assertSucceeds(updateDoc(doc(acc, "airs/A_APPR"), { lines: [{ id: "L1", accountCode: "10705020" }], history: [] }), "the AIR's items");
  await assertSucceeds(updateDoc(doc(acc, "issuances/D1"), { lines: [{ airLineId: "L1", accountCode: "10705020" }], history: [] }), "its PAR's items");
  await assertSucceeds(updateDoc(doc(acc, "assets/AC2"), { accountCode: "10705020", residualValue: 1 }), "the property record");
  await assertFails(updateDoc(doc(acc, "airs/A_APPR"), { lines: [], supplier: "X" }), "not the supplier");
  await assertFails(updateDoc(doc(acc, "issuances/D1"), { lines: [], recipient: { name: "X" } }), "not the recipient");
  await assertFails(updateDoc(doc(ctx("eu"), "airs/A_APPR"), { lines: [] }), "the End-User does not");
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore(); await updateDoc(doc(d, "airs/A_APPR"), { posting: { posted: true } }); await updateDoc(doc(d, "issuances/D1"), { posting: { posted: true } }); });
  await assertFails(updateDoc(doc(acc, "airs/A_APPR"), { lines: [{ id: "L1", accountCode: "10705030" }] }), "posted AIR: no");
  await assertFails(updateDoc(doc(acc, "issuances/D1"), { lines: [{ airLineId: "L1", accountCode: "10705030" }] }), "posted PAR: no");
  await assertSucceeds(updateDoc(doc(acc, "airs/A_APPR"), { posting: { posted: false } }), "unposting still works");
});

test("For Posting remarks: added under one's own name, edited / deleted by the author, resolved by the GSO or Accounting", async () => {
  const n = (uid, text) => ({ key: "air:A1", uid, name: uid, role: "", text, at: "2026-12-10", editedAt: null, resolved: null });
  const g = ctx("gso"), a = ctx("acc");
  await assertSucceeds(setDoc(doc(g, "postingNotes/R1"), n("gso", "Waiting for the invoice")), "GSO adds");
  await assertFails(setDoc(doc(a, "postingNotes/R2"), n("gso", "as GSO")), "never under someone else's name");
  await assertFails(setDoc(doc(ctx("eu"), "postingNotes/R3"), n("eu", "hi")), "not End-Users");
  await assertFails(getDoc(doc(ctx("eu"), "postingNotes/R1")), "End-Users don't read them");
  await assertSucceeds(updateDoc(doc(g, "postingNotes/R1"), { text: "Invoice received", editedAt: "2026-12-11" }), "the author edits");
  await assertFails(updateDoc(doc(a, "postingNotes/R1"), { text: "changed", editedAt: "2026-12-11" }), "others don't edit it");
  await assertSucceeds(updateDoc(doc(a, "postingNotes/R1"), { resolved: { uid: "acc", name: "acc", at: "2026-12-11" } }), "Accounting marks it resolved");
  await assertFails(updateDoc(doc(a, "postingNotes/R1"), { resolved: { uid: "gso", name: "gso", at: "x" } }), "resolved only in one's own name");
  await assertSucceeds(updateDoc(doc(g, "postingNotes/R1"), { resolved: null }), "the GSO reopens it");
  await assertFails(deleteDoc(doc(a, "postingNotes/R1")), "others don't delete it");
  await assertSucceeds(deleteDoc(doc(g, "postingNotes/R1")), "the author deletes it");
  // a list saved the first way: each remark moves over under its own author
  const old = { uid: "gso", name: "gso", role: "gso", text: "Old remark", at: "2026-12-09" };
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), "postingNotes/air_A9"), { key: "air:A9", notes: [old] }); });
  await assertSucceeds(setDoc(doc(a, "postingNotes/air_A9__0"), { key: "air:A9", uid: "gso", name: "gso", role: "gso", text: "Old remark", at: old.at, editedAt: null, resolved: null, legacyOf: "air_A9", orig: old }), "moved over by anyone of them");
  await assertFails(setDoc(doc(a, "postingNotes/air_A9__1"), { key: "air:A9", uid: "gso", name: "gso", role: "gso", text: "Made up", at: old.at, editedAt: null, resolved: null, legacyOf: "air_A9", orig: { ...old, text: "Made up" } }), "never a remark that wasn't there");
  await assertSucceeds(updateDoc(doc(a, "postingNotes/air_A9"), { converted: true }), "the list is marked moved over");
});

test("a transferred CIP project: Accounting corrects only its date transferred", async () => {
  const done = { date: "2025-10-28", assetId: "A1", accountCode: "10703050", total: 100, mode: "new", by: { uid: "acc" } };
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), "cipProjects/CPX"), { fund: "GF", accountCode: "10710020", cipNo: "1", name: "x", status: "completed", billings: [], completed: done }); });
  const a = ctx("acc");
  await assertSucceeds(updateDoc(doc(a, "cipProjects/CPX"), { completed: { ...done, date: "2026-11-01", dateChanges: [{ from: "2025-10-28", to: "2026-11-01" }] } }), "the date");
  await assertFails(updateDoc(doc(a, "cipProjects/CPX"), { completed: { ...done, total: 999 } }), "never the amount");
  await assertFails(updateDoc(doc(a, "cipProjects/CPX"), { name: "renamed" }), "nothing else once transferred");
  await assertFails(updateDoc(doc(ctx("gso"), "cipProjects/CPX"), { completed: { ...done, date: "2026-11-02" } }), "only Accounting");
});

test("a CIP project linked by mistake: Accounting undoes the link, and only a link", async () => {
  const link = { date: "2026-11-03", assetId: "A1", accountCode: "10703990", total: 100, mode: "link", by: { uid: "acc" } };
  const base = { fund: "GF", accountCode: "10710020", cipNo: "1", name: "x", status: "completed", billings: [] };
  await env.withSecurityRulesDisabled(async c => { const fs = c.firestore(); await setDoc(doc(fs, "cipProjects/CPL"), { ...base, completed: link });
    await setDoc(doc(fs, "cipProjects/CPN"), { ...base, completed: { ...link, mode: "new" } }); });
  const undo = { status: "in_progress", completed: null, unlinks: [{ assetId: "A1" }] };
  await assertFails(updateDoc(doc(ctx("gso"), "cipProjects/CPL"), undo), "only Accounting");
  await assertFails(updateDoc(doc(ctx("acc"), "cipProjects/CPL"), { ...undo, name: "renamed" }), "nothing else with it");
  await assertFails(updateDoc(doc(ctx("acc"), "cipProjects/CPN"), undo), "never a transfer that moved its cost");
  await assertSucceeds(updateDoc(doc(ctx("acc"), "cipProjects/CPL"), undo), "the link");
});

test("a cancelled document's number can be used again: its claim moves", async () => {
  const g = ctx("gso");
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
    await setDoc(doc(d, "issuances/OLD1"), baseDoc({ docType: "ics", number: "SPHV-2026-02-0002", status: "cancelled", origin: "pms", airId: null }));
    await setDoc(doc(d, "issuances/LIVE1"), baseDoc({ docType: "ics", number: "SPHV-2026-02-0003" }));
    await setDoc(doc(d, "docNumbers/GF_ics_SPHV-2026-02-0002"), { number: "SPHV-2026-02-0002", type: "ics", path: "issuances/OLD1", by: "x" });
    await setDoc(doc(d, "docNumbers/GF_ics_SPHV-2026-02-0003"), { number: "SPHV-2026-02-0003", type: "ics", path: "issuances/LIVE1", by: "x" }); });
  await assertSucceeds(setDoc(doc(g, "docNumbers/GF_ics_SPHV-2026-02-0002"), { number: "SPHV-2026-02-0002", type: "ics", path: "issuances/NEW1", by: "gso" }), "held by a cancelled ICS: it moves");
  await assertFails(setDoc(doc(g, "docNumbers/GF_ics_SPHV-2026-02-0003"), { number: "SPHV-2026-02-0003", type: "ics", path: "issuances/NEW2", by: "gso" }), "held by a live ICS: never");
  await assertFails(setDoc(doc(ctx("eu"), "docNumbers/GF_ics_SPHV-2026-02-0003"), { number: "SPHV-2026-02-0003", type: "ics", path: "issuances/NEW2", by: "eu" }), "not for anyone else either");
});

test("only the GSO (or admins) inspect, approve or return", async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "airs/A_NEW"), baseAir({ airNo: "" })));
  const insp = { status: "approved", inspection: { inspectedOk: true }, acceptance: { status: "complete" } };
  await assertFails(updateDoc(doc(ctx("gso"), "airs/A_NEW"), insp), "an AIR is approved with its number");
  await assertFails(updateDoc(doc(ctx("gso"), "airs/A_NEW"), { status: "returned", airNo: "2026-10-0007" }), "a returned AIR gets no number");
  await assertSucceeds(updateDoc(doc(ctx("gso"), "airs/A_NEW"), { ...insp, airNo: "2026-10-0007" }));
  await assertFails(updateDoc(doc(ctx("gso"), "airs/A_SUB"), { ...insp, airNo: "2026-10-0099" }), "an AIR numbered before keeps its number");
  await assertFails(updateDoc(doc(ctx("eu"), "airs/A_SUB"), insp));
  await assertFails(updateDoc(doc(ctx("acc"), "airs/A_SUB"), insp));
  await assertFails(updateDoc(doc(ctx("gso"), "airs/A_SUB"), { ...insp, supplier: "x" }));
  await assertSucceeds(updateDoc(doc(ctx("gso"), "airs/A_SUB"), insp));
  await assertFails(updateDoc(doc(ctx("gso"), "airs/A_DRAFT"), insp));
  await assertSucceeds(updateDoc(doc(ctx("ad"), "airs/A_OTHER"), { status: "returned", gsoRemarks: "Wrong PO" }));
});

test("GSO issues documents only from approved AIRs, in the same fund and for the AIR's end-user", async () => {
  const g = ctx("gso");
  await assertSucceeds(setDoc(doc(g, "issuances/N1"), baseDoc()));
  await assertFails(setDoc(doc(g, "issuances/N2"), baseDoc({ airId: "A_SUB" })));
  await assertFails(setDoc(doc(g, "issuances/N3"), baseDoc({ fund: "SEF" })));
  await assertFails(setDoc(doc(g, "issuances/N4"), baseDoc({ endUserUid: "eu2" })));
  await assertFails(setDoc(doc(g, "issuances/N5"), baseDoc({ posting: { posted: true } })));
  await assertFails(setDoc(doc(ctx("acc"), "issuances/N6"), baseDoc()));
  await assertFails(setDoc(doc(ctx("eu"), "issuances/N7"), baseDoc()));
  // an RIS may be prepared before the AIR is posted, but Accounting posts it only once the AIR is posted
  await assertSucceeds(setDoc(doc(g, "issuances/N9"), baseDoc({ docType: "ris", number: "2026-10-0006" })));
  await assertFails(updateDoc(doc(ctx("acc"), "issuances/N9"), { posting: { posted: true, ref: "JEV-1" } }));
  await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), "airs/A_APPR"), { posting: { posted: true } }));
  await assertFails(updateDoc(doc(ctx("acc"), "issuances/N9"), { posting: { posted: true, ref: "JEV-1" } }), "an RIS is posted with its RSMI");
  // the issuance + AIR quantity update run in one transaction
  await assertSucceeds(runTransaction(g, async tx => {
    const ref = doc(g, "airs/A_APPR"); const a = (await tx.get(ref)).data();
    tx.set(doc(g, "issuances/N8"), baseDoc({ docType: "ris", number: "2026-10-0005" }));
    tx.update(ref, { lines: a.lines.map(l => l.id === "L2" ? { ...l, issuedQty: 10 } : l), status: "approved", history: [] });
  }));
  await assertFails(updateDoc(doc(g, "airs/A_APPR"), { supplier: "x" }), "posted: the GSO no longer edits it");
});

test("cancellation only before posting; accounting posts and unposts", async () => {
  await assertFails(updateDoc(doc(ctx("gso"), "issuances/D1"), { posting: { posted: true } }));
  await assertFails(updateDoc(doc(ctx("eu"), "issuances/D1"), { posting: { posted: true } }));
  await assertFails(updateDoc(doc(ctx("acc"), "issuances/D1"), { posting: { posted: true }, total: 1 }));
  await assertSucceeds(updateDoc(doc(ctx("acc"), "issuances/D1"), { posting: { posted: true, ref: "JEV-1", date: "2026-10-10" } }));
  await assertFails(updateDoc(doc(ctx("gso"), "issuances/D1"), { status: "cancelled", cancel: { reason: "x" } }));
  await assertSucceeds(updateDoc(doc(ctx("acc"), "issuances/D1"), { posting: { posted: false } }));
  await assertSucceeds(updateDoc(doc(ctx("gso"), "issuances/D1"), { status: "cancelled", cancel: { reason: "x" } }));
  await assertFails(updateDoc(doc(ctx("acc"), "issuances/D1"), { posting: { posted: true } }));
  await assertFails(deleteDoc(doc(ctx("ad"), "issuances/D1")));
  await assertSucceeds(updateDoc(doc(ctx("acc"), "airs/A_APPR"), { posting: { posted: true, ref: "JEV-2" } }));
  await assertFails(updateDoc(doc(ctx("acc"), "airs/A_SUB"), { posting: { posted: true, ref: "JEV-2" } }));
  await assertFails(updateDoc(doc(ctx("acc"), "airs/A_APPR"), { posting: { posted: true }, status: "issued" }));
});

test("counters only move forward (skipping numbers already used, at most 400 at a time)", async () => {
  const d = ctx("eu");
  await assertSucceeds(updateDoc(doc(d, "counters/GF_AIR_2026-10"), { seq: 4 }));
  await assertSucceeds(updateDoc(doc(d, "counters/GF_AIR_2026-10"), { seq: 9 }));
  await assertFails(updateDoc(doc(d, "counters/GF_AIR_2026-10"), { seq: 3 }));
  await assertFails(updateDoc(doc(d, "counters/GF_AIR_2026-10"), { seq: 2000 }));
  await assertSucceeds(setDoc(doc(d, "counters/GF_PAR_2026-11"), { seq: 1 }));
  await assertSucceeds(setDoc(doc(d, "counters/GF_RIS_2026-11"), { seq: 5 }));
  await assertFails(setDoc(doc(d, "counters/GF_CAR_2026-11"), { seq: 5000 }));
  await assertFails(setDoc(doc(ctx("pend"), "counters/GF_ICS_2026-11"), { seq: 1 }));
});

test("drafts deleted by their owner; settings and audit trail", async () => {
  await assertFails(deleteDoc(doc(ctx("eu"), "airs/A_SUB")));
  await assertFails(deleteDoc(doc(ctx("eu2"), "airs/A_DRAFT")));
  await assertSucceeds(deleteDoc(doc(ctx("eu"), "airs/A_DRAFT")));
  await assertFails(deleteDoc(doc(ctx("ad"), "airs/A_APPR")));
  await assertSucceeds(getDoc(doc(ctx("pend"), "settings/app")));
  await assertFails(setDoc(doc(ctx("gso"), "settings/app"), { entityName: "x" }));
  await assertSucceeds(setDoc(doc(ctx("ad"), "settings/app"), { entityName: "x" }, { merge: true }));
  await assertSucceeds(addDoc(collection(ctx("gso"), "auditLogs"), { uid: "gso", action: "x" }));
  await assertFails(addDoc(collection(ctx("gso"), "auditLogs"), { uid: "someone", action: "x" }));
  await assertFails(getDocs(collection(ctx("gso"), "auditLogs")));
  await assertSucceeds(getDocs(collection(ctx("ad"), "auditLogs")));
});

const asset = (o = {}) => ({ fund: "GF", itemType: "ppe", accountCode: "10705030", cost: 60000, qty: 1, status: "active", custodianUid: "eu", holder: { name: "eu" }, source: { kind: "par", docId: "D1" }, history: [], ...o });

test("user directory: GSO and Accounting can read it, End-Users can't", async () => {
  await assertSucceeds(getDocs(collection(ctx("gso"), "users")));
  await assertSucceeds(getDocs(collection(ctx("acc"), "users")));
  await assertFails(getDocs(collection(ctx("eu"), "users")));
  await assertFails(updateDoc(doc(ctx("gso"), "users/eu"), { role: "gso" }));
});

test("property records: who creates, who changes what, who reads", async () => {
  await env.withSecurityRulesDisabled(async c => {
    const d = c.firestore();
    await setDoc(doc(d, "assets/P1"), asset());
    await setDoc(doc(d, "assets/P2"), asset({ custodianUid: "eu2" }));
  });
  await assertSucceeds(setDoc(doc(ctx("gso"), "assets/N1"), asset()));
  await assertFails(setDoc(doc(ctx("acc"), "assets/N2"), asset()));
  await assertFails(setDoc(doc(ctx("eu"), "assets/N3"), asset()));
  await assertFails(setDoc(doc(ctx("gso"), "assets/N4"), asset({ cost: -1 })));
  await assertSucceeds(setDoc(doc(ctx("ad"), "assets/N5"), asset({ source: { kind: "import" } })));
  // reading
  await assertSucceeds(getDocs(query(collection(ctx("eu"), "assets"), where("custodianUid", "==", "eu"))));
  await assertFails(getDocs(query(collection(ctx("eu"), "assets"), where("custodianUid", "==", "eu2"))));
  await assertSucceeds(getDocs(collection(ctx("acc"), "assets")));
  // changing
  await assertSucceeds(updateDoc(doc(ctx("gso"), "assets/P1"), { holder: { name: "Jose" }, custodianUid: "", status: "active" }));
  // the account: only with its AIR edit while its PAR / ICS is unposted (see that test); never on an imported item
  await assertFails(updateDoc(doc(ctx("gso"), "assets/N5"), { accountCode: "10705020" }));
  await assertFails(updateDoc(doc(ctx("gso"), "assets/P1"), { fund: "SEF" }));
  await assertFails(updateDoc(doc(ctx("gso"), "assets/P1"), { status: "stolen" }));
  await assertSucceeds(updateDoc(doc(ctx("acc"), "assets/P1"), { usefulLifeYears: 7, residualValue: 3000 }));
  await assertFails(updateDoc(doc(ctx("acc"), "assets/P1"), { holder: { name: "x" } }));
  await assertFails(updateDoc(doc(ctx("eu"), "assets/P1"), { condition: "Unserviceable" }));
  await assertFails(deleteDoc(doc(ctx("ad"), "assets/P1")));
});

test("transfers, returns, disposals", async () => {
  const mv = (o = {}) => ({ docType: "dsp", fund: "GF", status: "done", needsPosting: true, posting: { posted: false }, lines: [], ...o });
  await assertSucceeds(setDoc(doc(ctx("gso"), "movements/M1"), mv()));
  await assertSucceeds(setDoc(doc(ctx("gso"), "movements/M2"), mv({ docType: "ptr", needsPosting: false })));
  await assertFails(setDoc(doc(ctx("acc"), "movements/M3"), mv()));
  await assertFails(setDoc(doc(ctx("gso"), "movements/M4"), mv({ docType: "xyz" })));
  await assertFails(setDoc(doc(ctx("gso"), "movements/M5"), mv({ posting: { posted: true } })));
  await assertFails(updateDoc(doc(ctx("acc"), "movements/M2"), { posting: { posted: true } }), "transfers aren't posted");
  await assertSucceeds(updateDoc(doc(ctx("acc"), "movements/M1"), { posting: { posted: true, ref: "JEV-9" } }));
  await assertFails(updateDoc(doc(ctx("gso"), "movements/M1"), { status: "cancelled", cancel: {} }), "posted: can't cancel");
  // a transfer or return made in error is cancelled by the GSO (the items go back in the same transaction)
  await assertFails(updateDoc(doc(ctx("acc"), "movements/M2"), { status: "cancelled", cancel: { reason: "x" } }), "only the GSO");
  await assertSucceeds(updateDoc(doc(ctx("gso"), "movements/M2"), { status: "cancelled", cancel: { reason: "x" } }), "a transfer");
  await assertFails(getDocs(collection(ctx("eu"), "movements")));
});

test("depreciation and Trial Balance belong to Accounting", async () => {
  const run = { fund: "GF", period: "2026-01", amounts: { P1: 950 }, total: 950 };
  await assertFails(setDoc(doc(ctx("gso"), "depreciation/GF_2026-01"), run));
  await assertFails(setDoc(doc(ctx("acc"), "depreciation/SEF_2026-01"), run), "id must match fund and period");
  await assertFails(setDoc(doc(ctx("acc"), "depreciation/GF_2026-1"), { ...run, period: "2026-1" }));
  await assertSucceeds(setDoc(doc(ctx("acc"), "depreciation/GF_2026-01"), run));
  await assertFails(updateDoc(doc(ctx("acc"), "depreciation/GF_2026-01"), { total: 1 }));
  await assertSucceeds(getDocs(collection(ctx("gso"), "depreciation")));
  await assertFails(deleteDoc(doc(ctx("gso"), "depreciation/GF_2026-01")));
  await assertSucceeds(deleteDoc(doc(ctx("acc"), "depreciation/GF_2026-01")));
  const tb = { fund: "GF", period: "2025-12", accounts: { "10705020": { debit: 1, credit: 0 } } };
  await assertSucceeds(setDoc(doc(ctx("acc"), "tbSnapshots/GF_2025-12"), tb));
  await assertFails(setDoc(doc(ctx("gso"), "tbSnapshots/GF_2025-12"), tb));
  await assertSucceeds(getDoc(doc(ctx("gso"), "tbSnapshots/GF_2025-12")));
  await assertFails(getDoc(doc(ctx("eu"), "tbSnapshots/GF_2025-12")));
});

test("only administrators import the IMS beginning balance", async () => {
  const bb = baseAir({ airNo: "BB-2026-01-01", status: "approved", imported: true, endUserUid: "ad", posting: { posted: true } });
  await assertSucceeds(setDoc(doc(ctx("ad"), "airs/BB1"), bb));
  await assertFails(setDoc(doc(ctx("gso"), "airs/BB2"), { ...bb, endUserUid: "gso" }));
  await assertFails(setDoc(doc(ctx("eu"), "airs/BB3"), { ...bb, endUserUid: "eu" }));
});

test("Construction in Progress and SWA", async () => {
  const proj = { fund: "GF", accountCode: "10710030", cipNo: "C1", status: "in_progress", billings: [] };
  await assertSucceeds(setDoc(doc(ctx("acc"), "cipProjects/C1"), proj));
  await assertFails(setDoc(doc(ctx("gso"), "cipProjects/C2"), proj));
  await assertFails(setDoc(doc(ctx("acc"), "cipProjects/C3"), { ...proj, accountCode: "10705020" }));
  await assertSucceeds(getDoc(doc(ctx("gso"), "cipProjects/C1")));
  await assertFails(getDoc(doc(ctx("eu"), "cipProjects/C1")));
  await assertSucceeds(updateDoc(doc(ctx("acc"), "cipProjects/C1"), { billings: [{ id: "b1", byContract: 5 }] }));
  await assertFails(updateDoc(doc(ctx("acc"), "cipProjects/C1"), { fund: "SEF" }));
  await assertFails(deleteDoc(doc(ctx("acc"), "cipProjects/C1")), "has billings");
  // SWA: GSO or Accounting encode; only Accounting matches; a matched SWA is locked
  await assertSucceeds(setDoc(doc(ctx("gso"), "swa/S1"), { fund: "GF", swaNo: "SWA-1", matched: false }));
  await assertFails(setDoc(doc(ctx("eu"), "swa/S2"), { fund: "GF", swaNo: "SWA-2", matched: false }));
  await assertFails(updateDoc(doc(ctx("gso"), "swa/S1"), { matched: true, matchedProjectId: "C1" }));
  await assertSucceeds(updateDoc(doc(ctx("acc"), "swa/S1"), { matched: true, matchedProjectId: "C1", matchedBillingId: "b1" }));
  await assertFails(updateDoc(doc(ctx("gso"), "swa/S1"), { cost: 1 }), "matched: locked");
  await assertFails(deleteDoc(doc(ctx("acc"), "swa/S1")), "matched: can't delete");
  // completing: Accounting creates the PPE record and closes the project in one transaction
  const a = ctx("acc");
  await assertSucceeds(runTransaction(a, async tx => {
    await tx.get(doc(a, "cipProjects/C1"));
    tx.set(doc(a, "assets/FROMCIP"), asset({ source: { kind: "cip", docId: "C1" }, custodianUid: "" }));
    tx.update(doc(a, "cipProjects/C1"), { status: "completed", completed: { assetId: "FROMCIP" } });
  }));
  await assertFails(setDoc(doc(a, "assets/FAKE"), asset({ source: { kind: "cip", docId: "C1" } })), "only the record named in the completion");
  await assertFails(updateDoc(doc(a, "cipProjects/C1"), { name: "x" }), "a transferred project is closed");
  await assertFails(setDoc(doc(ctx("acc"), "assets/NOCIP"), asset({ source: { kind: "par" } })), "Accounting can't create other property");
});

test("History of Repair: request, pre-repair inspection, job order, post-repair inspection (+ WMR), Accounting posts, GSO verifies", async () => {
  await env.withSecurityRulesDisabled(async c => {
    const d = c.firestore();
    await setDoc(doc(d, "assets/MINE"), asset({ custodianUid: "eu" }));
    await setDoc(doc(d, "assets/OTHERS"), asset({ custodianUid: "eu2" }));
    await setDoc(doc(d, "repairs/OLD"), { fund: "GF", assetId: "MINE", endUserUid: "eu", status: "submitted", jobOrderNo: "JO-0", parts: [], totalCost: 50 });
  });
  const rep = (o = {}) => ({ fund: "GF", assetId: "MINE", endUserUid: "eu", status: "requested", complaints: "No power", parts: [], totalCost: 0, ...o });
  const e = ctx("eu"), g = ctx("gso"), acc = ctx("acc");
  await assertSucceeds(setDoc(doc(e, "repairs/R1"), rep()));
  await assertFails(setDoc(doc(e, "repairs/R2"), rep({ assetId: "OTHERS" })), "not their property");
  await assertFails(setDoc(doc(e, "repairs/R3"), rep({ status: "repaired" })), "a repair starts as a request");
  await assertFails(setDoc(doc(e, "repairs/R4"), rep({ preInspection: { approved: true } })), "can't inspect it themselves");
  await assertSucceeds(setDoc(doc(g, "repairs/R6"), rep({ assetId: "OTHERS", endUserUid: "eu2" })), "the GSO requests for anyone");
  await assertFails(getDoc(doc(e, "repairs/R6")));
  // the job order can't be recorded before the pre-repair inspection
  await assertFails(updateDoc(doc(e, "repairs/R1"), { status: "repaired", jobOrderNo: "JO-1" }));
  await assertSucceeds(updateDoc(doc(e, "repairs/R1"), { complaints: "No power, burnt smell" }));
  await assertFails(updateDoc(doc(e, "repairs/R1"), { status: "preinspected", preInspection: { approved: true } }), "only the GSO inspects");
  await assertFails(updateDoc(doc(g, "repairs/R1"), { status: "preinspected", preInspection: { approved: true }, totalCost: 1 }), "the inspection changes nothing else");
  await assertSucceeds(updateDoc(doc(g, "repairs/R1"), { status: "preinspected", preInspection: { approved: true, findings: "PSU busted" } }));
  await assertFails(updateDoc(doc(e, "repairs/R1"), { preInspection: { approved: true, findings: "fine" } }), "the findings are the GSO's");
  await assertSucceeds(updateDoc(doc(e, "repairs/R1"), { status: "repaired", jobOrderNo: "JO-1", totalCost: 1800 }));
  await assertFails(updateDoc(doc(acc, "repairs/R1"), { status: "posted", posting: { posted: true } }), "posted only after the post-repair inspection");
  await assertSucceeds(updateDoc(doc(g, "repairs/R1"), { status: "inspected", postInspection: { approved: true }, wmr: { items: [{ description: "Old PSU" }] } }));
  await assertFails(updateDoc(doc(g, "repairs/R1"), { status: "verified" }), "verified only after Accounting posts it");
  await assertFails(updateDoc(doc(g, "repairs/R1"), { status: "posted", posting: { posted: true } }), "the GSO doesn't post");
  await assertSucceeds(updateDoc(doc(acc, "repairs/R1"), { status: "posted", posting: { posted: true, ref: "JEV-9" } }));
  await assertFails(updateDoc(doc(e, "repairs/R1"), { totalCost: 5, status: "repaired" }), "posted: locked for the End-User");
  await assertSucceeds(updateDoc(doc(g, "repairs/R1"), { status: "verified", verifiedBy: { name: "Ramon" } }));
  await assertFails(deleteDoc(doc(e, "repairs/R1")));
  // returned at the pre-repair inspection: back to the request, not to the job order
  await assertSucceeds(updateDoc(doc(g, "repairs/R6"), { status: "returned", gsoRemarks: "Not repairable", preInspection: { approved: false } }));
  await assertFails(updateDoc(doc(g, "repairs/R6"), { status: "repaired", jobOrderNo: "x" }));
  await assertSucceeds(updateDoc(doc(g, "repairs/R6"), { status: "requested", complaints: "Retest" }));
  // a repair recorded before the inspections continues at the post-repair inspection
  await assertSucceeds(updateDoc(doc(g, "repairs/OLD"), { status: "inspected", postInspection: { approved: true } }));
});

test("End-Users see the property and PAR/ICS/RIS of their own office, not other offices'", async () => {
  await env.withSecurityRulesDisabled(async c => {
    const d = c.firestore();
    await updateDoc(doc(d, "users/eu"), { office: "Municipal Health Office" });
    await updateDoc(doc(d, "users/eu2"), { office: "Municipal Agriculture Office" });
    await setDoc(doc(d, "assets/MHO1"), asset({ custodianUid: "someone", holder: { name: "Dr. Cruz", office: "Municipal Health Office" } }));
    await setDoc(doc(d, "assets/AGRI1"), asset({ custodianUid: "someone", holder: { name: "Juan", office: "Municipal Agriculture Office" } }));
    await setDoc(doc(d, "assets/NOOFF"), asset({ custodianUid: "", holder: { name: "", office: "" } }));
    await setDoc(doc(d, "issuances/OFF1"), baseDoc({ endUserUid: "x", recipient: { name: "Dr. Cruz", office: "Municipal Health Office" } }));
  });
  const e = ctx("eu");
  await assertSucceeds(getDocs(query(collection(e, "assets"), where("holder.office", "==", "Municipal Health Office"))));
  await assertSucceeds(getDoc(doc(e, "assets/MHO1")));
  await assertFails(getDocs(query(collection(e, "assets"), where("holder.office", "==", "Municipal Agriculture Office"))));
  await assertFails(getDocs(query(collection(e, "assets"), where("holder.office", "==", ""))), "an item with no office is not everyone's");
  await assertSucceeds(getDocs(query(collection(e, "issuances"), where("recipient.office", "==", "Municipal Health Office"))));
  await assertFails(getDoc(doc(ctx("eu2"), "issuances/OFF1")));
  await assertFails(getDocs(query(collection(ctx("pend"), "assets"), where("holder.office", "==", ""))));
  // the office decides what they see, so only an administrator changes it
  await assertFails(updateDoc(doc(e, "users/eu"), { office: "Municipal Agriculture Office" }));
  await assertSucceeds(updateDoc(doc(e, "users/eu"), { position: "Nurse III" }));
  await assertSucceeds(updateDoc(doc(ctx("ad"), "users/eu"), { office: "Municipal Agriculture Office" }));
  await assertSucceeds(getDoc(doc(e, "assets/AGRI1")), "after the administrator moved them");
  await assertFails(getDocs(query(collection(e, "assets"), where("holder.office", "==", "Municipal Health Office"))));
});

test("PMS register maintenance: manual items, revaluation, ledger entries, reclassification, reactivation", async () => {
  await env.withSecurityRulesDisabled(async c => {
    const d = c.firestore();
    await setDoc(doc(d, "assets/P1"), asset());
    await setDoc(doc(d, "assets/PX"), asset({ status: "disposed", disposal: { reason: "Lost" } }));
  });
  // nobody adds items by hand: they come from a PAR / ICS, a split, a completed CIP project or Data Import
  await assertFails(setDoc(doc(ctx("acc"), "assets/M1"), asset({ source: { kind: "manual" } })));
  await assertFails(setDoc(doc(ctx("gso"), "assets/M2"), asset({ source: { kind: "manual" } })));
  await assertFails(setDoc(doc(ctx("gso"), "assets/M2b"), asset({ source: { kind: "par", docId: "NOPE" } })), "a PAR that doesn't exist");
  await assertSucceeds(setDoc(doc(ctx("gso"), "assets/M2c"), asset({ source: { kind: "import" }, splitFrom: "P1" })), "part of an item moved");
  await assertFails(setDoc(doc(ctx("gso"), "assets/M2d"), asset({ source: { kind: "import" }, splitFrom: "NOPE" })));
  await assertFails(setDoc(doc(ctx("acc"), "assets/M3"), asset({ source: { kind: "par" } })));
  await assertFails(setDoc(doc(ctx("eu"), "assets/M4"), asset({ source: { kind: "manual" } })));
  // Accounting: revalue, ledger entries, reclassify, fund transfer
  await assertSucceeds(updateDoc(doc(ctx("acc"), "assets/P1"), { cost: 70000, residualValue: 3500, revaluations: [{ date: "2026-10-01", oldCost: 60000, newCost: 70000 }] }));
  await assertSucceeds(updateDoc(doc(ctx("acc"), "assets/P1"), { adjustments: [{ type: "impairment", amount: 1000 }] }));
  await assertSucceeds(updateDoc(doc(ctx("acc"), "assets/P1"), { accountCode: "10705020", accountChanges: [{ oldCode: "10705030", newCode: "10705020" }], fund: "SEF", fundChanges: [{ oldFund: "GF", newFund: "SEF" }] }));
  await assertFails(updateDoc(doc(ctx("acc"), "assets/P1"), { fund: "XYZ" }), "only real funds");
  await assertFails(updateDoc(doc(ctx("acc"), "assets/P1"), { itemType: "sx" }), "PPE stays PPE");
  await assertFails(updateDoc(doc(ctx("acc"), "assets/P1"), { status: "disposed" }), "Accounting doesn't dispose; the GSO does on a disposal report");
  // the GSO keeps custody, but not the ledger side
  await assertFails(updateDoc(doc(ctx("gso"), "assets/P1"), { revaluations: [] }));
  await assertFails(updateDoc(doc(ctx("gso"), "assets/P1"), { adjustments: [] }));
  await assertSucceeds(updateDoc(doc(ctx("gso"), "assets/P1"), { special: { lotId: "L-1" }, remarks: "ok", parIcs: { docType: "par", number: "2026-10-0002" } }));
  // reactivation: disposed → active only
  await assertSucceeds(updateDoc(doc(ctx("acc"), "assets/PX"), { status: "active", disposal: null, reactivations: [{ reason: "found" }] }));
  await assertFails(updateDoc(doc(ctx("acc"), "assets/P1"), { status: "returned" }));
});

test("no PAR / ICS without an AIR, editing a transfer's printed details, depreciation override", async () => {
  const reg = baseDoc({ airId: null, airNo: "", origin: "register", number: "2026-10-0005" });
  await assertFails(setDoc(doc(ctx("gso"), "issuances/R1"), reg), "register items already have their PAR / ICS");
  await assertFails(setDoc(doc(ctx("gso"), "issuances/R2"), { ...reg, docType: "ris" }), "RIS always comes from an AIR");
  await assertFails(setDoc(doc(ctx("gso"), "issuances/R3"), { ...reg, origin: "", airId: "A_SUB" }), "otherwise the AIR must be approved");
  await assertFails(setDoc(doc(ctx("acc"), "issuances/R4"), reg));
  const mv = { docType: "ptr", fund: "GF", status: "done", needsPosting: false, posting: { posted: false }, lines: [{ assetId: "P1" }], reason: "old" };
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), "movements/T1"), mv); });
  await assertSucceeds(updateDoc(doc(ctx("gso"), "movements/T1"), { reason: "Reassigned to MEO", approvedBy: { name: "Mayor" } }));
  await assertFails(updateDoc(doc(ctx("gso"), "movements/T1"), { lines: [] }), "the items don't change");
  await assertFails(updateDoc(doc(ctx("acc"), "movements/T1"), { reason: "x" }));
  const run = { fund: "GF", period: "2026-02", amounts: { P1: 950 }, total: 950, override: { reason: "TB late" } };
  await assertFails(setDoc(doc(ctx("acc"), "depreciation/GF_2026-02"), run), "only an administrator overrides the Trial Balance gate");
  await assertSucceeds(setDoc(doc(ctx("ad"), "depreciation/GF_2026-02"), run));
});

test("End-Users see the submitted AIRs of their office, never a colleague's draft, and edit only their own", async () => {
  await env.withSecurityRulesDisabled(async c => {
    const d = c.firestore();
    await updateDoc(doc(d, "users/eu"), { office: "MHO" });
    await updateDoc(doc(d, "users/eu2"), { office: "MHO" });
    await setDoc(doc(d, "airs/COL_SUB"), baseAir({ endUserUid: "eu2", office: "MHO", airNo: "2026-10-0010" }));
    await setDoc(doc(d, "airs/COL_DRAFT"), baseAir({ endUserUid: "eu2", office: "MHO", airNo: "", status: "draft" }));
    await setDoc(doc(d, "airs/OTHER_OFF"), baseAir({ endUserUid: "x", office: "MAO", airNo: "2026-10-0011" }));
  });
  const e = ctx("eu");
  await assertSucceeds(getDocs(query(collection(e, "airs"), where("office", "==", "MHO"), where("status", "in", ["submitted", "returned", "approved", "issued"]))));
  await assertSucceeds(getDoc(doc(e, "airs/COL_SUB")));
  await assertFails(getDoc(doc(e, "airs/COL_DRAFT")), "a colleague's draft stays private");
  await assertFails(getDocs(query(collection(e, "airs"), where("office", "==", "MHO"))), "the query must leave drafts out");
  await assertFails(getDoc(doc(e, "airs/OTHER_OFF")));
  await assertFails(updateDoc(doc(e, "airs/COL_SUB"), { supplier: "x" }), "only the encoder edits");
});

test("numbering: series start at 1 or at the administrator's starting number; numbers are claimed once; admins set the next number", async () => {
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), "settings/app"), { entityName: "Candoni", numbering: { par: { start: 151 } } }); });
  const g = ctx("gso");
  await assertSucceeds(setDoc(doc(g, "counters/GF_PAR_2026-12"), { seq: 151, type: "par" }));
  await assertFails(setDoc(doc(g, "counters/GF_RIS_2026-12"), { seq: 600, type: "ris" }), "RIS has no starting number set: at most 400 numbers skipped");
  await assertSucceeds(setDoc(doc(g, "counters/GF_RIS_2026-12"), { seq: 1, type: "ris" }));
  await assertFails(updateDoc(doc(g, "counters/GF_PAR_2026-12"), { seq: 700 }), "at most 400 numbers skipped at once");
  await assertFails(updateDoc(doc(g, "counters/GF_PAR_2026-12"), { seq: 100 }), "never back");
  await assertSucceeds(updateDoc(doc(ctx("ad"), "counters/GF_PAR_2026-12"), { seq: 199 }), "an administrator sets the next number");
  await assertSucceeds(setDoc(doc(ctx("ad"), "counters/GF_AIR_2027"), { seq: 0 }));
  await assertSucceeds(setDoc(doc(g, "docNumbers/GF_par_2026-12-0151"), { number: "2026-12-0151", by: "gso" }));
  await assertFails(setDoc(doc(g, "docNumbers/GF_par_2026-12-0151"), { number: "2026-12-0151", by: "gso" }), "a number is used once");
  await assertFails(deleteDoc(doc(ctx("ad"), "docNumbers/GF_par_2026-12-0151")));
  await assertFails(setDoc(doc(ctx("pend"), "docNumbers/GF_air_X"), { number: "X", by: "pend" }));
});

test("users brought over from PMS: invited by an administrator, activated with exactly that role and office", async () => {
  const inv = { email: "liza@pms.ph", role: "accounting", office: "Municipal Accounting Office", displayName: "Liza" };
  await assertFails(setDoc(doc(ctx("gso"), "invites/liza@pms.ph"), inv));
  await assertSucceeds(setDoc(doc(ctx("ad"), "invites/liza@pms.ph"), inv));
  await assertFails(setDoc(doc(ctx("ad"), "invites/boss@pms.ph"), { ...inv, email: "boss@pms.ph", role: "admin" }), "only the Super Administrator invites an Admin");
  await assertSucceeds(setDoc(doc(ctx("sa"), "invites/boss@pms.ph"), { ...inv, email: "boss@pms.ph", role: "admin" }));
  await assertFails(setDoc(doc(ctx("sa"), "invites/x@pms.ph"), { ...inv, email: "x@pms.ph", role: "superadmin" }));
  const user = (uid, o = {}) => ({ uid, email: "liza@pms.ph", role: "accounting", status: "active", office: "Municipal Accounting Office", ...o });
  // the invited person, with a verified email
  const liza = env.authenticatedContext("liza", { email: "liza@pms.ph", email_verified: true }).firestore();
  await assertSucceeds(getDoc(doc(liza, "invites/liza@pms.ph")));
  await assertFails(setDoc(doc(liza, "users/liza"), user("liza", { role: "admin" })), "not a role they weren't given");
  await assertFails(setDoc(doc(liza, "users/liza"), user("liza", { office: "Municipal Health Office" })), "not another office");
  const unverified = env.authenticatedContext("liza2", { email: "liza@pms.ph", email_verified: false }).firestore();
  await assertFails(setDoc(doc(unverified, "users/liza2"), user("liza2")), "an unconfirmed email can't claim it");
  await assertSucceeds(setDoc(doc(liza, "users/liza"), user("liza")));
  await assertSucceeds(updateDoc(doc(liza, "invites/liza@pms.ph"), { acceptedUid: "liza", acceptedAt: 1 }));
  await assertFails(updateDoc(doc(liza, "invites/liza@pms.ph"), { role: "admin" }));
  // someone else can't read or use it
  const other = env.authenticatedContext("o", { email: "other@pms.ph", email_verified: true }).firestore();
  await assertFails(getDoc(doc(other, "invites/liza@pms.ph")));
  await assertFails(setDoc(doc(other, "users/o"), { ...user("o"), email: "other@pms.ph" }));
});

test("item list: everyone active reads it; the GSO and administrators keep it", async () => {
  const it = { description: "Bond paper", stockNo: "OS-0001", unit: "ream" };
  await assertSucceeds(setDoc(doc(ctx("gso"), "items/bond%20paper"), it));
  await assertSucceeds(setDoc(doc(ctx("ad"), "items/x"), it));
  await assertFails(setDoc(doc(ctx("eu"), "items/y"), it));
  await assertFails(setDoc(doc(ctx("acc"), "items/z"), it));
  await assertSucceeds(getDoc(doc(ctx("eu"), "items/bond%20paper")));
  await assertFails(getDoc(doc(ctx("pend"), "items/bond%20paper")));
});

test("attachments: the GSO and Accounting attach; End-Users see their own office's; files are kept in chunks", async () => {
  await env.withSecurityRulesDisabled(async c => { await updateDoc(doc(c.firestore(), "users/eu"), { office: "MHO" }); });
  const att = (uid, o = {}) => ({ target: { type: "issuance", id: "D1" }, office: "MHO", fund: "GF", label: "Signed PAR", kind: "file", name: "par.pdf", size: 1000, chunks: 1, uploadedBy: { uid }, ...o });
  await assertSucceeds(setDoc(doc(ctx("gso"), "attachments/A1/chunks/0"), { data: "JVBERi0=", by: "gso" }));
  await assertSucceeds(setDoc(doc(ctx("gso"), "attachments/A1"), att("gso")));
  await assertSucceeds(setDoc(doc(ctx("acc"), "attachments/A2"), att("acc", { kind: "link", url: "https://drive.google.com/x", size: 0, chunks: 0, office: "MAO" })));
  await assertFails(setDoc(doc(ctx("eu"), "attachments/A3"), att("eu")), "End-Users don't attach");
  await assertFails(setDoc(doc(ctx("gso"), "attachments/A4"), att("acc")), "not in someone else's name");
  await assertSucceeds(setDoc(doc(ctx("gso"), "attachments/A6"), att("gso", { size: 75 * 1024 * 1024 })), "up to 75 MB");
  await assertFails(setDoc(doc(ctx("gso"), "attachments/A5"), att("gso", { size: 75 * 1024 * 1024 + 1 })), "75 MB at most");
  await assertFails(setDoc(doc(ctx("gso"), "attachments/A6"), att("gso", { target: { type: "users", id: "x" } })));
  await assertFails(setDoc(doc(ctx("gso"), "attachments/A1/chunks/1"), { data: "x".repeat(900001), by: "gso" }));
  await assertSucceeds(getDoc(doc(ctx("eu"), "attachments/A1")));
  await assertSucceeds(getDoc(doc(ctx("eu"), "attachments/A1/chunks/0")));
  await assertFails(getDoc(doc(ctx("eu"), "attachments/A2")), "another office's");
  await assertFails(updateDoc(doc(ctx("gso"), "attachments/A1"), { label: "x" }));
  await assertFails(deleteDoc(doc(ctx("eu"), "attachments/A1")));
  await assertSucceeds(deleteDoc(doc(ctx("acc"), "attachments/A1/chunks/0")));
  await assertSucceeds(deleteDoc(doc(ctx("acc"), "attachments/A1")));
});

test("clearing the records: only the Super Administrator, and never users, invitations or the audit trail", async () => {
  await env.withSecurityRulesDisabled(async c => {
    const d = c.firestore();
    await setDoc(doc(d, "assets/X1"), { fund: "GF", posting: { posted: true } });
    await setDoc(doc(d, "attachments/T1"), { office: "MHO" }); await setDoc(doc(d, "attachments/T1/chunks/0"), { data: "x" });
    await setDoc(doc(d, "auditLogs/L1"), { uid: "sa" }); await setDoc(doc(d, "invites/a@x.com"), { role: "gso" });
  });
  for (const who of ["ad", "acc", "gso"]) {
    await assertFails(deleteDoc(doc(ctx(who), "issuances/D1")), `${who} can't delete a document`);
    await assertFails(deleteDoc(doc(ctx(who), "assets/X1")));
  }
  await assertFails(deleteDoc(doc(ctx("ad"), "counters/GF_AIR_2026-10")));
  const sa = ctx("sa");
  for (const p of ["airs/A_SUB", "airs/A_APPR", "issuances/D1", "assets/X1", "attachments/T1/chunks/0", "attachments/T1", "counters/GF_AIR_2026-10"])
    await assertSucceeds(deleteDoc(doc(sa, p)));
  for (const p of ["users/eu", "auditLogs/L1"]) await assertFails(deleteDoc(doc(sa, p)), p);
  await assertSucceeds(getDoc(doc(sa, "invites/a@x.com")));
});

test("pending PAR / ICS from PMS: only administrators bring them over, unposted, with their item", async () => {
  const { writeBatch } = await import("firebase/firestore");
  const pmsDoc = (o = {}) => ({ docType: "par", number: "2026-10-0007", fund: "GF", date: "2026-10-03", origin: "pms", airId: null, airNo: "", endUserUid: "",
    recipient: { name: "Juan", office: "MHO" }, lines: [], total: 65000, status: "issued", posting: { posted: false }, ...o });
  const item = docId => ({ fund: "GF", itemType: "ppe", accountCode: "10705030", cost: 65000, status: "active", holder: { name: "Juan", office: "MHO" }, source: { kind: "par", docId, number: "2026-10-0007", airId: null } });
  const ad = ctx("ad"), b = writeBatch(ad);
  b.set(doc(ad, "issuances/PMS1"), pmsDoc()); b.set(doc(ad, "assets/PMSA1"), item("PMS1"));
  await assertSucceeds(b.commit());
  await assertFails(setDoc(doc(ctx("gso"), "issuances/PMS2"), pmsDoc({ number: "2026-10-0008" })), "the GSO issues only from an AIR");
  await assertFails(setDoc(doc(ad, "issuances/PMS3"), pmsDoc({ number: "2026-10-0009", posting: { posted: true } })), "never already posted");
  await assertFails(setDoc(doc(ad, "issuances/PMS4"), pmsDoc({ number: "2026-10-0010", docType: "ris" })), "PAR / ICS only");
  await assertFails(setDoc(doc(ad, "issuances/PMS5"), pmsDoc({ number: "2026-10-0011", origin: "other" })));
  // Accounting posts it; the GSO can cancel it while unposted
  await assertSucceeds(updateDoc(doc(ctx("gso"), "issuances/PMS1"), { status: "cancelled", cancel: { reason: "x" }, updatedAt: 1 }));
});

test("attachments on AIRs (End-Users of the office: photo, invoice) and SWAs (GSO / Accounting)", async () => {
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "users/eu"), { uid: "eu", role: "enduser", status: "active", office: "MHO" }));
  const att = (uid, o = {}) => ({ target: { type: "air", id: "A_SUB" }, office: "MHO", fund: "GF", label: "Invoice", kind: "file", name: "inv.pdf", size: 1000, chunks: 1, uploadedBy: { uid }, ...o });
  const e = ctx("eu");
  await assertSucceeds(setDoc(doc(e, "attachments/X1/chunks/0"), { data: "JVBERi0=", by: "eu" }));
  await assertSucceeds(setDoc(doc(e, "attachments/X1"), att("eu")));
  await assertFails(setDoc(doc(e, "attachments/X2"), att("eu", { office: "MTO" })), "only their own office's AIRs");
  await assertFails(setDoc(doc(e, "attachments/X3"), att("eu", { target: { type: "issuance", id: "D1" } })), "End-Users attach only to AIRs");
  await assertSucceeds(setDoc(doc(ctx("gso"), "attachments/X4"), att("gso", { target: { type: "swa", id: "S1" }, office: "" })));
  await assertFails(setDoc(doc(ctx("eu2"), "attachments/X5"), att("eu2", { office: "" })));
  await assertSucceeds(deleteDoc(doc(e, "attachments/X1/chunks/0")));
  await assertSucceeds(deleteDoc(doc(e, "attachments/X1")), "the uploader removes their own");
  await assertFails(deleteDoc(doc(e, "attachments/X4")));
});

test("renumbering: the GSO changes the number of a 2026 AIR or PAR / ICS / RIS; the old number is released", async () => {
  const { writeBatch } = await import("firebase/firestore");
  await env.withSecurityRulesDisabled(async c => {
    const d = c.firestore();
    await setDoc(doc(d, "docNumbers/GF_par_2026-10-0001"), { number: "2026-10-0001", type: "par", path: "issuances/D1", by: "gso" });
    await setDoc(doc(d, "issuances/D25"), baseDoc({ date: "2025-12-01", number: "2025-12-0001" }));
    await updateDoc(doc(d, "issuances/D1"), { date: "2026-10-02" });
    await setDoc(doc(d, "assets/P1"), asset({ source: { kind: "par", docId: "D1", number: "2026-10-0001" } }));
  });
  const g = ctx("gso");
  await assertFails(updateDoc(doc(g, "issuances/D1"), { number: "2026-10-0099", total: 1 }), "only the number");
  await assertFails(updateDoc(doc(g, "issuances/D25"), { number: "2025-12-0099" }), "2026 only");
  await assertFails(updateDoc(doc(ctx("acc"), "issuances/D1"), { number: "2026-10-0099" }), "the GSO renumbers");
  const b = writeBatch(g);
  b.set(doc(g, "docNumbers/GF_par_2026-10-0099"), { number: "2026-10-0099", type: "par", path: "issuances/D1", by: "gso" });
  b.update(doc(g, "issuances/D1"), { number: "2026-10-0099", renumbered: [] });
  b.delete(doc(g, "docNumbers/GF_par_2026-10-0001"));
  b.update(doc(g, "assets/P1"), { source: { kind: "par", docId: "D1", number: "2026-10-0099" } });
  await assertSucceeds(b.commit());
  await env.withSecurityRulesDisabled(c => setDoc(doc(c.firestore(), "docNumbers/GF_par_2026-10-0099x"), { number: "2026-10-0099", type: "par", path: "issuances/D1", by: "gso" }));
  await assertFails(deleteDoc(doc(g, "docNumbers/GF_par_2026-10-0099x")), "a number still in use stays claimed");
  await assertFails(updateDoc(doc(g, "assets/P1"), { source: { kind: "par", docId: "OTHER", number: "x" } }), "the item stays linked to its document");
  await assertSucceeds(updateDoc(doc(g, "airs/A_APPR"), { airNo: "2026-10-0777", history: [] }));
});

test("RSMI: the GSO puts unposted RIS on an RSMI; Accounting posts the RSMI with its RIS", async () => {
  const { writeBatch } = await import("firebase/firestore");
  await env.withSecurityRulesDisabled(async c => {
    const d = c.firestore();
    await updateDoc(doc(d, "airs/A_APPR"), { posting: { posted: true } });
    await setDoc(doc(d, "issuances/R1"), baseDoc({ docType: "ris", number: "2026-10-0011" }));
  });
  const g = ctx("gso"), acc = ctx("acc");
  const rs = (o = {}) => ({ fund: "GF", number: "2026-10-0001", risIds: ["R1"], total: 100, status: "submitted", posting: { posted: false }, ...o });
  await assertFails(setDoc(doc(acc, "rsmis/X0"), rs()), "the GSO prepares the RSMI");
  await assertFails(setDoc(doc(g, "rsmis/X0"), rs({ status: "posted" })));
  const b = writeBatch(g);
  b.set(doc(g, "rsmis/X1"), rs()); b.update(doc(g, "issuances/R1"), { rsmiId: "X1", rsmiNo: "2026-10-0001" });
  await assertSucceeds(b.commit());
  await assertFails(updateDoc(doc(g, "rsmis/X1"), { status: "posted", posting: { posted: true } }), "Accounting posts");
  await assertFails(updateDoc(doc(acc, "issuances/R1"), { posting: { posted: true } }), "not before the RSMI is posted");
  const p = writeBatch(acc);
  p.update(doc(acc, "rsmis/X1"), { status: "posted", posting: { posted: true, ref: "JEV-7" } }); p.update(doc(acc, "issuances/R1"), { posting: { posted: true, ref: "JEV-7" } });
  await assertSucceeds(p.commit());
  await assertFails(updateDoc(doc(g, "rsmis/X1"), { status: "cancelled", cancel: {} }), "a posted RSMI isn't cancelled");
  await assertFails(updateDoc(doc(g, "issuances/R1"), { rsmiId: "" }), "a posted RIS stays on its RSMI");
});

test("a scanned QR tag: anyone opens one item by its ID, without signing in — but can't list items", async () => {
  await env.withSecurityRulesDisabled(async c => {
    const d = c.firestore();
    await setDoc(doc(d, "assets/TAG1"), asset({ status: "active" }));
    await setDoc(doc(d, "assets/TAG2"), asset({ status: "cancelled" }));
  });
  const a = anon();
  await assertSucceeds(getDoc(doc(a, "assets/TAG1")));
  await assertFails(getDoc(doc(a, "assets/TAG2")), "cancelled items stay hidden");
  await assertFails(getDocs(collection(a, "assets")), "no listing");
  await assertFails(getDoc(doc(a, "airs/A_SUB")), "nothing else");
});

test("posting a PAR whose line is already in the registry: the line is matched to that item, not added twice", async () => {
  await env.withSecurityRulesDisabled(async c => {
    const d = c.firestore();
    await setDoc(doc(d, "issuances/PM1"), baseDoc({ number: "2026-10-0901", lines: [{ assetId: "NEWA" }] }));
    await setDoc(doc(d, "assets/NEWA"), asset({ holder: { name: "Juan" }, source: { kind: "par", docId: "PM1" } }));
    await setDoc(doc(d, "assets/EXA"), asset({ holder: { name: "Old holder" }, source: { kind: "import" } }));
    await setDoc(doc(d, "assets/OTH"), asset({ source: { kind: "import" } }));
  });
  const { writeBatch } = await import("firebase/firestore");
  const a = ctx("acc"), posted = { posted: true, date: "2026-10-28", ref: "JEV-1" };
  // setting the line aside, or giving an item the PAR, needs the match recorded on the posted PAR
  await assertFails(updateDoc(doc(a, "assets/NEWA"), { status: "cancelled", matchedTo: "EXA" }));
  await assertFails(updateDoc(doc(a, "assets/EXA"), { parIcs: { docId: "PM1" }, holder: { name: "Juan" } }));
  let b = writeBatch(a);
  b.update(doc(a, "issuances/PM1"), { posting: posted, registryMatches: { NEWA: "EXA" } });
  b.update(doc(a, "assets/NEWA"), { status: "cancelled", matchedTo: "EXA" });
  b.update(doc(a, "assets/EXA"), { parIcs: { docId: "PM1", docType: "par", number: "2026-10-0901" }, holder: { name: "Juan" }, custodianUid: "" });
  await assertSucceeds(b.commit());
  // an item not in the match can't take the PAR
  await assertFails(updateDoc(doc(a, "assets/OTH"), { parIcs: { docId: "PM1" } }));
  // unposting gives both back
  b = writeBatch(a);
  b.update(doc(a, "issuances/PM1"), { posting: { posted: false }, registryMatches: {} });
  b.update(doc(a, "assets/NEWA"), { status: "active", matchedTo: "" });
  b.update(doc(a, "assets/EXA"), { parIcs: null, holder: { name: "Old holder" }, custodianUid: "" });
  await assertSucceeds(b.commit());
  // an RIS carries no registry matches
  await assertFails(updateDoc(doc(a, "issuances/PM1"), { registryMatches: { X: "Y" }, docType: "ris" }));
});

test("CCAR: the GSO prepares it (or makes one from a submitted AIR), Accounting posts it", async () => {
  const { writeBatch } = await import("firebase/firestore");
  const ccar = (o = {}) => ({ fund: "GF", number: "2026-11-0001", date: "2026-11-03", office: "MHO", supplier: "ABC", lines: [{ component: "labor", amount: 6000 }], total: 6000,
    status: "accepted", posting: { posted: false }, fromAirId: null, ...o });
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore(); await setDoc(doc(d, "airs/A_CC"), baseAir({ status: "submitted", airNo: "" }));
    await setDoc(doc(d, "airs/A_C1"), baseAir({ status: "submitted", airNo: "" })); });
  const g = ctx("gso"), a = ctx("acc");
  await assertFails(setDoc(doc(g, "ccars/C0"), ccar()), "every CCAR starts from a Delivery Report");
  let b = writeBatch(g);
  b.set(doc(g, "ccars/C1"), ccar({ fromAirId: "A_C1" }));
  b.update(doc(g, "airs/A_C1"), { status: "ccar", ccarId: "C1", ccarNo: "2026-11-0001" });
  await assertSucceeds(b.commit());
  await assertFails(setDoc(doc(a, "ccars/C2"), ccar({ fromAirId: "A_C1" })), "Accounting doesn't make a CCAR");
  await assertFails(setDoc(doc(ctx("eu"), "ccars/C3"), ccar({ fromAirId: "A_C1" })), "nor an End-User");
  // from a submitted AIR: the AIR is closed as a CCAR in the same batch
  b = writeBatch(g);
  b.set(doc(g, "ccars/C5"), ccar({ number: "2026-11-0002", fromAirId: "A_CC" }));
  b.update(doc(g, "airs/A_CC"), { status: "ccar", ccarId: "C5", ccarNo: "2026-11-0002" });
  await assertSucceeds(b.commit());
  await assertFails(updateDoc(doc(g, "airs/A_CC"), { status: "submitted", ccarId: "", ccarNo: "" }), "back to inspection only if its CCAR is cancelled");
  // the GSO edits the details (its number only by renumbering, below); Accounting posts, and the GSO can't change it after
  await assertSucceeds(updateDoc(doc(g, "ccars/C1"), { supplier: "ABC Builders" }));
  await assertFails(updateDoc(doc(a, "ccars/C1"), { number: "X" }), "Accounting doesn't renumber");
  await assertFails(updateDoc(doc(g, "ccars/C1"), { posting: { posted: true } }), "the GSO doesn't post");
  await assertSucceeds(updateDoc(doc(a, "ccars/C1"), { posting: { posted: true, ref: "JEV-1", date: "2026-11-03" } }));
  await assertFails(updateDoc(doc(g, "ccars/C1"), { status: "cancelled", cancel: {} }), "a posted CCAR isn't cancelled");
  // cancelling the CCAR from the AIR sends the AIR back to inspection
  b = writeBatch(g);
  b.update(doc(g, "ccars/C5"), { status: "cancelled", cancel: { reason: "inventoriable after all" } });
  b.update(doc(g, "airs/A_CC"), { status: "submitted", ccarId: "", ccarNo: "" });
  await assertSucceeds(b.commit());
  // a delivery with both: the AIR is approved for the inventoriable items and a CCAR takes the rest, in one batch
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), "airs/A_MIX"), baseAir({ status: "submitted", airNo: "" })); });
  b = writeBatch(g);
  b.set(doc(g, "ccars/C6"), ccar({ number: "2026-11-0003", fromAirId: "A_MIX" }));
  b.update(doc(g, "airs/A_MIX"), { status: "approved", airNo: "2026-11-0007", ccarId: "C6", ccarNo: "2026-11-0003" });
  await assertSucceeds(b.commit());
  await assertFails(setDoc(doc(g, "ccars/C7"), ccar({ number: "2026-11-0004", fromAirId: "A_MIX" })), "a CCAR claims only the delivery that names it");
  // the office's End-Users read it; other offices don't
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore(); await updateDoc(doc(d, "users/eu"), { office: "MHO" }); await updateDoc(doc(d, "users/eu2"), { office: "Other" }); });
  await assertSucceeds(getDoc(doc(ctx("eu"), "ccars/C1")));
  await assertFails(getDoc(doc(ctx("eu2"), "ccars/C1")));
  // the GSO renumbers a CAR dated 2026, like an AIR; its Delivery Report's copy follows
  await env.withSecurityRulesDisabled(async c => { await updateDoc(doc(c.firestore(), "ccars/C1"), { date: "2026-11-03" }); });
  b = writeBatch(g);
  b.update(doc(g, "ccars/C1"), { number: "CAR-2026-77", renumbered: [{ from: "2026-11-0001", to: "CAR-2026-77" }] });
  b.update(doc(g, "airs/A_C1"), { ccarNo: "CAR-2026-77" });
  await assertSucceeds(b.commit());
  await assertFails(updateDoc(doc(a, "ccars/C1"), { number: "X" }), "only the GSO renumbers");
  await assertFails(updateDoc(doc(g, "airs/A_C1"), { ccarNo: "WRONG" }), "the copy must match the CAR");
  // the GSO moves an unposted CAR to another fund: its CAR No. is claimed there and released here, in the same write
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
    await setDoc(doc(d, "ccars/CF"), ccar({ number: "2026-11-0050", fromAirId: "A_C1" }));
    await setDoc(doc(d, "docNumbers/GF_ccar_2026-11-0050"), { number: "2026-11-0050", type: "ccar", path: "ccars/CF", by: "gso" }); });
  await assertFails(updateDoc(doc(g, "ccars/CF"), { fund: "SEF" }), "not without claiming its number in the new fund");
  b = writeBatch(g);
  b.set(doc(g, "docNumbers/SEF_ccar_2026-11-0050"), { number: "2026-11-0050", type: "ccar", path: "ccars/CF", by: "gso" });
  b.delete(doc(g, "docNumbers/GF_ccar_2026-11-0050"));
  b.update(doc(g, "ccars/CF"), { fund: "SEF" });
  await assertSucceeds(b.commit());
  await assertFails(updateDoc(doc(g, "ccars/CF"), { fund: "XX" }), "only a real fund");
  // the office's End-Users (or the GSO) mark which CAR items go to the History of Repair — and nothing else
  await assertSucceeds(updateDoc(doc(ctx("eu"), "ccars/C1"), { repairLines: ["l1"] }));
  await assertFails(updateDoc(doc(ctx("eu2"), "ccars/C1"), { repairLines: [] }), "another office's End-User");
  await assertFails(updateDoc(doc(ctx("eu"), "ccars/C1"), { repairLines: ["l1"], total: 1 }), "only the marks");
  await assertSucceeds(updateDoc(doc(g, "ccars/C1"), { repairLines: [] }));
});


test("the GSO cancels an approved AIR Accounting has not posted", async () => {
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
    await setDoc(doc(d, "airs/A_CX"), baseAir({ status: "approved", airNo: "2026-11-0099" }));
    await setDoc(doc(d, "airs/A_CXP"), baseAir({ status: "approved", airNo: "2026-11-0098", posting: { posted: true } })); });
  await assertFails(updateDoc(doc(ctx("acc"), "airs/A_CX"), { status: "cancelled", cancel: { reason: "x" } }), "only the GSO");
  await assertFails(updateDoc(doc(ctx("gso"), "airs/A_CXP"), { status: "cancelled", cancel: { reason: "x" } }), "not once posted");
  await assertFails(updateDoc(doc(ctx("gso"), "airs/A_CX"), { status: "cancelled", cancel: { reason: "x" }, airNo: "" }), "it keeps its number");
  await assertSucceeds(updateDoc(doc(ctx("gso"), "airs/A_CX"), { status: "cancelled", cancel: { reason: "duplicate encoding" } }));
});


test("items classified wrongly at inspection: the GSO moves them between the AIR and its CAR, neither posted", async () => {
  const { writeBatch } = await import("firebase/firestore");
  const ccar = (o = {}) => ({ fund: "GF", number: "2026-12-0001", date: "2026-12-03", office: "MHO", supplier: "ABC", lines: [{ id: "L9", component: "goods", amount: 500 }], total: 500,
    status: "accepted", posting: { posted: false }, fromAirId: "A_MV", ...o });
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
    await setDoc(doc(d, "airs/A_MV"), baseAir({ status: "approved", airNo: "2026-12-0010", lines: [line(), line({ id: "L2", issuedQty: 2 })] }));
    await setDoc(doc(d, "airs/A_ALL"), baseAir({ status: "ccar", airNo: "", ccarId: "C_ALL", ccarNo: "2026-12-0002", lines: [line({ category: "noninv" })] }));
    await setDoc(doc(d, "ccars/C_ALL"), ccar({ number: "2026-12-0002", fromAirId: "A_ALL" }));
    await setDoc(doc(d, "airs/A_POST"), baseAir({ status: "approved", airNo: "2026-12-0011", posting: { posted: true } })); });
  const g = ctx("gso"), a = ctx("acc");
  // AIR → a new CAR: the CAR is made from this AIR in the same write
  let b = writeBatch(g);
  b.set(doc(g, "ccars/C_NEW"), ccar());
  b.update(doc(g, "airs/A_MV"), { lines: [line({ id: "L2", issuedQty: 2 })], total: 130000, status: "issued", ccarId: "C_NEW", ccarNo: "2026-12-0001" });
  await assertSucceeds(b.commit());
  await assertFails(updateDoc(doc(g, "airs/A_MV"), { ccarId: "C_ALL" }), "only a CAR made from this AIR");
  await assertFails(updateDoc(doc(g, "airs/A_MV"), { airNo: "OTHER", status: "approved" }), "its AIR No. stays");
  await assertFails(updateDoc(doc(a, "airs/A_MV"), { status: "ccar" }), "Accounting doesn't move items");
  await assertFails(updateDoc(doc(g, "airs/A_POST"), { status: "ccar", lines: [] }), "not once Accounting posted the AIR");
  // CAR → AIR for a delivery that all went to the CAR: the AIR takes its AIR No. now (claimed in the same write); the empty CAR is cancelled
  await assertFails(updateDoc(doc(g, "airs/A_ALL"), { status: "approved", airNo: "2026-12-0050", ccarId: "", ccarNo: "" }), "not without claiming its AIR No.");
  b = writeBatch(g);
  b.set(doc(g, "docNumbers/GF_air_2026-12-0050"), { number: "2026-12-0050", type: "air", path: "airs/A_ALL", by: "gso" });
  b.update(doc(g, "airs/A_ALL"), { status: "approved", airNo: "2026-12-0050", airDate: "2026-12-03", lines: [line()], total: 130000, ccarId: "", ccarNo: "" });
  b.update(doc(g, "ccars/C_ALL"), { status: "cancelled", cancel: { reason: "All its items were moved to AIR 2026-12-0050", toAir: "2026-12-0050" } });
  await assertSucceeds(b.commit());
  await assertFails(updateDoc(doc(g, "airs/A_ALL"), { status: "submitted" }), "never back to inspection this way");
});

test("an AIR's fund: set by the GSO at inspection, or moved later with its AIR No.", async () => {
  const { writeBatch } = await import("firebase/firestore");
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
    await setDoc(doc(d, "airs/A_F1"), baseAir({ status: "submitted", airNo: "" }));
    await setDoc(doc(d, "airs/A_F2"), baseAir({ status: "approved", airNo: "2026-11-0201" }));
    await setDoc(doc(d, "docNumbers/GF_air_2026-11-0201"), { number: "2026-11-0201", type: "air", path: "airs/A_F2", by: "gso" }); });
  const g = ctx("gso");
  // at inspection, before it has a number
  await assertSucceeds(updateDoc(doc(g, "airs/A_F1"), { status: "approved", airNo: "2026-11-0300", fund: "SEF", inspection: {}, acceptance: {} }));
  // later, only with its AIR No. claimed in the new fund
  await assertFails(updateDoc(doc(g, "airs/A_F2"), { fund: "SEF" }), "not without its number");
  const b = writeBatch(g);
  b.set(doc(g, "docNumbers/SEF_air_2026-11-0201"), { number: "2026-11-0201", type: "air", path: "airs/A_F2", by: "gso" });
  b.delete(doc(g, "docNumbers/GF_air_2026-11-0201"));
  b.update(doc(g, "airs/A_F2"), { fund: "SEF" });
  await assertSucceeds(b.commit());
  await assertFails(updateDoc(doc(ctx("acc"), "airs/A_F2"), { fund: "GF" }), "only the GSO");
});


test("the card reference of an item: administrators set it, not the GSO or Accounting", async () => {
  await env.withSecurityRulesDisabled(async c => { await setDoc(doc(c.firestore(), "assets/REF1"), asset({ source: { kind: "import" } })); });
  await assertSucceeds(updateDoc(doc(ctx("ad"), "assets/REF1"), { cardRef: "PAR No. 2019-05-0012" }));
  await assertFails(updateDoc(doc(ctx("gso"), "assets/REF1"), { cardRef: "x" }));
  await assertFails(updateDoc(doc(ctx("acc"), "assets/REF1"), { cardRef: "x" }));
});


test("feedback 11-7: numbers of cancelled documents, fund moves with documents, AIR correction, transfer numbers and dates", async () => {
  const { writeBatch } = await import("firebase/firestore");
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
    await setDoc(doc(d, "issuances/RC1"), baseDoc({ docType: "ris", number: "2026-11-0500", status: "cancelled" }));
    await setDoc(doc(d, "docNumbers/GF_ris_2026-11-0500"), { number: "2026-11-0500", type: "ris", path: "issuances/RC1", by: "gso" });
    await setDoc(doc(d, "airs/A_MV"), baseAir({ status: "approved", airNo: "2026-11-0601" }));
    await setDoc(doc(d, "issuances/PMV"), baseDoc({ airId: "A_MV", number: "2026-11-0602" }));
    await setDoc(doc(d, "assets/AMV"), asset({ source: { kind: "par", docId: "PMV" } }));
    await setDoc(doc(d, "docNumbers/GF_air_2026-11-0601"), { number: "2026-11-0601", type: "air", path: "airs/A_MV", by: "gso" });
    await setDoc(doc(d, "docNumbers/GF_par_2026-11-0602"), { number: "2026-11-0602", type: "par", path: "issuances/PMV", by: "gso" });
    await setDoc(doc(d, "movements/ITR1"), { docType: "itr", number: "2026-11-0700", fund: "GF", date: "2026-11-05", status: "done", needsPosting: false, posting: { posted: false }, lines: [] }); });
  const g = ctx("gso");
  // a cancelled RIS gives its number back
  await assertSucceeds(deleteDoc(doc(g, "docNumbers/GF_ris_2026-11-0500")));
  // an AIR moves to another fund with its unposted PAR and the PAR's item, every number claimed there
  const b = writeBatch(g);
  b.set(doc(g, "docNumbers/TF_air_2026-11-0601"), { number: "2026-11-0601", type: "air", path: "airs/A_MV", by: "gso" });
  b.set(doc(g, "docNumbers/TF_par_2026-11-0602"), { number: "2026-11-0602", type: "par", path: "issuances/PMV", by: "gso" });
  b.delete(doc(g, "docNumbers/GF_air_2026-11-0601")); b.delete(doc(g, "docNumbers/GF_par_2026-11-0602"));
  b.update(doc(g, "airs/A_MV"), { fund: "TF" }); b.update(doc(g, "issuances/PMV"), { fund: "TF" }); b.update(doc(g, "assets/AMV"), { fund: "TF" });
  await assertSucceeds(b.commit());
  await assertFails(updateDoc(doc(g, "issuances/PMV"), { fund: "SEF" }), "a document follows its AIR's fund only");
  // the GSO corrects an approved AIR's date and items
  await assertSucceeds(updateDoc(doc(g, "airs/A_MV"), { airDate: "2026-10-30", total: 1, lines: [] }));
  // a transfer's date and (2026) number
  await assertSucceeds(updateDoc(doc(g, "movements/ITR1"), { date: "2026-11-04" }));
  await assertSucceeds(updateDoc(doc(g, "movements/ITR1"), { number: "2026-11-0701", renumbered: [] }));
  await assertFails(updateDoc(doc(ctx("acc"), "movements/ITR1"), { number: "X" }), "only the GSO");
});

test("rename office: administrators change only the office name on users and records", async () => {
  await env.withSecurityRulesDisabled(async c => { const d = c.firestore();
    await setDoc(doc(d, "airs/RO1"), baseAir({ status: "issued", posting: { posted: true }, airNo: "2026-11-0901", office: "Office of the Municipal Accountant" }));
    await setDoc(doc(d, "assets/RO2"), asset({ holder: { name: "Juan", position: "Clerk", office: "Office of the Municipal Accountant" }, location: "Office of the Municipal Accountant" }));
    await setDoc(doc(d, "movements/RO3"), { docType: "itr", number: "2026-11-0901", fund: "GF", status: "done", from: { name: "A", office: "Office of the Municipal Accountant" }, to: { name: "B", office: "GSO" } }); });
  const a = ctx("ad"), NEW = "Municipal Accounting Office";
  await assertSucceeds(updateDoc(doc(a, "users/ad"), { office: NEW }));
  await assertSucceeds(updateDoc(doc(a, "users/sa"), { office: NEW }));
  await assertSucceeds(updateDoc(doc(a, "airs/RO1"), { office: NEW }));
  await assertSucceeds(updateDoc(doc(a, "assets/RO2"), { "holder.office": NEW, location: NEW }));
  await assertSucceeds(updateDoc(doc(a, "movements/RO3"), { "from.office": NEW }));
  await assertFails(updateDoc(doc(a, "movements/RO3"), { "from.name": "Pedro" }), "only the office inside from / to");
  await assertFails(updateDoc(doc(a, "airs/RO1"), { office: "X", total: 1 }), "nothing but the office");
  await assertFails(updateDoc(doc(ctx("gso"), "airs/RO1"), { office: "X" }), "administrators only");
  await assertFails(updateDoc(doc(ctx("eu"), "users/eu"), { office: "X" }), "users don't change their own office");
});

test("Trust Fund property to the General Fund: no form and no number, always posted by Accounting", async () => {
  const mv = (o = {}) => ({ docType: "fund", kind: "transfer", number: "", fund: "TF", status: "done", needsPosting: true, posting: { posted: false }, fundTransfer: { from: "TF", to: "GF" }, lines: [], ...o });
  await assertSucceeds(setDoc(doc(ctx("gso"), "movements/F1"), mv()));
  await assertFails(setDoc(doc(ctx("gso"), "movements/F2"), mv({ number: "2026-12-0001" })), "no number of its own");
  await assertFails(setDoc(doc(ctx("gso"), "movements/F3"), mv({ needsPosting: false })), "Accounting posts it");
  await assertFails(setDoc(doc(ctx("acc"), "movements/F4"), mv()), "made by the GSO");
  await assertSucceeds(updateDoc(doc(ctx("acc"), "movements/F1"), { posting: { posted: true, ref: "JEV 1" } }));
});
