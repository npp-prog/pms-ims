// How to use PIMS: a short guide, by role, in the order the work flows.
import { S } from "../state.js";
import { ROLE_NAMES } from "../core/catalog.js";
import { esc } from "../ui.js";

const STEPS = [
  ["End-User", "Encode the Delivery Report", "Acceptance & Inspection → New Delivery Report. Enter the fund, supplier, PO and invoice, and everything delivered (items and services) as on the invoice. Attach the photo and the invoice, then Submit to the GSO."],
  ["GSO", "Inspect and accept", "Acceptance & Inspection → For Inspection. Record the inspection and acceptance and classify each line: inventoriable (PPE, semi-expendable, supplies) goes on the AIR; non-inventoriable (goods, labor / services) on a CAR. Or return it to the End-User with a reason."],
  ["GSO", "Issue PAR, ICS or RIS", "Issuance → For Issuance. Open the AIR and issue a PAR for PPE, an ICS for semi-expendable property and a RIS for supplies. Partial quantities are allowed. Print the form, have it signed and attach the signed copy."],
  ["Accounting", "Post", "Accounting → For Posting. Post the AIR with its PAR / ICS (date and JEV No.); the items then enter the PPE and Semi-Expendable registries. RIS are posted through the RSMI (Accounting → Reports → RSMI)."],
  ["GSO", "Look after the property", "Property → PPE or Semi-Expendable Registry. Open an item to print its Property Card, Ledger Card or ID tags (QR), transfer it (PTR / ITR), return it to the GSO (PRS / RRSP) or dispose of it."],
  ["Accounting", "Month end", "Accounting → Depreciation (post the month), TB Reconciliation (compare with the Trial Balance) and Reports (RSMI, Summary by Account, monitoring)."],
  ["End-User", "Repairs", "Property → History of Repair → Request repair on an item held by your office. The GSO inspects it before and after the repair; Accounting posts it."]
];
const TIPS = [
  ["Fund", "Choose the fund (General Fund, Special Education Fund, Trust Fund) at the top of the menu: every list and every new document follows it."],
  ["Send to DMS", "Every printable document has Send to DMS beside Print: its PDF goes to the DMS for routing and signatures."],
  ["Corrections", "A wrong PAR, ICS or RIS is cancelled (with a reason) before it is posted; its quantities return to the AIR and its number can be used again."],
  ["Scanning a QR tag", "Scanning an item's ID tag opens its record, even without signing in."]
];

export function guide(main) {
  const r = S.account?.role;
  main.innerHTML = `<div class="page-head"><div><h1>How to use PIMS</h1></div></div>
    <div class="card"><h3>The flow</h3>
      <ol class="guide-steps">${STEPS.map(([who, t, d]) => `<li><span class="badge ${ROLE_NAMES[r] && who.startsWith(ROLE_NAMES[r].split(" ")[0]) ? "b-dark" : ""}">${esc(who)}</span><b>${esc(t)}</b><p>${esc(d)}</p></li>`).join("")}</ol></div>
    <div class="card"><h3>Good to know</h3><dl class="kv">${TIPS.map(([t, d]) => `<dt>${esc(t)}</dt><dd>${esc(d)}</dd>`).join("")}</dl></div>`;
}
guide.deps = [];
