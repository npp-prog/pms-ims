// App entry: sign-in lifecycle, account/role, shell (collapsible sidebar + header), navigation and routing.
import { auth, onAuthStateChanged, signOut, getRedirectResult, authError, CONFIGURED } from "./fb.js";
import { S, startAccount, startRole, stop, onChange, can, isAdmin, role, setFund, emptyData, waitingFor } from "./state.js";
import { $, esc, toast, avatar, closeModals, opts, shellSkeleton, pageSkeleton } from "./ui.js";
import { FUNDS, ROLE_NAMES } from "./core/catalog.js";
import * as Auth from "./views/auth.js";
import * as Home from "./views/home.js";
import * as Air from "./views/air.js";
import * as Issue from "./views/issuance.js";
import * as Posting from "./views/posting.js";
import * as Registry from "./views/registry.js";
import * as Reports from "./views/reports.js";
import * as Admin from "./views/admin.js";
import * as Property from "./views/property.js";
import * as Accounting from "./views/accounting.js";
import * as Import from "./views/import.js";
import * as Cip from "./views/cip.js";
import * as Repairs from "./views/repairs.js";
import * as Ccar from "./views/ccar.js";
import * as Guide from "./views/guide.js";
import * as Privacy from "./views/privacy.js";
import { counts } from "./views/common.js";
import "./a11y.js";

const ICON = { menu: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>`,
  back: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>`,
  side: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9 4v16"/></svg>`,
  user: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="10" cy="7" r="4"/><path d="M19 8v6M22 11h-6"/></svg>`,
  guide: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M8 7h8M8 11h6"/></svg>`,
  logout: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5M21 12H9"/></svg>` };
// One line icon per menu entry (24px grid, 1.8 stroke), shown before the label.
const P = {
  home: '<path d="M3 10.5L12 3l9 7.5"/><path d="M5 9.5V20h5v-6h4v6h5V9.5"/>',
  "airs/new": '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M12 12v6M9 15h6"/>',
  airs: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  car: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8.5 14.5l2.2 2.2 4.8-4.9"/>',
  inspect: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2M8.5 11l1.8 1.8 3.2-3.3"/>',
  issue: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8M12 13v8"/>',
  issuances: '<path d="M7 3h10a2 2 0 0 1 2 2v16l-3-2-2 2-2-2-2 2-2-2-3 2V5a2 2 0 0 1 2-2z"/><path d="M9 8h6M9 12h6"/>',
  myproperty: '<path d="M3 21h18M5 21V8l7-5 7 5v13"/><path d="M9 21v-5h6v5M9 11h.01M15 11h.01"/>',
  repairs: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>',
  "registry/ppe": '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  "registry/sx": '<path d="M4 7h16v13H4zM9 7V4h6v3"/><path d="M4 12h16"/>',
  movements: '<path d="M7 7h13l-3-3M17 17H4l3 3"/>',
  "registry/stock": '<path d="M4 4h16v4H4zM5 8v12h14V8"/><path d="M10 12h4"/>',
  cip: '<path d="M2 20h20M4 20V10l8-6 8 6v10"/><path d="M9 20v-6h6v6"/><path d="M12 4V2"/>',
  swa: '<path d="M9 11l3 3 8-8"/><path d="M20 12v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h9"/>',
  posting: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M9 9l2 2 4-4"/>',
  posted: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M8 7h8M8 11h6"/>',
  depreciation: '<path d="M3 3v18h18"/><path d="M7 8l4 4 3-3 6 6"/>',
  reconciliation: '<path d="M12 3v18M5 7h14M3 14l2-7 2 7a2 2 0 0 1-4 0zM17 14l2-7 2 7a2 2 0 0 1-4 0z"/>',
  reports: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a5.5 5.5 0 0 1 3.5 6"/>',
  import: '<path d="M12 3v12M7 10l5 5 5-5"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  audit: '<path d="M12 8v4l3 2"/><circle cx="12" cy="12" r="9"/>',
  profile: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>'
};
const navLink = (href, icon, label, count, on) => `<a href="${href}" title="${esc(label)}" class="${on ? "active" : ""}"${on ? ` aria-current="page"` : ""}>${navIcon(icon)}<span class="lbl">${esc(label)}</span>${count ? `<span class="count" aria-hidden="true">${count}</span><span class="sr-only"> (${count} waiting)</span>` : ""}</a>`;
const lastPage = label => { try { return localStorage.getItem(`pim.sec.${label}`) || ""; } catch { return ""; } };
const rememberPage = (label, k) => { try { localStorage.setItem(`pim.sec.${label}`, k); } catch { /* private window: not remembered */ } };
const navIcon = k => `<svg class="nav-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[k] || P.home}</svg>`;
let routedOnce = false;
let screen = "", current = null, dirty = false, renderTimer = null, activeRole = null, wantLogin = false;
/** A scanned QR tag (#/assets/<id>) opens a public view of the item for someone not signed in. */
const publicTagId = () => (location.hash.match(/^#\/assets\/([A-Za-z0-9]+)$/) || [])[1] || "";
function signedOut() {
  const id = publicTagId();
  if (location.hash === "#/guide") { screen = "public"; Guide.renderPublicGuide($("#app"), () => { history.replaceState(null, "", location.pathname + location.search); screen = "login"; Auth.renderLogin($("#app")); }); return; }
  if (location.hash === "#/privacy") { screen = "public"; Privacy.renderPublicPrivacy($("#app"), () => { history.replaceState(null, "", location.pathname + location.search); screen = "login"; Auth.renderLogin($("#app")); }); return; }
  if (id && !wantLogin) { screen = "public"; Auth.renderPublicTag($("#app"), id, () => { wantLogin = true; screen = "login"; Auth.renderLogin($("#app")); }); return; }
  screen = "login"; Auth.renderLogin($("#app"));
}

if (!CONFIGURED) Auth.renderSetupNeeded($("#app"));
else {
  getRedirectResult(auth).catch(e => setTimeout(() => toast(authError(e), "err"), 400));
  onAuthStateChanged(auth, user => {
    stop(); closeModals();
    Object.assign(S, { user, account: undefined, settings: null, d: emptyData() });
    S.ready.clear(); screen = ""; activeRole = null;
    if (!user) { wantLogin = false; signedOut(); return; }
    $("#app").innerHTML = shellSkeleton("Loading your account…");
    startAccount(user.uid);
  });
}

onChange(key => {
  if (key === "account") return onAccount();
  // Offices arrive with the settings: refresh the registration form unless someone is already typing in it.
  if (key === "settings" && screen === "auth") { if (!$("#rf")?.dataset.touched) onAccount(); return; }
  if (screen !== "shell") return;
  updateChrome();
  if (key === "fund" || (current?.deps && (current.deps.includes(key) || current.deps.includes("*")))) scheduleRender();
});

function onAccount() {
  const acc = S.account;
  if (!acc || acc.status !== "active") {
    stop("r:"); activeRole = null;
    screen = "auth"; Auth.renderAccountState($("#app"), acc);
    return;
  }
  // restart the listeners when the role or the office changes (End-Users see their office's property)
  const key = `${acc.role}|${acc.office || ""}`;
  if (activeRole !== key) { activeRole = key; startRole(); screen = ""; }
  if (screen !== "shell") renderShell(); else updateChrome();
}

/* ---------------- navigation ---------------- */
function navGroups() {
  const c = counts(), r = role();
  const g = [{ items: [["home", "Dashboard"]] }];
  if (r === "enduser") {
    g.push({ label: "Delivery Reports", icon: "airs", items: [["airs", "Office Delivery Reports", c.returned], ["airs/new", "New Delivery Report"]] });
    g.push({ label: "My Office", icon: "myproperty", items: [["issuances", "PAR / ICS / RIS"], ["car", "CAR"], ["myproperty", "Office Property"], ["repairs", "History of Repair", c.repairsReturned]] });
  } else {
    g.push({ label: "Acceptance & Inspection", icon: "inspect", items: [can("encodeAir") && ["airs/new", "New Delivery Report"], can("inspectAir") && ["inspect", "For Inspection", c.inspect], ["airs", "AIR"], ["car", "CAR"]] });
    g.push({ label: "Issuance", icon: "issue", items: [can("issue") && ["issue", "For Issuance", c.issue], ["issuances", "PAR / ICS / RIS"]] });
    g.push({ label: "Property", icon: "myproperty", items: [["registry/ppe", "PPE Registry"], ["registry/sx", "Semi-Expendable Registry"], ["registry/stock", "Inventory Registry"], ["movements", "Transfers, Returns & Disposals"], ["repairs", "History of Repair", c.repairs]] });
    g.push({ label: "Construction in Progress", icon: "cip", items: [["cip", "CIP Projects"], ["swa", "SWA"]] });
    g.push({ label: r === "gso" ? "Accounting & Reports" : "Accounting", icon: "posted", items: [(can("post") || can("issue")) && ["posting", "For Posting", can("post") ? c.post : 0], ["posted", "Posting Status"], ["depreciation", "Depreciation"], ["reconciliation", "TB Reconciliation"], ["reports", "Reports"]] });
  }
  if (isAdmin()) g.push({ label: "Administration", icon: "settings", items: [["users", "Users & Roles", c.pending], ["import", "Data Import"], ["settings", "Settings"], ["audit", "Audit Trail"]] });
  g.push({ items: [["profile", "My Profile"]] });
  return g.map(x => ({ ...x, items: x.items.filter(Boolean) })).filter(x => x.items.length);
}

const ROUTES = {
  home: () => Home.dashboard,
  airs: () => Air.list, airNew: () => can("encodeAir") && Air.form, air: () => Air.detail, airEdit: () => Air.form,
  inspect: () => can("inspectAir") && Air.inspectQueue,
  issue: () => can("issue") && Issue.queue, issuances: () => Issue.list, issuance: () => Issue.detail,
  posting: () => (can("post") || can("issue")) && Posting.queue, posted: () => can("viewAll") && Posting.status,
  "registry/ppe": () => can("viewAll") && Property.ppe, "registry/sx": () => can("viewAll") && Property.sx, "registry/stock": () => can("viewAll") && Registry.stock,
  asset: () => can("viewAll") && Property.detail, movements: () => can("viewAll") && Property.movements, movement: () => can("viewAll") && Property.movement,
  myproperty: () => Property.mine,
  depreciation: () => can("viewAll") && Accounting.depreciation, reconciliation: () => can("viewAll") && Accounting.reconciliation,
  import: () => isAdmin() && Import.importPage,
  cip: () => can("viewAll") && Cip.list, cipProject: () => can("viewAll") && Cip.detail, swa: () => can("viewAll") && Cip.swaList,
  car: () => Ccar.list, ccarDoc: () => Ccar.detail, ccarEdit: () => can("issue") && Ccar.form,
  repairs: () => Repairs.list, repairNew: () => Repairs.form, repair: () => Repairs.detail, repairEdit: () => Repairs.form,
  reports: () => can("viewAll") && Reports.reports,
  users: () => isAdmin() && Admin.users, settings: () => isAdmin() && Admin.settingsPage, audit: () => isAdmin() && Admin.audit,
  profile: () => Admin.profile, guide: () => Guide.guide, privacy: () => Privacy.privacy
};

function parseHash() {
  const parts = (location.hash.replace(/^#\/?/, "") || "home").split("/").map(decodeURIComponent);
  let name = parts[0], params = parts.slice(1);
  if (name === "ccar") name = "car"; // links saved before the CCAR was renamed CAR
  if (name === "airs" && parts[1] === "new") { name = "airNew"; params = []; }
  else if (name === "airs" && parts[1] && parts[2] === "edit") { name = "airEdit"; params = [parts[1]]; }
  else if (name === "airs" && parts[1]) name = "air";
  else if (name === "issuances" && parts[1]) name = "issuance";
  else if (name === "assets" && parts[1]) name = "asset";
  else if (name === "movements" && parts[1]) name = "movement";
  else if (name === "cip" && parts[1]) name = "cipProject";
  else if (name === "repairs" && parts[1] === "new") { name = "repairNew"; params = [null, parts[2]]; }
  else if (name === "repairs" && parts[1] && parts[2] === "edit") { name = "repairEdit"; params = [parts[1]]; }
  else if (name === "repairs" && parts[1]) name = "repair";
  else if (name === "car" && parts[1] && parts[2] === "edit") { name = "ccarEdit"; params = [parts[1]]; }
  else if (name === "car" && parts[1]) name = "ccarDoc";
  else if (name === "registry") { name = `registry/${parts[1] || "ppe"}`; params = parts.slice(2); }
  return { name, params };
}
const NAV_OF = { airNew: "airs/new", air: "airs", airEdit: "airs", issuance: "issuances", movement: "movements", asset: "registry/ppe", cipProject: "cip", repairNew: "repairs", repair: "repairs", repairEdit: "repairs", ccarDoc: "car", ccarEdit: "car" };

// The sidebar can shrink to an icon rail (wide screens); the choice is remembered on this browser.
const SIDE_KEY = "pmsims.sideCollapsed";
const sideCollapsed = () => { try { return localStorage.getItem(SIDE_KEY) === "1"; } catch { return false; } };
function setSideCollapsed(on) {
  document.body.classList.toggle("side-collapsed", on);
  $("#collapse")?.setAttribute("aria-expanded", String(!on));
  try { localStorage.setItem(SIDE_KEY, on ? "1" : "0"); } catch { /* private window: not remembered */ }
}

/** The menu drawer on a phone / narrow window: when closed it is out of the keyboard's way (inert); Escape closes it. */
const narrow = () => matchMedia("(max-width: 900px)").matches;
function setNav(open) {
  document.body.classList.toggle("nav-open", open);
  const side = $("#side"), btn = $("#menu-btn");
  if (side) side.inert = narrow() && !open;
  if (btn) btn.setAttribute("aria-expanded", String(open));
  if (open) setTimeout(() => $("#nav a.active, #nav a")?.focus(), 50);
}
document.addEventListener("keydown", e => { if (e.key === "Escape" && document.body.classList.contains("nav-open")) { setNav(false); $("#menu-btn")?.focus(); } });
matchMedia("(max-width: 900px)").addEventListener?.("change", () => setNav(false));
/** The open tab (section tabs and tabs inside a page) is scrolled into view in its strip. */
function showActiveTabs() {
  document.querySelectorAll(".tab-bar, .tabs").forEach(strip => {
    const on = strip.querySelector(".tab.on, button.active"); if (!on || strip.scrollWidth <= strip.clientWidth) return;
    const l = on.offsetLeft - strip.offsetLeft, r = l + on.offsetWidth;
    if (l < strip.scrollLeft || r > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = Math.max(0, l - 24);
  });
}
new MutationObserver(() => requestAnimationFrame(showActiveTabs)).observe(document.documentElement, { childList: true, subtree: true });

function renderShell() {
  screen = "shell";
  $("#app").innerHTML = `
    <button class="skip" id="skip">Skip to main content</button>
    <div class="shell">
      <aside class="side" id="side" aria-label="Main">
        <a class="side-brand" href="#/home"><img class="seal" src="assets/municipal-seal.png" alt=""><span class="brand"><b>Property &amp; Inventory Management System</b><span>Municipal Government of Candoni</span></span></a>
        <div class="fund"><label for="fund-sel">Fund</label><select id="fund-sel" class="fund-select" data-nodirty>${opts(FUNDS.map(f => [f.code, f.name]), S.fund)}</select></div>
        <nav id="nav" class="side-nav"></nav>
        <div class="side-foot">Property and Inventory Management System · <a href="#/privacy">Privacy</a> · <a href="#/guide">How to use PIMS</a></div>
      </aside>
      <div class="scrim" id="scrim"></div>
      <div class="inset">
        <header class="topbar">
          <button class="icon-btn menu-btn" id="menu-btn" aria-label="Menu">${ICON.menu}</button>
          <button class="icon-btn collapse-btn" id="collapse" aria-label="Collapse or expand the menu" title="Collapse / expand the menu">${ICON.side}</button>
          <button class="icon-btn back-btn" id="back" hidden title="Back to where you were">${ICON.back}<span>Back</span></button>
          <div class="crumbs" id="crumbs"></div>
          <div class="spacer"></div>
          <span class="fund-chip" id="fund-chip"></span>
          <div class="me-wrap" id="me-wrap">
            <button type="button" class="me" id="me" aria-haspopup="menu" aria-expanded="false" aria-controls="me-menu"></button>
            <div class="me-menu" id="me-menu" role="menu" hidden>
              <div class="me-menu-head" id="me-head"></div>
              <a role="menuitem" href="#/profile">${ICON.user}My Profile</a>
              <a role="menuitem" href="#/guide">${ICON.guide}How to use PIMS</a>
              <button type="button" role="menuitem" class="me-logout" id="logout">${ICON.logout}Log out</button>
            </div>
          </div>
        </header>
        <nav class="tab-bar no-print" id="tabbar" hidden></nav>
        <main class="main" id="main" tabindex="-1"></main>
      </div>
    </div>`;
  setSideCollapsed(sideCollapsed());
  $("#back").onclick = goBack;
  $("#skip").onclick = () => { const h = $("#main h1"); if (h) { h.tabIndex = -1; h.focus(); } else $("#main").focus(); };
  $("#collapse").onclick = () => setSideCollapsed(!document.body.classList.contains("side-collapsed"));
  $("#scrim").onclick = () => setNav(false);
  // Your account (as in the DMS): the picture at the top right opens My Profile, How to use PIMS and Log out.
  const meMenu = open => { $("#me-menu").hidden = !open; $("#me").setAttribute("aria-expanded", String(open)); };
  $("#me").onclick = e => { e.stopPropagation(); meMenu($("#me-menu").hidden); };
  $("#me-menu").onclick = e => { if (e.target.closest("a")) meMenu(false); };
  document.addEventListener("click", e => { if ($("#me-menu") && !e.target.closest("#me-wrap")) meMenu(false); });
  document.addEventListener("keydown", e => { if (e.key === "Escape" && $("#me-menu") && !$("#me-menu").hidden) { meMenu(false); $("#me").focus(); } });
  $("#logout").onclick = async () => { if (!dirty || confirm("Leave without saving your changes?")) await signOut(auth); };
  $("#menu-btn").onclick = () => setNav(!document.body.classList.contains("nav-open"));
  $("#menu-btn").setAttribute("aria-expanded", "false"); $("#menu-btn").setAttribute("aria-controls", "side");
  setNav(false);
  $("#fund-sel").onchange = e => { if (dirty && !confirm("Switch fund and lose your unsaved changes?")) { e.target.value = S.fund; return; } dirty = false; setFund(e.target.value); };
  $("#main").addEventListener("input", e => { if (!e.target.closest("[data-nodirty]")) dirty = true; });
  updateChrome();
  route();
}

// Back: the pages you came from (and how far down each was scrolled), so Back returns exactly where you left.
const trail = [], scrollAt = {};
let lastHash = location.hash, restoreTo = null;
function goBack() { if (trail.length) location.hash = trail[trail.length - 1]; }
window.addEventListener("hashchange", () => { if ((screen === "public" && publicTagId()) || (["public", "login"].includes(screen) && ["#/privacy", "#/guide", "#/", ""].includes(location.hash))) signedOut(); });
window.addEventListener("hashchange", () => {
  scrollAt[lastHash] = window.scrollY;
  const back = trail.length && trail[trail.length - 1] === location.hash; // our Back button or the browser's
  if (back) { trail.pop(); restoreTo = scrollAt[location.hash] || 0; } else if (lastHash && lastHash !== location.hash) { trail.push(lastHash); if (trail.length > 50) trail.shift(); restoreTo = null; }
  lastHash = location.hash;
  if (screen === "shell") { if (dirty && !confirm("Leave this page without saving your changes?")) return; route(); }
});
window.addEventListener("beforeunload", e => { if (dirty) { e.preventDefault(); e.returnValue = ""; } });
window.addEventListener("app:clean", () => { dirty = false; $("#refresh-bar")?.remove(); });

function route() {
  const { name, params } = parseHash();
  const view = (ROUTES[name] || ROUTES.home)() || ROUTES.home();
  current = { view, params, name, deps: view.deps || ["*"], at: Date.now() };
  dirty = false;
  closeModals();
  setNav(false);
  updateChrome();
  const y = restoreTo; restoreTo = null;
  const userNav = routedOnce; routedOnce = true;
  Promise.resolve(renderCurrent()).then(() => requestAnimationFrame(() => {
    window.scrollTo(0, y || 0); updateChrome();
    if (userNav && !document.querySelector(".modal") && !$("#main").contains(document.activeElement)) { const h = $("#main h1"); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } }
  }));
  window.scrollTo(0, 0);
  const b = $("#back"); if (b) b.hidden = !trail.length || name === "home";
}

function scheduleRender() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    if (!dirty) return renderCurrent();
    if ($("#refresh-bar")) return;
    $("#main").insertAdjacentHTML("afterbegin", `<div class="notice info btn-row" id="refresh-bar" style="justify-content:space-between"><span>New information is available.</span><button class="btn sm" id="rb">Refresh (unsaved changes on this page will be lost)</button></div>`);
    $("#rb").onclick = () => { dirty = false; renderCurrent(); };
  }, 150);
}

async function renderCurrent() {
  const main = $("#main"); if (!main || !current) return;
  // its records still arriving: a skeleton of the page (at most 10 seconds, then the page as it is)
  if (waitingFor(current.deps) && Date.now() - current.at < 10000) {
    if (!main.querySelector("[aria-busy]")) main.innerHTML = pageSkeleton();
    const c = current; setTimeout(() => { if (current === c) renderCurrent(); }, 10000 - (Date.now() - c.at));
    return;
  }
  try { await current.view(main, current.params); }
  catch (e) { console.error(e); main.innerHTML = `<div class="notice bad">This page could not be displayed: ${esc(e.message)}</div>`; }
}

function updateChrome() {
  if (screen !== "shell") return;
  const acc = S.account || {};
  const name = acc.displayName || acc.email || "";
  const me = $("#me"); if (me) { me.innerHTML = avatar(acc, "sm"); me.title = `${name} · your account`; me.setAttribute("aria-label", `${name} · your account`); }
  const mh = $("#me-head"); if (mh) mh.innerHTML = `${avatar(acc, "sm")}<div><b>${esc(name)}</b><span>${esc([acc.position, ROLE_NAMES[acc.role]].filter(Boolean).join(" · "))}</span>${acc.office ? `<span>${esc(acc.office)}</span>` : ""}</div>`;
  const fs = $("#fund-sel"); if (fs && fs.value !== S.fund) fs.value = S.fund;
  const fc = $("#fund-chip"); if (fc) fc.textContent = (FUNDS.find(f => f.code === S.fund) || {}).name || S.fund;
  // The menu (as in the DMS): the sidebar lists the main sections; a section's pages show as tabs above the page.
  // A section click returns to its page last open (remembered on this browser).
  const active = NAV_OF[current?.name] || current?.name, groups = navGroups();
  const g = groups.find(x => x.items.some(([k]) => k === active)), item = g?.items.find(([k]) => k === active);
  if (g?.label && item) rememberPage(g.label, active);
  $("#nav").innerHTML = groups.map(x => {
    if (!x.label) return x.items.map(([k, l, c]) => navLink(`#/${k}`, k, l, c, active === k)).join("");
    const to = x.items.some(([k]) => k === lastPage(x.label)) ? lastPage(x.label) : x.items[0][0];
    return navLink(`#/${to}`, x.icon || x.items[0][0], x.label, x.items.reduce((t, [, , c]) => t + (Number(c) || 0), 0), x === g);
  }).join("");
  const bar = $("#tabbar");
  if (bar) {
    bar.hidden = !g?.label;
    bar.setAttribute("aria-label", g?.label || "");
    bar.innerHTML = g?.label ? g.items.map(([k, l, c]) => `<a href="#/${k}" class="tab${active === k ? " on" : ""}"${active === k ? ` aria-current="page"` : ""}>${esc(l)}${c ? `<span class="tab-count" aria-hidden="true">${c}</span><span class="sr-only"> (${c} waiting)</span>` : ""}</a>`).join("") : "";
  }
  const crumbs = $("#crumbs");
  const pageName = item?.[1] || g?.label || ({ guide: "How to use PIMS", privacy: "Privacy notice" })[current?.name] || "Dashboard";
  if (crumbs) crumbs.innerHTML = `<b>${esc(pageName)}</b>`;
  // the browser tab names the page (screen readers announce it on every page change)
  const h1 = $("#main h1")?.innerText?.trim();
  document.title = `${h1 && h1 !== pageName ? `${h1} · ` : ""}${pageName} · PIMS`;
}
