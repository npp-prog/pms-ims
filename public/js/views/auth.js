// Sign-in (Google or email/password), registration and account-state screens.
import {
  auth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  sendPasswordResetEmail, sendEmailVerification, signOut, authError, db, doc, getDoc
} from "../fb.js";
import { $, esc, toast, busy, fmtDate, officeSelect, lineSkeleton } from "../ui.js";
import { register, claimSuperadmin, isBootstrapEmail, myInvite, acceptInvite } from "../data.js";
import { ROLE_NAMES, accountName, fundName } from "../core/catalog.js";
import { settings } from "../state.js";

const G = `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;

const CHK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>`;
// The sign-in page, as in the DMS: a light top bar (seal and name), a heading at the left, the sign-in card at the right,
// and below them a short demo of a sample delivery going through PIMS (a step every 3 seconds; nothing here is real data).
const landingBar = () => `<header class="landing-bar">
    <a class="landing-brand" href="#/" title="Home"><img src="assets/municipal-seal.png" alt="Municipal seal"><span><b>Property &amp; Inventory Management System</b><span>Municipal Government of Candoni</span></span></a>
    <a class="landing-link" href="#/privacy">Privacy notice</a></header>`;
const heroCopy = () => `<div class="landing-copy">
    <h1>Property, received and accounted for.</h1>
    <p>Accept deliveries, issue PAR, ICS and RIS, keep the property registers and post them in Accounting: every item of the Municipal Government of Candoni, from delivery to disposal, in one place.</p>
    <div class="pillars"><span>ACCOUNTABILITY.</span><span>TRANSPARENCY.</span><span>SERVICE.</span></div></div>`;

const DI = {
  box: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
  check: '<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
  tag: '<path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
  book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M9 9l2 2 4-4"/>',
  tick: '<path d="M20 6L9 17l-5-5"/>', file: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/>'
};
const ico = k => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${DI[k]}</svg>`;
const DEMO = [
  { label: "Deliver", icon: "box", text: "The End-User encodes the Delivery Report with a photo of the delivery and its invoice, and submits it to the GSO." },
  { label: "Inspect", icon: "check", text: "The GSO inspects and accepts the delivery: the AIR gets its number, and each item its class (PPE, semi-expendable or supplies)." },
  { label: "Issue", icon: "tag", text: "The GSO issues the items on PAR, ICS or RIS to the accountable officer, with property numbers and QR tags." },
  { label: "Post", icon: "book", text: "Accounting posts the AIR and its documents: the items enter the registers, the ledger cards and depreciation." }
];
const DEMO_WHO = ["End-User", "GSO", "Accountable officer", "Accounting"];
const demoSheet = step => `<div class="demo-sheet step-${step}">
    <div class="demo-sheet-head"><img src="assets/municipal-seal.png" alt=""><div><b>ACCEPTANCE AND INSPECTION REPORT</b><span>Municipal Government of Candoni</span></div></div>
    <div class="demo-rows">${[["Supplier", "Sample Supplier"], ["Office", "Requesting office"], ["Item", "Desktop computer"], ["Quantity", "2 units"], ["Amount", "₱ 116,000.00"], ["Fund", "General Fund"], ["Class", step ? "PPE" : "—"]]
      .map(([k, v], i) => `<div class="demo-row" style="--i:${i}"><span>${k}</span><b>${v}</b></div>`).join("")}</div>
    <div class="demo-sign"><svg viewBox="0 0 200 60" class="${step > 1 ? "drawn" : ""}" aria-hidden="true"><path d="M8 42 C 22 10, 34 10, 30 38 S 52 48, 60 26 S 74 8, 80 34 S 98 50, 108 30 C 114 20, 122 22, 124 34 S 140 44, 152 28 L 190 24"/></svg>
      <span class="demo-sign-line">Inspection Officer</span>${step >= 1 ? `<span class="demo-badge">${ico("tick")} AIR No. assigned</span>` : ""}</div>
    ${step === 3 ? `<div class="demo-stamp">POSTED</div>` : ""}</div>`;
const demoStage = step => { const d = DEMO[step]; return `<div class="demo-copy"><span class="demo-icon">${ico(d.icon)}</span><h3>${d.label}</h3><p>${d.text}</p>
    ${step === 0 ? `<span class="demo-upload">${ico("file")} Photo and invoice attached</span>` : ""}</div>
  <div class="demo-visual">${demoSheet(step)}${step >= 2 ? `<ol class="demo-route${step === 3 ? " done" : ""}">${DEMO_WHO.map((o, i) => `<li style="--i:${i}"><span></span>${o}</li>`).join("")}</ol>` : ""}</div>`; };
function startDemo(root) {
  const el = $(".demo-stage", root); if (!el) return;
  let step = 0;
  const tick = () => {
    if (!document.body.contains(el)) return; // the page has changed: stop
    step = (step + 1) % DEMO.length; el.innerHTML = demoStage(step);
    if (step === 1) { const sv = $(".demo-sign svg", el); setTimeout(() => sv?.classList.add("drawn"), 700); }
    setTimeout(tick, 3000);
  };
  setTimeout(tick, 3000);
}

export function renderSetupNeeded(root) {
  root.innerHTML = `<div class="center-screen"><div class="card setup"><h2>Firebase is not connected yet</h2>
    <p>Open <code>public/js/firebase-config.js</code> and paste your Firebase project's web app config, then redeploy. The README walks through it step by step.</p></div></div>`;
}

/**
 * The page a scanned QR tag opens for someone not signed in: the item's tag details, read without an account.
 * onSignIn shows the sign-in screen; once signed in, the same link opens the full record.
 */
export async function renderPublicTag(root, id, onSignIn) {
  root.innerHTML = `<div class="center-screen"><div class="card skel-tagcard">${lineSkeleton(4)}</div></div>`;
  let a = null, denied = false;
  try { const snap = await getDoc(doc(db, "assets", id)); a = snap.exists() ? snap.data() : null; } catch (e) { denied = e?.code === "permission-denied"; }
  const row = (k, v) => v ? `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>` : "";
  const STATUS = { active: "In use", returned: "Returned to the GSO", disposed: "Disposed" };
  root.innerHTML = `<div class="center-screen" role="main"><div class="auth-box public-tag">
      <div class="pt-head"><img src="assets/municipal-seal.png" alt="Seal of the Municipality of Candoni"><div><b>PIMS</b><span>Property &amp; Inventory Management · Municipal Government of Candoni</span></div></div>
      ${a ? `<h1 class="pt-no">${esc(a.propertyNo || "No property number")}</h1><p class="muted" style="margin-top:-.2rem">${esc(a.description || "")}</p>
        <dl class="kv">${row("Account", a.accountCode ? `${a.accountCode} ${accountName(a.accountCode)}` : "")}${row("Fund", a.fund ? fundName(a.fund) : "")}
          ${row("Type", a.itemType === "sx" ? "Semi-expendable property" : "Property, plant and equipment")}${row("Date acquired", a.dateAcquired ? fmtDate(a.dateAcquired) : "")}
          ${row("Accountable officer", a.holder?.name)}${row("Office", a.holder?.office)}${row("Location", a.location)}${row("Condition", a.condition)}${row("Status", STATUS[a.status] || a.status)}</dl>`
        : denied ? `<h2>Property tag</h2><p class="muted">This item can't be shown without signing in. It may have been cancelled — or, if every tag shows this, the administrator still needs to publish the current Firestore security rules. Sign in to see the item.</p>`
        : `<h2>Property tag</h2><p class="muted">This item could not be found. It may have been cancelled, or the tag is from another system.</p>`}
      <button class="btn primary block" id="pt-signin" style="margin-top:1.2rem">Sign in for the full record</button></div></div>`;
  $("#pt-signin", root).onclick = onSignIn;
}

export function renderLogin(root, mode = "signin") {
  const create = mode === "create";
  root.innerHTML = `<div class="landing" role="main">${landingBar()}
    <div class="landing-hero">${heroCopy()}
    <section class="auth-panel"><div class="auth-box">
      <h2>${create ? "Create your account" : "Sign in"}</h2>
      ${create ? `<p class="muted small" style="margin-top:0">After creating your account, fill in your office details. An administrator approves your access.</p>` : ""}
      <button class="gbtn" id="g">${G} Continue with Google</button>
      <div class="or">or use your email</div>
      <form id="f" class="grid" novalidate>
        <div><label for="em">Email address</label><input type="email" id="em" autocomplete="email" required></div>
        <div><label for="pw">Password</label><input type="password" id="pw" autocomplete="${create ? "new-password" : "current-password"}" required minlength="8"></div>
        ${create ? `<div><label for="pw2">Confirm password</label><input type="password" id="pw2" autocomplete="new-password" required></div><p class="xs muted" style="margin:0">At least 8 characters.</p>` : ""}
        <button class="btn primary block" type="submit">${create ? "Create account" : "Sign in"}</button>
      </form>
      <div class="form-msg err" id="msg" role="alert"></div>
      <div class="auth-links">${create
        ? `<button class="link" id="to-in">I already have an account</button>`
        : `<button class="link" id="to-create">Create an account</button><button class="link" id="forgot">Forgot password?</button>`}</div>
      <p class="xs muted" style="margin-top:1.4rem">For official use of the Municipal Government of Candoni. Personal information is processed under the Data Privacy Act of 2012 (RA 10173): see the <a href="#/privacy">privacy notice</a>.</p>
    </div></section></div>
    <section class="demo" aria-label="How PIMS works"><div class="demo-stage">${demoStage(0)}</div></section></div>`;
  startDemo(root);
  const msg = (t, ok) => { const m = $("#msg"); m.textContent = t; m.className = "form-msg " + (ok ? "ok" : "err"); };
  $("#g").onclick = async () => {
    const p = new GoogleAuthProvider(); p.setCustomParameters({ prompt: "select_account" });
    try { await signInWithPopup(auth, p); }
    catch (e) {
      if (["auth/popup-blocked", "auth/operation-not-supported-in-this-environment", "auth/cancelled-popup-request"].includes(e.code)) await signInWithRedirect(auth, p).catch(x => msg(authError(x)));
      else if (e.code !== "auth/popup-closed-by-user") msg(authError(e));
    }
  };
  $("#f").onsubmit = async ev => {
    ev.preventDefault();
    const em = $("#em").value.trim(), pw = $("#pw").value;
    if (!em) return msg("Enter your email address.");
    if (!pw) return msg("Enter your password.");
    try {
      if (create) {
        if (pw.length < 8) return msg("Use a password of at least 8 characters.");
        if (pw !== $("#pw2").value) return msg("The passwords do not match.");
        const c = await createUserWithEmailAndPassword(auth, em, pw);
        sendEmailVerification(c.user).catch(() => {});
      } else await signInWithEmailAndPassword(auth, em, pw);
    } catch (e) { msg(authError(e)); }
  };
  if (create) $("#to-in").onclick = () => renderLogin(root, "signin");
  else {
    $("#to-create").onclick = () => renderLogin(root, "create");
    $("#forgot").onclick = async () => {
      const em = $("#em").value.trim() || (prompt("Email address of your account:") || "").trim();
      if (!em) return;
      try { await sendPasswordResetEmail(auth, em); msg(`If an account exists for ${em}, a reset link has been sent. Check Spam too.`, true); }
      catch (e) { msg(authError(e)); }
    };
  }
}

/** No account record yet, or pending / declined / disabled. */
export function renderAccountState(root, acc) {
  const u = auth.currentUser;
  if (!acc) return renderRegister(root, null);
  let title, body = "";
  if (acc.status === "pending") {
    title = "Waiting for approval";
    body = `<p>Your registration was received on ${fmtDate(acc.createdAt)}. An administrator will confirm your office and assign your role (End-User, GSO or Accounting). This page updates on its own.</p>
      ${u.providerData?.[0]?.providerId === "password" && !u.emailVerified ? `<div class="notice warn">Please confirm your email address using the link sent to <b>${esc(u.email)}</b>. <button class="link" id="resend">Send again</button></div>` : ""}
      <button class="btn" id="edit">Edit my registration</button>`;
  } else if (acc.status === "declined") {
    title = "Registration not approved";
    body = `${acc.note ? `<div class="notice bad">${esc(acc.note)}</div>` : ""}<p>If you think this is a mistake, contact the system administrator.</p>`;
  } else {
    title = "Account disabled";
    body = `<p>This account can no longer use the system. Contact the system administrator.</p>`;
  }
  root.innerHTML = `<div class="center-screen"><div class="card" style="max-width:520px;width:100%">
    <div style="text-align:center"><img src="assets/municipal-seal.png" alt="" width="64" height="64"><h2>${title}</h2><p class="muted small">${esc(u.email)}</p></div>
    ${body}<div style="margin-top:1.2rem"><button class="btn block" id="out">Sign out</button></div></div></div>`;
  $("#out").onclick = () => signOut(auth);
  $("#edit") && ($("#edit").onclick = () => renderRegister(root, acc));
  $("#resend") && ($("#resend").onclick = () => sendEmailVerification(u).then(() => toast("Verification email sent.", "ok")));
}

function renderRegister(root, acc) {
  const u = auth.currentUser;
  const boot = isBootstrapEmail(u.email);
  const offices = settings().offices;
  root.innerHTML = `<div class="center-screen"><div class="card auth-box wide">
    <div class="card-head"><div><h2>${acc ? "Update your registration" : "Complete your registration"}</h2><p class="muted small" style="margin:0">Signed in as <b>${esc(u.email)}</b></p></div><img src="assets/municipal-seal.png" alt="" width="54" height="54"></div>
    <div id="inv"></div>
    ${boot && !acc ? `<div class="notice info">This email is the system's designated <b>Super Administrator</b>. ${u.emailVerified ? "Fill in your details and claim access." : "Verify your email address first (check your inbox), then reload this page."}</div>` : ""}
    <form id="rf" class="grid g2" novalidate>
      <div class="spanall"><label class="req">Full name</label><input type="text" name="displayName" value="${esc(acc?.displayName || u.displayName || "")}" required placeholder="e.g. Juan A. Dela Cruz"></div>
      <div><label class="req">Office / Department</label>${officeSelect("office", acc?.office || "", offices, { required: true, blank: "Choose your office" })}</div>
      <div><label class="req">Position / Designation</label><input type="text" name="position" value="${esc(acc?.position || "")}" required></div>
      <div><label>Contact number</label><input type="tel" name="contact" value="${esc(acc?.contact || "")}"></div>
      <div class="spanall form-msg err" id="rmsg" role="alert"></div>
      <div class="spanall btn-row" style="justify-content:space-between"><button type="button" class="btn" id="cancel">${acc ? "Cancel" : "Sign out"}</button>
        <button class="btn primary" type="submit">${boot && !acc ? "Claim Super Administrator access" : "Submit for approval"}</button></div>
    </form></div></div>`;
  const form = $("#rf");
  form.addEventListener("input", () => { form.dataset.touched = "1"; });
  // Someone brought over from PMS: their role and office are already decided
  let invite = null;
  if (!acc && !boot) myInvite().then(inv => {
    if (!inv || inv.acceptedUid || !form.isConnected) return;
    invite = inv;
    $("#inv").innerHTML = `<div class="notice ok">Welcome — your PMS access was brought over: <b>${esc(ROLE_NAMES[inv.role] || inv.role)}</b>${inv.office ? `, <b>${esc(inv.office)}</b>` : ""}. Confirm your details and your account opens right away.</div>
      ${u.emailVerified ? "" : `<div class="notice warn">First confirm your email address with the link sent to <b>${esc(u.email)}</b>, then reload this page. <button class="link" type="button" id="iv">Send the link</button></div>`}`;
    if (!form.dataset.touched) { if (inv.displayName && !form.displayName.value) form.displayName.value = inv.displayName; if (inv.position) form.position.value = inv.position; }
    form.office.value = inv.office || ""; form.office.disabled = true; form.office.required = false;
    form.querySelector("[type=submit]").textContent = "Open my account";
    $("#iv") && ($("#iv").onclick = () => sendEmailVerification(u).then(() => toast("Verification email sent.", "ok")));
  });
  $("#cancel").onclick = () => acc ? renderAccountState(root, acc) : signOut(auth);
  form.onsubmit = ev => {
    ev.preventDefault();
    const data = Object.fromEntries(new FormData(form).entries());
    if (!data.displayName?.trim() || (!invite && !data.office?.trim()) || !data.position?.trim()) { $("#rmsg").textContent = "Fill in your name, office and position."; return; }
    busy(form.querySelector("[type=submit]"), async () => {
      try {
        if (boot && !acc) {
          if (!u.emailVerified) throw new Error("Verify your email address first, then reload this page.");
          await claimSuperadmin(data);
        } else if (invite) {
          if (!u.emailVerified) throw new Error("Confirm your email address first (check your inbox), then reload this page.");
          await acceptInvite(data, invite);
        } else await register(data);
        toast(boot && !acc ? "Super Administrator access granted." : invite ? "Welcome! Your account is ready." : "Registration submitted.", "ok");
      } catch (e) { $("#rmsg").textContent = e.message; throw e; }
    }).catch(() => {});
  };
}
