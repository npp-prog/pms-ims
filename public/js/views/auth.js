// Sign-in (Google or email/password), registration and account-state screens.
import {
  auth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, signInWithEmailAndPassword, createUserWithEmailAndPassword,
  sendPasswordResetEmail, sendEmailVerification, signOut, authError, db, doc, getDoc
} from "../fb.js";
import { $, $$, esc, toast, busy, fmtDate, officeSelect, lineSkeleton } from "../ui.js";
import { register, claimSuperadmin, isBootstrapEmail, myInvite, acceptInvite } from "../data.js";
import { ROLE_NAMES, accountName, fundName } from "../core/catalog.js";
import { settings } from "../state.js";

const G = `<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;

const CHK = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>`;
// The sign-in page, as in the DMS (its new landing page), on one page: a top menu (Apps of the LGU, Official Website,
// Social Media, How to use PIMS, Privacy) and a Sign in button; a big heading with Sign in and a property-tag card; beside it
// a sample item's QR tag being scanned, then a check in a circle (the user's decision: no route, no steps, no second
// section); the NPC registration seal in the footer. The sign-in card opens as a dialog (a sheet from the bottom on phones).
// Sample data only, nothing read; still with reduced motion.
const reduced = () => matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const TICK = (w = 3) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`;
const CHEV = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>`;
const PAUSE_I = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1"/><rect x="13.5" y="5" width="4" height="14" rx="1"/></svg>`;
const PLAY_I = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5.5v13l11-6.5z"/></svg>`;

// The LGU's systems, as on the MGO Portal (the same list as the DMS's top menu), PIMS marked "You are here".
const MGO_APPS = [
  ["Finance", "Candoni Books Online", "Budget, accounting and treasury, connected in one system.", "https://cbo.mgocandoni.com/"],
  ["Finance", "Online collections", "Online payments through GCash and LinkBiz.", "https://online.mgocandoni.com/"],
  ["HR", "Payroll", "", "https://payroll.mgocandoni.com/"],
  ["HR", "ClockUp", "", "https://clockup.mgocandoni.com/"],
  ["Assets", "Property and Inventory Management", "Property records and asset accountability.", "https://pms.mgocandoni.com/", true],
  ["Records", "Document Management", "Document routing and records management.", "https://dms.mgocandoni.com/"],
  ["Records", "Archives", "", "https://archives.mgocandoni.com/"],
  ["Programs", "Ten Outstanding Students of Candoni", "Portal for TOSCAN scholars.", "https://toscan.mgocandoni.com/"]
];
const OFFICIAL_WEBSITE = "https://candoni.gov.ph/", SOCIAL_MEDIA = "https://www.facebook.com/profile.php?id=100086441111023";
const appsHtml = () => [...new Set(MGO_APPS.map(a => a[0]))].map(g => `<section><h4>${g}</h4>${MGO_APPS.filter(a => a[0] === g).map(([, name, about, url, here]) => {
  const inner = `<span class="lm-txt"><b>${esc(name)}</b>${about ? `<small>${esc(about)}</small>` : ""}</span>${here ? `<span class="lm-here">You are here</span>` : ""}`;
  return here ? `<span class="lm-item here">${inner}</span>` : `<a class="lm-item" href="${url}" target="_blank" rel="noopener noreferrer">${inner}</a>`;
}).join("")}</section>`).join("");
const ext = (href, label, cls = "lm-top") => `<a class="${cls}" href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>`;
const topMenu = () => `<nav class="lm" aria-label="LGU systems and pages">
    <div class="lm-wide"><div class="lm-drop"><button type="button" class="lm-top" id="lm-apps-b" aria-expanded="false" aria-controls="lm-apps">Apps ${CHEV}</button>
      <div class="lm-panel lm-apps" id="lm-apps" hidden>${appsHtml()}</div></div>
      ${ext(OFFICIAL_WEBSITE, "Official Website")}${ext(SOCIAL_MEDIA, "Social Media")}<a class="lm-top" href="#/guide">How to use PIMS</a><a class="lm-top" href="#/privacy">Privacy</a></div>
    <button type="button" class="lp-btn primary lm-signin" data-signin>Sign in</button>
    <div class="lm-narrow"><button type="button" class="landing-link" id="lm-phone-b" aria-expanded="false" aria-controls="lm-phone">Menu ${CHEV}</button>
      <div class="lm-panel lm-phone" id="lm-phone" hidden>${appsHtml()}<section class="lm-phone-end">${ext(OFFICIAL_WEBSITE, "Official Website", "")}${ext(SOCIAL_MEDIA, "Social Media", "")}<a href="#/guide">How to use PIMS</a><a href="#/privacy">Privacy</a></section></div></div>
  </nav>`;

// The hero's moving card: a sample item (a laptop, a desktop computer, a printer) turning slowly, with its QR property tag;
// the tag is scanned, the item stops facing front and a check in a circle appears; then the next item (sample data).
const TAG = (x, y, w) => `<g transform="translate(${x} ${y})"><rect width="${w}" height="${w + 9}" rx="3" fill="#fff" stroke="#b9dbdb"/><image href="assets/pims-qr.svg" x="3" y="3" width="${w - 6}" height="${w - 6}"/><rect x="3" y="${w - 1}" width="${w - 6}" height="5" rx="1" fill="#558b8c"/></g>`;
const ITEM_SVG = {
  laptop: `<svg viewBox="0 0 240 170" aria-hidden="true"><defs><linearGradient id="lpScr" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e4eef1"/><stop offset="1" stop-color="#b8cdd6"/></linearGradient><linearGradient id="lpBase" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#d9e0e6"/><stop offset="1" stop-color="#a9b5bf"/></linearGradient></defs>
    <rect x="32" y="8" width="176" height="118" rx="9" fill="#24394d"/><rect x="41" y="17" width="158" height="99" rx="3" fill="url(#lpScr)"/>
    <path d="M52 28h70M52 38h96M52 48h58" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".7"/>
    <path d="M8 130h224l-12 18a8 8 0 0 1-7 4H27a8 8 0 0 1-7-4z" fill="url(#lpBase)"/><rect x="98" y="131" width="44" height="5" rx="2.5" fill="#8f9ca7"/>
    ${TAG(150, 58, 42)}</svg>`,
  desktop: `<svg viewBox="0 0 240 170" aria-hidden="true"><defs><linearGradient id="dkScr" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#e4eef1"/><stop offset="1" stop-color="#b8cdd6"/></linearGradient></defs>
    <rect x="28" y="6" width="184" height="116" rx="8" fill="#24394d"/><rect x="36" y="14" width="168" height="94" rx="3" fill="url(#dkScr)"/>
    <path d="M48 26h80M48 36h104M48 46h64" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity=".7"/>
    <path d="M106 122h28l6 26h-40z" fill="#8f9ca7"/><rect x="74" y="146" width="92" height="9" rx="4.5" fill="#a9b5bf"/>
    ${TAG(158, 56, 40)}</svg>`,
  printer: `<svg viewBox="0 0 240 170" aria-hidden="true"><defs><linearGradient id="prBody" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e3e9ee"/><stop offset="1" stop-color="#b3c0ca"/></linearGradient></defs>
    <rect x="62" y="10" width="116" height="34" rx="4" fill="#fff" stroke="#c5d0d8"/><path d="M76 22h70M76 31h52" stroke="#c5d0d8" stroke-width="4" stroke-linecap="round"/>
    <rect x="24" y="40" width="192" height="92" rx="14" fill="url(#prBody)"/><rect x="24" y="40" width="192" height="16" rx="8" fill="#24394d" opacity=".85"/>
    <rect x="52" y="104" width="118" height="12" rx="3" fill="#7d8a95"/><rect x="60" y="116" width="102" height="28" rx="2" fill="#fff" stroke="#c5d0d8"/>
    <circle cx="190" cy="70" r="5" fill="#2f8f7f"/>${TAG(176, 82, 32)}</svg>`
};
const SCAN_ITEMS = [
  ["laptop", "2026-05-02-01-0012", "Laptop computer", "Core i7, 16 GB · ₱65,000.00", "PPE"],
  ["desktop", "2026-05-02-01-0011", "Desktop computer", "Core i7, 16 GB · ₱58,000.00", "PPE"],
  ["printer", "SPHV-2026-05-0003", "Printer, laser", "Duplex, network · ₱38,000.00", "Semi-expendable"]
];
const OK_I = `<svg viewBox="0 0 52 52" aria-hidden="true"><circle class="c" cx="26" cy="26" r="23"/><path class="k" d="M15 27l7.5 7.5L37.5 19"/></svg>`;
const scanCard = n => { const [kind, no, desc, more, type] = SCAN_ITEMS[n]; return `
  <div class="lp-scan-stage">
    <div class="lp-turn-wrap"><div class="lp-turn">${ITEM_SVG[kind]}</div><div class="lp-floor" aria-hidden="true"></div></div>
    <div class="lp-frame" aria-hidden="true"><i class="lp-beam"></i><span class="lp-corner a"></span><span class="lp-corner b"></span><span class="lp-corner c"></span><span class="lp-corner d"></span></div>
    <div class="lp-ok">${OK_I}</div>
  </div>
  <div class="lp-scan-k">Scanning the tag…</div>
  <div class="lp-scan-item"><div class="lp-no">${esc(no)}</div><b>${esc(desc)}</b><small>${esc(more)}</small><span class="lp-chip">${esc(type)}</span></div>`; };

/** The scanned item: it stops when the page is left, and holds while the sign-in card is open, the tab is hidden, or paused. */
function startLanding(root) {
  const page = $(".lp", root); if (!page) return;
  const alive = () => document.body.contains(page);
  const live = () => !document.hidden && !page.classList.contains("frozen");
  const still = reduced();
  const card = $("#lp-scan", root), body = $(".lp-scan-body", card);
  let n = 0, done = false, paused = still, held = false;
  const show = () => { // a new item: turning, being scanned
    body.innerHTML = scanCard(n); done = false;
    card.classList.toggle("still", paused || !live());
    if (still) check();
  };
  const check = () => { // scanned: the item turns back to face the front, then the check
    done = true;
    const turn = $(".lp-turn", body), now = getComputedStyle(turn).transform;
    turn.style.animation = "none"; turn.style.transform = now === "none" ? "" : now;
    void turn.offsetWidth; turn.style.transition = "transform .5s ease"; turn.style.transform = "rotateY(0deg)";
    $(".lp-scan-stage", body).classList.add("done"); $(".lp-scan-item", body).classList.add("in");
    $(".lp-scan-k", body).textContent = "Scanned";
  };
  const tick = () => {
    if (!alive()) return;
    if (!paused && !held && live()) { if (done) { n = (n + 1) % SCAN_ITEMS.length; show(); } else check(); }
    setTimeout(tick, done ? 3200 : 2600);
  };
  show(); if (!still) setTimeout(tick, 2600);
  card.onmouseenter = card.onfocusin = () => { held = true; }; card.onmouseleave = card.onfocusout = () => { held = false; };
  const sp = $("#lp-scan-pause", root);
  if (sp) sp.onclick = () => { paused = !paused; sp.innerHTML = paused ? PLAY_I : PAUSE_I; sp.setAttribute("aria-pressed", String(paused)); sp.setAttribute("aria-label", `${paused ? "Play" : "Pause"} the sample scan`); card.classList.toggle("still", paused); };
}

/** The sign-in card as a dialog: focus kept inside, Esc / × / a click outside closes it, the focus goes back. */
function setupDialog(root) {
  const dlg = $(".lp-dialog", root), scrim = $(".lp-scrim", root), page = $(".lp-page", root), lp = $(".lp", root);
  let back = null;
  const key = e => {
    if (e.key === "Escape") return close();
    if (e.key !== "Tab") return;
    const f = [...dlg.querySelectorAll("button, a[href], input, select, textarea")].filter(x => !x.disabled && x.offsetParent);
    if (!f.length) return;
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
    else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
  };
  const open = () => {
    back = document.activeElement; dlg.classList.add("open"); scrim.classList.add("open"); dlg.setAttribute("aria-hidden", "false");
    page.inert = true; lp.classList.add("frozen"); document.body.style.overflow = "hidden"; document.addEventListener("keydown", key);
    setTimeout(() => dlg.querySelector("input, button:not(.lp-x)")?.focus(), 60);
  };
  const close = () => {
    dlg.classList.remove("open"); scrim.classList.remove("open"); dlg.setAttribute("aria-hidden", "true");
    page.inert = false; lp.classList.remove("frozen"); document.body.style.overflow = ""; document.removeEventListener("keydown", key);
    setTimeout(() => back?.focus?.(), 0);
  };
  $$("[data-signin]", root).forEach(b => b.onclick = open);
  scrim.onclick = close; $(".lp-x", root).onclick = close;
  return open;
}

/** The top menu: Apps opens its panel (on click, and on hover with a mouse); Menu on phones; a click outside or Esc closes. */
function setupMenu(root) {
  const pairs = [["#lm-apps-b", "#lm-apps"], ["#lm-phone-b", "#lm-phone"]].map(([b, p]) => [$(b, root), $(p, root)]);
  const shut = () => pairs.forEach(([b, p]) => { p.hidden = true; b.setAttribute("aria-expanded", "false"); b.classList.remove("on"); });
  let hoverAt = 0; // (opened by the mouse a moment ago: the click that follows keeps it open)
  pairs.forEach(([b, p]) => { b.onclick = e => { e.stopPropagation(); const was = !p.hidden && Date.now() - hoverAt > 400; shut(); if (!was) { p.hidden = false; b.setAttribute("aria-expanded", "true"); b.classList.add("on"); } }; });
  const [ab, ap] = pairs[0];
  ab.onmouseenter = () => { if (matchMedia("(hover: hover)").matches && ap.hidden) { shut(); hoverAt = Date.now(); ap.hidden = false; ab.setAttribute("aria-expanded", "true"); ab.classList.add("on"); } };
  $(".lm-drop", root).onmouseleave = () => { if (!ap.hidden) shut(); };
  document.addEventListener("mousedown", e => { if (!e.target.closest?.(".lm")) shut(); });
  document.addEventListener("keydown", e => { if (e.key === "Escape") { const open = pairs.find(([, p]) => !p.hidden); if (open) { shut(); open[0].focus(); } } });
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
  // the page itself is drawn once; switching between Sign in and Create an account changes only the card
  if (!$(".lp", root)) {
    root.innerHTML = `<div class="lp"><div class="lp-page">
      <a class="skip-link" href="#lp-main" id="lp-skip">Skip to content</a>
      <header class="lp-head"><div class="lp-wrap lp-bar"><a class="lp-mark" href="#/" title="PIMS home"><img src="assets/apple-touch-icon.png" alt="PIMS home" width="30" height="30"></a>${topMenu()}</div></header>
      <main id="lp-main" tabindex="-1">
        <section class="lp-hero"><div class="lp-wrap lp-hero-grid">
          <div>
            <h1 class="lp-h1"><span>Property,</span> <span class="t">received and accounted for.</span></h1>
            <div class="lp-cta"><button type="button" class="lp-btn primary lg" data-signin>Sign in</button></div>
            <div class="lp-verify"><img class="lp-qr" src="assets/pims-qr.svg" alt="" width="44" height="44" aria-hidden="true">
              <span class="lp-verify-txt"><b>Found a PIMS property tag?</b><small>Scan its QR code with your phone's camera: it shows the item and who is accountable for it.</small></span></div>
          </div>
          <div class="lp-route lp-scan" id="lp-scan" role="figure" aria-label="A sample property tag being scanned (sample data)">
            <div class="lp-scan-body"></div>
            <div class="lp-route-foot"><span class="lp-grow">Scan any PIMS tag to see the item and who is accountable for it</span>${reduced() ? "" : `<button type="button" class="lp-pause" id="lp-scan-pause" aria-pressed="false" aria-label="Pause the sample scan">${PAUSE_I}</button>`}</div>
          </div>
        </div></section>
      </main>
      <footer class="lp-foot">
        <a class="lp-npc" href="assets/npc-registered-full.webp" target="_blank" rel="noopener noreferrer"><img src="assets/npc-registered.webp" alt="National Privacy Commission: DPO/DPS registered, valid until 26 March 2027" width="65" height="120" loading="lazy"><span>Registered with the National Privacy Commission (DPO/DPS)</span></a>
        <div>Property and Inventory Management System · Municipal Government of Candoni · <a href="#/privacy">Privacy</a> · <a href="#/guide">How to use PIMS</a></div>
      </footer></div>
      <div class="lp-scrim" aria-hidden="true"></div>
      <div class="lp-dialog" role="dialog" aria-modal="true" aria-labelledby="auth-h" aria-hidden="true"><button type="button" class="lp-x" aria-label="Close">×</button><div class="auth-box" id="lp-card"></div></div>
    </div>`;
    $("#lp-skip", root).onclick = e => { e.preventDefault(); $("#lp-main", root).focus(); };
    root._lpOpen = setupDialog(root); setupMenu(root); startLanding(root);
    document.title = "PIMS · Property & Inventory Management System";
  }
  const create = mode === "create";
  $("#lp-card", root).innerHTML = `
      <h2 id="auth-h" tabindex="-1">${create ? "Create your account" : "Sign in"}</h2>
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
      <p class="xs muted" style="margin-top:1.4rem">For official use of the Municipal Government of Candoni. Personal information is processed under the Data Privacy Act of 2012 (RA 10173): see the <a href="#/privacy">privacy notice</a>. New to PIMS? Read <a href="#/guide">how to use PIMS</a>.</p>`;
  const switchTo = m => { renderLogin(root, m); setTimeout(() => $("#auth-h", root)?.focus(), 0); };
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
  if (create) $("#to-in").onclick = () => switchTo("signin");
  else {
    $("#to-create").onclick = () => switchTo("create");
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
