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
// The sign-in page, as in the DMS (its new landing page): a top menu (Apps of the LGU, Official Website, Social Media,
// How to use PIMS, Privacy) and a Sign in button; a big heading with Sign in / See how it works and a property-tag card;
// beside it a sample item scanned and passed on stage by stage; below, "From delivery to the registry" (four steps, one
// highlighted every 5 s or clicked, each with a small moving card); the NPC registration seal in the footer. The sign-in
// card opens as a dialog (a sheet from the bottom on phones). Sample data only, nothing read; still with reduced motion.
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

// The hero's moving card: one item, its QR tag scanned at each stage and passed on to the next (sample data).
const STAGES = [
  ["Requesting office", "Delivery Report submitted", "8:02 AM"],
  ["General Services Office", "Inspected and accepted · AIR", "9:15 AM"],
  ["Accountable officer", "Received on PAR · tag attached", "10:40 AM"],
  ["Accounting Office", "Posted to the PPE Registry", "1:05 PM"],
  ["Property register", "In use · on the register", "2:14 PM"]
];
const scanCard = at => `<div class="lp-k">Scanned item</div>
  <div class="lp-scan-top">
    <div class="lp-tagbox${at < STAGES.length ? " scanning" : ""}"><img src="assets/pims-qr.svg" alt="" width="64" height="64"><i class="lp-beam" aria-hidden="true"></i></div>
    <div class="lp-scan-item"><div class="lp-no">2026-05-02-01-0011</div><b>Desktop computer</b><small>Core i7, 16 GB · ₱58,000.00</small></div>
    <span class="lp-chip">PPE</span></div>
  <ol class="lp-steps">${STAGES.map(([name, done, time], i) => `<li class="lp-step${i < at ? " done" : i === at ? " now" : ""}"><span class="lp-dot">${TICK()}</span>
    <div><div class="lp-s-name">${esc(name)}</div><div class="lp-s-sub">${i < at ? esc(done) : i === at ? "Scanning… passed on next" : ""}</div></div><span class="lp-s-time">${i < at ? time : ""}</span></li>`).join("")}</ol>`;

// "From delivery to the registry": four steps, each with a small card.
const HOW = [
  ["Report the delivery", "The End-User encodes the Delivery Report with a photo of the delivery and its invoice, and submits it to the GSO."],
  ["Inspect and accept", "The GSO inspects it, accepts it on the AIR and classes each item: PPE, semi-expendable or supplies."],
  ["Issue it, tag it", "Issued on PAR, ICS or RIS to the accountable officer, with a property number and a QR tag anyone can scan."],
  ["Post it, keep the registers", "Accounting posts it: the item enters the registers, the ledger and property cards, and depreciation."]
];
const howCard = n => [
  () => `<div class="lp-ph"><b>Before submitting</b><span>Delivery Report</span></div><div class="lp-ck">${[["Photo of the delivery", "PHOTO"], ["Sales invoice", "INV"], ["Delivery receipt", "DR"], ["Purchase Order", "PO"]]
    .map(([name, tag], i) => `<div data-ck="${i}"><i>${TICK(3.5)}</i>${name} <span class="lp-tag">${tag}</span><em></em></div>`).join("")}</div>`,
  () => `<div class="lp-ph"><b>Inspection</b><span>Delivery Report · Requesting office</span></div>
    <div class="lp-ys"><div class="lp-ys-k">Step 2 of 4 · General Services Office</div>
      <div class="lp-ys-row"><b>Inspect &amp; accept</b><span class="lp-c no" data-later="ok">Not yet inspected</span></div>
      <div class="lp-ys-btns"><span class="lp-mini p off" data-later="on">Inspect &amp; approve</span><span class="lp-mini">Return to End-User</span></div></div>
    <div class="lp-train" aria-hidden="true"><span class="d"></span><i class="d"></i><span class="n"></span><i></i><span></span><i></i><span></span></div>
    <div class="lp-train-names"><span>End-User</span><span>GSO</span><span>Officer</span><span>Accounting</span></div>`,
  () => `<div class="lp-ph"><b>Property Acknowledgment Receipt</b><span>PAR 2026-11-0001</span></div>
    <div class="lp-pdf" aria-hidden="true"><div class="ln h"></div><div class="ln" style="width:92%"></div><div class="ln" style="width:86%"></div><div class="ln" style="width:90%"></div><div class="ln" style="width:60%"></div>
      <div class="ln" style="width:88%;margin-top:22px"></div><div class="ln" style="width:70%"></div>
      <div class="lp-ptag"><img src="assets/pims-qr.svg" alt=""><span><b>PROPERTY TAG</b>2026-05-02-01-0011<br>Desktop computer</span></div>
      <div class="lp-sig"><svg viewBox="0 0 200 34"><path d="M6 24c14-18 20-18 22-6s8 10 14-4 10-8 12 2 10 6 18-6c6-8 10 0 14 4s14-4 22-2 14 8 24 0 20-6 26-2 10 4 18 0"/></svg>Received by<br><b>Accountable officer</b> · 10:40 AM</div></div>`,
  () => `<div class="lp-ph"><b>PPE Registry</b><span>General Fund</span></div>
    <table class="lp-wc"><thead><tr><th>Property No.</th><th>Item</th><th>Status</th></tr></thead><tbody>
      <tr><td class="no">…01-0011</td><td>Desktop computer</td><td><span class="lp-c no" data-later="post">To post</span></td></tr>
      <tr><td class="no">…01-0010</td><td>Laptop computer</td><td><span class="lp-c ok">Posted</span></td></tr>
      <tr><td class="no">…05-0014</td><td>Motorcycle</td><td><span class="lp-c ok">Posted</span></td></tr>
      <tr><td class="no">…03-0007</td><td>Office table</td><td><span class="lp-c ok">Posted</span></td></tr></tbody></table>
    <div class="lp-legend"><span>Depreciation and ledger cards follow the posting.</span></div>`
][n]();

/** The two moving parts; they stop when the page is left, hold while the sign-in card is open, the tab is hidden, or paused. */
function startLanding(root) {
  const page = $(".lp", root); if (!page) return;
  const alive = () => document.body.contains(page);
  const live = () => !document.hidden && !page.classList.contains("frozen");
  const still = reduced();
  // the scanned item
  const card = $("#lp-scan", root); let at = still ? STAGES.length : 0, scanPaused = still, held = false;
  const drawScan = () => { $(".lp-scan-body", card).innerHTML = scanCard(at); card.classList.toggle("still", scanPaused || !live()); };
  const scanTick = () => {
    if (!alive()) return;
    if (!scanPaused && !held && live()) { at = at >= STAGES.length ? 0 : at + 1; drawScan(); }
    setTimeout(scanTick, at >= STAGES.length ? 4800 : 1800);
  };
  drawScan(); if (!still) setTimeout(scanTick, 1800);
  card.onmouseenter = card.onfocusin = () => { held = true; }; card.onmouseleave = card.onfocusout = () => { held = false; };
  const sp = $("#lp-scan-pause", root);
  if (sp) sp.onclick = () => { scanPaused = !scanPaused; sp.innerHTML = scanPaused ? PLAY_I : PAUSE_I; sp.setAttribute("aria-pressed", String(scanPaused)); sp.setAttribute("aria-label", `${scanPaused ? "Play" : "Pause"} the sample item`); drawScan(); };
  // From delivery to the registry
  let cur = 0, auto = !still, howHeld = false, timers = [];
  const steps = $$(".lp-tl li", root), fill = $(".lp-fill", root);
  const later = (ms, f) => timers.push(setTimeout(() => { if (alive()) f(); }, still ? 0 : ms));
  const drawHow = () => {
    timers.forEach(clearTimeout); timers = [];
    steps.forEach((li, i) => { li.className = i === cur ? "on" : i < cur ? "past" : ""; $("button", li).setAttribute("aria-pressed", String(i === cur)); const pr = $(".lp-prog", li); if (pr) pr.remove(); });
    if (auto && !howHeld) steps[cur].insertAdjacentHTML("beforeend", `<span class="lp-prog" aria-hidden="true"><i></i></span>`);
    fill.style.height = `${steps[cur].offsetTop + 10}px`;
    const fresh = document.createElement("div"); fresh.className = "lp-pv"; fresh.innerHTML = howCard(cur);
    $(".lp-panel", root).replaceChildren(fresh); $(".lp-panel", root).setAttribute("aria-label", `${HOW[cur][0]}: what it looks like in PIMS (sample data)`);
    if (cur === 0) [0, 1, 2, 3].forEach(i => later(500 + i * 650, () => { const r = $(`[data-ck="${i}"]`, root); if (r) { r.classList.add("y"); $("em", r).textContent = "attached"; } }));
    if (cur === 1) later(2000, () => { const c = $('[data-later="ok"]', root); if (c) { c.className = "lp-c ok"; c.textContent = "✓ Accepted · AIR 2026-11-0123"; } $('[data-later="on"]', root)?.classList.remove("off"); });
    if (cur === 3) later(2200, () => { const c = $('[data-later="post"]', root); if (c) { c.className = "lp-c ok"; c.textContent = "Posted"; } });
  };
  let howTimer = 0;
  const schedule = () => { clearTimeout(howTimer); if (auto && !howHeld) howTimer = setTimeout(() => { if (!alive()) return; if (live()) cur = (cur + 1) % HOW.length; drawHow(); schedule(); }, 5000); };
  steps.forEach((li, i) => { $("button", li).onclick = () => { cur = i; auto = false; syncPause(); drawHow(); schedule(); }; });
  const grid = $(".lp-how-grid", root);
  grid.onmouseenter = grid.onfocusin = () => { howHeld = true; clearTimeout(howTimer); drawHow(); };
  grid.onmouseleave = grid.onfocusout = () => { howHeld = false; drawHow(); schedule(); };
  const hp = $("#lp-how-pause", root);
  const syncPause = () => { if (hp) { hp.firstChild.textContent = auto ? "Pause" : "Play"; hp.setAttribute("aria-pressed", String(!auto)); } };
  if (hp) hp.onclick = () => { auto = !auto; syncPause(); drawHow(); schedule(); };
  drawHow(); schedule();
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
            <div class="lp-cta"><button type="button" class="lp-btn primary lg" data-signin>Sign in</button><button type="button" class="lp-btn ghost lg" id="lp-how-go">See how it works</button></div>
            <div class="lp-verify"><img class="lp-qr" src="assets/pims-qr.svg" alt="" width="44" height="44" aria-hidden="true">
              <span class="lp-verify-txt"><b>Found a PIMS property tag?</b><small>Scan its QR code with your phone's camera: it shows the item and who is accountable for it.</small></span></div>
          </div>
          <div class="lp-route lp-scan" id="lp-scan" role="figure" aria-label="A sample item scanned and passed on, stage by stage (sample data)">
            <div class="lp-scan-body"></div>
            <div class="lp-route-foot"><span class="lp-grow">History: every scan and hand-over on record</span>${reduced() ? "" : `<button type="button" class="lp-pause" id="lp-scan-pause" aria-pressed="false" aria-label="Pause the sample item">${PAUSE_I}</button>`}</div>
          </div>
        </div></section>
        <section class="lp-how" id="lp-how"><div class="lp-wrap">
          <div class="lp-how-head"><h2 class="lp-h2">From delivery<br>to the registry.</h2>${reduced() ? "" : `<button type="button" class="lp-pause wide" id="lp-how-pause" aria-pressed="false">Pause<span class="sr-only"> the steps</span></button>`}</div>
          <div class="lp-how-grid">
            <div class="lp-tl-wrap"><span class="lp-fill" aria-hidden="true"></span><ol class="lp-tl">${HOW.map(([t, d]) => `<li><button type="button" aria-pressed="false"><b>${t}</b><span>${d}</span></button></li>`).join("")}</ol></div>
            <div class="lp-panel" role="figure"></div>
          </div></div></section>
      </main>
      <footer class="lp-foot">
        <a class="lp-npc" href="assets/npc-registered-full.webp" target="_blank" rel="noopener noreferrer"><img src="assets/npc-registered.webp" alt="National Privacy Commission: DPO/DPS registered, valid until 26 March 2027" width="65" height="120" loading="lazy"><span>Registered with the National Privacy Commission (DPO/DPS)</span></a>
        <div>Property and Inventory Management System · Municipal Government of Candoni · <a href="#/privacy">Privacy</a> · <a href="#/guide">How to use PIMS</a></div>
      </footer></div>
      <div class="lp-scrim" aria-hidden="true"></div>
      <div class="lp-dialog" role="dialog" aria-modal="true" aria-labelledby="auth-h" aria-hidden="true"><button type="button" class="lp-x" aria-label="Close">×</button><div class="auth-box" id="lp-card"></div></div>
    </div>`;
    $("#lp-skip", root).onclick = e => { e.preventDefault(); $("#lp-main", root).focus(); };
    $("#lp-how-go", root).onclick = () => $("#lp-how", root).scrollIntoView({ behavior: reduced() ? "auto" : "smooth" });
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
