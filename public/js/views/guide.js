// How to use PIMS: a short guide, by role, in the order the work flows. The reader's own steps are highlighted.
import { S } from "../state.js";
import { esc } from "../ui.js";

// [role key(s), who, title, how] — the menu paths are the ones each role sees
const STEPS = [
  [["enduser"], "End-User", "Encode the Delivery Report", "Delivery Reports → New Delivery Report. Enter the fund, supplier, PO and invoice, and everything delivered (items and services) as on the invoice, with each item's unit cost. Save it, then on its page choose the photo of the delivery and the invoice (each is attached as soon as it is chosen) and press Submit to GSO."],
  [["gso"], "GSO", "Inspect and accept", "Acceptance & Inspection → For Inspection. Open the Delivery Report and press Inspect & approve: record the inspection and acceptance and classify each line — inventoriable (PPE, semi-expendable, supplies) goes on the AIR, non-inventoriable (goods, labor / services) on a CAR. Leave the AIR No. blank to take the next free number. Or return it to the End-User with the reason."],
  [["gso"], "GSO", "Issue PAR, ICS or RIS", "Issuance → For Issuance. Open the AIR and issue a PAR for PPE, an ICS for semi-expendable property and a RIS for supplies; partial quantities are allowed. Then follow the page's checklist: print it, have it signed, attach the signed copy."],
  [["accounting"], "Accounting", "Post", "Accounting → For Posting. Tick what to post and enter the posting date and JEV No.; the items then enter the PPE and Semi-Expendable registries. RIS are posted through the RSMI (Accounting → Reports → RSMI)."],
  [["gso"], "GSO", "Look after the property", "Property → PPE or Semi-Expendable Registry. Open an item to print its Property Card, Ledger Card or ID tags (QR), or correct its record; tick items in the list to transfer them (PTR / ITR), return them to the GSO (PRS / RRSP) or dispose of them."],
  [["accounting"], "Accounting", "Month end", "Accounting → TB Reconciliation (enter the month's Trial Balance), then Depreciation (post the month) and Reports (RSMI, Summary by Account, monitoring)."],
  [["enduser"], "End-User", "Repairs", "My Office → Office Property → Request repair on the item. The GSO inspects it before and after the repair; Accounting posts it; it then appears in the item's History of Repair."],
  [["admin", "superadmin"], "Administrator", "Accounts and settings", "Administration → Users & Roles: open a new registration and press Approve as <role> (or Decline with a note). Settings: offices (Rename office changes a name everywhere), thresholds, signatories and document numbering — the next number of each series, if PIMS should continue from the last number used in PMS. Data Import brings over PMS and IMS records."]
];
const TIPS = [
  ["Fund", "Choose the fund (General Fund, Special Education Fund, Trust Fund) at the top of the menu: every list and every new document follows it."],
  ["Next step", "On every document's page, the filled button under the title is the next thing to do; rarer actions (change number, change fund, cancel) are under More."],
  ["Send to DMS", "Every printable document has Send to DMS beside Print: its PDF goes to the DMS for routing and signatures."],
  ["Corrections", "A wrong PAR, ICS or RIS is cancelled (with a reason) before it is posted; its quantities return to the AIR and its number can be used again."],
  ["Numbers", "Automatic numbering skips numbers already used (for example by records brought over from PMS) and takes the next free one. To use a particular number, type it in the number box."],
  ["Phones", "Every page works on a phone: lists show as cards, with Filters and Sort at the top."],
  ["Scanning a QR tag", "Scanning an item's ID tag opens its record, even without signing in."]
];

export function guide(main) {
  const r = S.account?.role;
  const mine = keys => keys.includes(r);
  main.innerHTML = `<div class="page-head"><div><h1>How to use PIMS</h1></div></div>
    <div class="card"><h3>The flow</h3>${["enduser", "gso", "accounting", "admin", "superadmin"].includes(r) ? `<p class="small muted">Your steps are marked.</p>` : ""}
      <ol class="guide-steps">${STEPS.map(([keys, who, t, d]) => `<li class="${mine(keys) ? "mine" : ""}"><span class="badge ${mine(keys) ? "b-dark" : ""}">${esc(who)}</span><b>${esc(t)}</b><p>${esc(d)}</p></li>`).join("")}</ol></div>
    <div class="card"><h3>Good to know</h3><dl class="kv">${TIPS.map(([t, d]) => `<dt>${esc(t)}</dt><dd>${esc(d)}</dd>`).join("")}</dl></div>`;
}
guide.deps = [];

/** How to use PIMS for someone not signed in (from the sign-in page's menu and footer), with Sign in at the top. */
export function renderPublicGuide(root, onSignIn) {
  root.innerHTML = `<div class="privacy-standalone" role="main"><div class="pt-head"><a class="pt-home" href="#/" title="Home"><img src="assets/municipal-seal.png" alt="Seal of the Municipality of Candoni"><div><b>PIMS</b><span>Property &amp; Inventory Management · Municipal Government of Candoni</span></div></a>
    <button class="btn primary" id="pg-signin">Sign in</button></div><div id="pg-body"></div></div>`;
  guide(root.querySelector("#pg-body"));
  root.querySelector("#pg-signin").onclick = onSignIn;
}
