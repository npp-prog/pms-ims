// The privacy notice of PIMS (Data Privacy Act of 2012, RA 10173): what PIMS keeps, why, who sees it, how long,
// and how to reach the Data Protection Officer. Open to anyone, signed in or not (#/privacy).

export function privacyHtml() {
  return `<article class="privacy">
    <h1>Privacy notice</h1>
    <p>The Municipal Government of Candoni uses PIMS, its Property and Inventory Management System, to receive, inspect, issue and
      account for the municipality's property and supplies. It processes personal information under the Data Privacy Act of 2012
      (Republic Act No. 10173), its Implementing Rules and Regulations and the issuances of the National Privacy Commission.</p>

    <h2>What PIMS keeps</h2>
    <ul>
      <li><b>Your account:</b> name, email address, office, position, role and contact number, and your picture when you sign in with
        Google; when you sign in (handled by Google Firebase Authentication).</li>
      <li><b>Deliveries and documents:</b> Delivery Reports, AIR, CAR, PAR, ICS, RIS, transfers, returns, disposals and repairs, with what
        those forms ask for: suppliers, invoice and purchase order numbers, amounts, and the names, positions and offices of end-users,
        accountable officers, inspectors and signatories.</li>
      <li><b>Property records:</b> each item's accountable officer, office, location, condition and history.</li>
      <li><b>Attachments:</b> photos of deliveries, invoices, signed forms and the other files uploaded to a record.</li>
      <li><b>Records of actions:</b> who encoded, inspected, issued, posted, corrected or cancelled a record, and when.</li>
    </ul>

    <h2>Why</h2>
    <p>To carry out the municipality's functions and its obligations under the law: receiving and inspecting deliveries, issuing property
      and supplies to the offices and persons accountable for them, keeping the property and inventory records, and accounting for them
      to the Commission on Audit and other oversight bodies (RA 10173, Sections 12 (c) and (e), and 13 (b) and (f)). Personal information
      is not used for anything else, nor sold or shared for marketing.</p>

    <h2>Who sees it</h2>
    <ul>
      <li><b>End-Users</b> see their office's Delivery Reports, the PAR, ICS and RIS issued to their office, the property their office holds,
        and their repair requests.</li>
      <li><b>The General Services Office, the Accounting Office and administrators</b> see the records their work needs to inspect, issue,
        post and report on the municipality's property.</li>
      <li>The <b>QR code on an item's ID tag</b> opens a public page so the item can be identified: its property number, description,
        account, fund, date acquired, accountable officer, office, location, condition and status. Nothing else is shown without signing in.</li>
    </ul>

    <h2>Service providers</h2>
    <p>PIMS runs on Google Firebase (accounts and database, including attachments) and Netlify (the website), which store the data on the
      municipality's behalf under their data processing terms. When a user chooses <b>Send to DMS</b>, the document's PDF goes to the
      municipality's Document Management System, where <a href="https://dms.mgocandoni.com/privacy" target="_blank" rel="noopener">its own privacy notice</a> applies.</p>

    <h2>How long</h2>
    <p>Property and inventory records are public records, kept for as long as the Commission on Audit's rules and the National Archives of
      the Philippines' records disposition schedules require, then disposed of as those schedules allow. Accounts of people who leave are
      deactivated; their actions stay in the records.</p>

    <h2>How it is protected</h2>
    <p>Access is checked on Google's servers for every read and write; data travels encrypted and is stored encrypted. Every action is
      recorded in an audit trail that cannot be changed or deleted; a posted record changes only when Accounting unposts it. Accounts are
      approved by an administrator.</p>

    <h2>Your rights</h2>
    <p>You may ask to be informed about, to access, and to correct the personal information about you, to object to its processing, and to
      have it erased or blocked where it is not needed for a public record or a legal obligation; you may also file a complaint with the
      National Privacy Commission (privacy.gov.ph). You can correct your own name, position and contact number in My Profile.</p>

    <h2>Contact</h2>
    <p>Data Protection Officer, Municipal Government of Candoni (Municipal Building, Rizal St., Candoni, Negros Occidental).</p>
  </article>`;
}

/** Inside the app (signed in). */
export function privacy(main) { main.innerHTML = privacyHtml(); }
privacy.deps = [];

/** For someone not signed in: the notice with a way to sign in. */
export function renderPublicPrivacy(root, onSignIn) {
  root.innerHTML = `<div class="privacy-standalone" role="main"><div class="pt-head"><a class="pt-home" href="#/" title="Home"><img src="assets/municipal-seal.png" alt="Seal of the Municipality of Candoni"><div><b>PIMS</b><span>Property &amp; Inventory Management · Municipal Government of Candoni</span></div></a>
    <button class="btn primary" id="pv-signin">Sign in</button></div>${privacyHtml()}</div>`;
  root.querySelector("#pv-signin").onclick = onSignIn;
}
