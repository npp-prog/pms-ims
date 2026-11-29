// Administration: users and roles, settings, audit trail — and every user's own profile.
import { auth, updatePassword, EmailAuthProvider, reauthenticateWithCredential, authError, db, doc, getDoc } from "../fb.js";
import { S, isSuper, settings } from "../state.js";
import { $, $$, esc, busy, toast, fmtDate, fmtDateTime, opts, renderTable, openModal, userBadge, avatar, confirmBox, lineSkeleton } from "../ui.js";
import { ROLES, ROLE_NAMES, FUNDS, ACCOUNTS_BY_CATEGORY, STANDARD_CHART, ACCOUNT_KINDS, DEP_EXPENSE_NAMES, applyChartOfAccounts, checkChartAccount } from "../core/catalog.js";
import { NUMBERED_DOCS, NUMBER_RESETS, numberingFor, seriesKey, formatDocNo, checkNumbering } from "../core/logic.js";
import { setUserAccess, saveSettings, updateProfile, setNextNumber, rebuildItemList, clearRecords, renameOffice } from "../data.js";

const ROLE_HELP = {
  enduser: "Encodes AIRs for deliveries to their office; sees the PAR / ICS / RIS issued from them.",
  gso: "Inspects and approves or returns AIRs; issues PAR, ICS and RIS.",
  accounting: "Marks AIR receipts and PAR / ICS / RIS as posted in the registry.",
  admin: "Everything above, plus users, roles and settings.",
  superadmin: "Everything, including assigning administrators."
};

export function users(main) {
  const rows = [...S.d.users].sort((a, b) => (a.status === "pending" ? -1 : 0) - (b.status === "pending" ? -1 : 0) || String(a.displayName).localeCompare(String(b.displayName)));
  main.innerHTML = `<div class="page-head"><div><h1>Users &amp; Roles</h1></div></div>
    <div class="card"><dl class="kv">${ROLES.map(r => `<dt>${esc(ROLE_NAMES[r])}</dt><dd class="small">${esc(ROLE_HELP[r])}</dd>`).join("")}</dl></div>
    <div class="card" id="t"></div>`;
  renderTable($("#t", main), {
    id: "users", rows, pageSize: 50,
    searchText: u => `${u.displayName} ${u.email} ${u.office} ${u.position}`,
    filters: [{ key: "s", label: "Status", options: [["pending", "Pending approval"], ["active", "Active"], ["disabled", "Disabled"], ["declined", "Declined"]], test: (u, v) => u.status === v },
      { key: "r", label: "Role", options: ROLES.map(r => [r, ROLE_NAMES[r]]), test: (u, v) => u.role === v && u.status === "active" }],
    columns: [
      { label: "Name", render: u => `<div class="btn-row" style="flex-wrap:nowrap">${avatar(u, "sm")}<div><b>${esc(u.displayName)}</b><div class="xs muted">${esc(u.email)}</div></div></div>`, sort: u => u.displayName || "" },
      { label: "Office / position", render: u => `${esc(u.office)}<div class="xs muted">${esc(u.position)}</div>`, sort: u => u.office || "" },
      { label: "Role", render: u => u.status === "pending" ? `<span class="muted">—</span>` : esc(ROLE_NAMES[u.role] || u.role), sort: u => u.role },
      { label: "Status", render: u => userBadge(u.status), sort: u => u.status },
      { label: "Registered", render: u => fmtDate(u.createdAt), sort: u => u.createdAt?.seconds || 0 }
    ],
    empty: "No users yet.",
    onRow: u => editUser(u)
  });
}
users.deps = ["r:users"];

function editUser(u) {
  if (u.id === S.user.uid) return toast("You can't change your own role or status. Ask another administrator.", "err");
  if (["admin", "superadmin"].includes(u.role) && !isSuper()) return toast("Only the Super Administrator can change an administrator's account.", "err");
  const roles = ROLES.filter(r => isSuper() || !["admin", "superadmin"].includes(r));
  const pending = u.status === "pending";
  const m = openModal(`<h2>${esc(u.displayName || u.email)}</h2><p class="muted small">${esc(u.email)} · ${esc(u.office)} · ${esc(u.position)}${u.contact ? ` · ${esc(u.contact)}` : ""}</p>
    <form class="grid" id="uf">
      <div><label>Role</label><select name="role">${opts(roles.map(r => [r, ROLE_NAMES[r]]), roles.includes(u.role) ? u.role : "enduser")}</select><div class="xs muted" id="rh"></div></div>
      <div><label>Office</label><select name="office">${opts(settings().offices.includes(u.office) ? settings().offices : [...(u.office ? [[u.office, `${u.office} (not in the list)`]] : []), ...settings().offices], u.office, "Choose office")}</select>
        <div class="xs muted">End-Users see all property held by this office.</div></div>
      ${pending ? `<div class="notice info">Waiting for approval. Check the role and the office, then approve — or decline with a note to the person.</div>`
        : `<div><label>Status</label><select name="status">${opts([["active", "Active — can use the system"], ["pending", "Pending approval"], ["disabled", "Disabled"], ["declined", "Declined"]], u.status)}</select></div>`}
      <div><label>Note to the person${pending ? " (shown if declined)" : " (shown if declined or disabled)"}</label><input name="note" value="${esc(u.note || "")}"></div>
      <div class="modal-actions"><button type="button" class="btn" data-x>Cancel</button>${pending
        ? `<button class="btn danger" type="submit" value="declined">Decline</button><button class="btn primary" type="submit" value="active" id="appr"></button>`
        : `<button class="btn primary" type="submit">Save</button>`}</div></form>`, { size: "narrow" });
  const help = () => { $("#rh", m).textContent = ROLE_HELP[$("[name=role]", m).value]; const a = $("#appr", m); if (a) a.textContent = `Approve as ${ROLE_NAMES[$("[name=role]", m).value]}`; };
  $("[name=role]", m).onchange = help; help();
  $("[data-x]", m).onclick = () => m.close();
  $("#uf", m).onsubmit = e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target).entries());
    if (pending) v.status = e.submitter?.value || "active";
    const who = u.displayName || u.email;
    const msg = v.status === "active" && pending ? `${who} approved as ${ROLE_NAMES[v.role]}.` : v.status === "declined" && pending ? `${who}'s registration declined.` : `${who} saved.`;
    busy(e.submitter, async () => { await setUserAccess(u.id, v); m.close(); }, msg).catch(() => {});
  };
}

let settingsTab = "general";
export function settingsPage(main) {
  const s = settings(), sg = s.signatories;
  const f = (name, label, value, type = "text") => `<div><label>${esc(label)}</label><input type="${type}" name="${name}" value="${esc(value)}"></div>`;
  main.innerHTML = `<div class="page-head"><div><h1>Settings</h1></div></div>
    <div class="tabs" id="stabs">${[["general", "General"], ["numbering", "Numbering"], ["chart", "Chart of accounts"], ["data", "Data"]].map(([k, l]) => `<button type="button" data-sec="${k}">${l}</button>`).join("")}</div>
    <form id="sf" class="card grid g2" data-part="general">
      <fieldset class="spanall"><legend>Entity</legend><div class="grid g2">${f("entityName", "Entity name", s.entityName)}${f("address", "Address", s.address)}</div></fieldset>
      <fieldset class="spanall"><legend>Offices / departments</legend><label>One per line — offered when End-Users register and encode AIRs</label><textarea name="offices" rows="8">${esc(s.offices.join("\n"))}</textarea><div class="btn-row" style="margin-top:.4rem"><button type="button" class="btn sm" id="renoff">Rename office</button><span class="xs muted" style="align-self:center">Changes the name here and on every user, document and property item that carries it.</span></div></fieldset>
      <fieldset class="spanall"><legend>Thresholds</legend><div class="grid g2">
        ${f("capitalization", "Capitalization threshold — unit cost at or above this is PPE (₱)", s.thresholds.capitalization, "number")}
        ${f("sxHighValue", "Semi-Expendable high-value threshold — above this is SPHV, else SPLV (₱)", s.thresholds.sxHighValue, "number")}</div></fieldset>
      <fieldset class="spanall"><legend>Default signatories</legend><div class="grid g2">
        ${f("propertyCustodian", "Supply and/or Property Custodian", sg.propertyCustodian)}${f("propertyCustodianPosition", "Position", sg.propertyCustodianPosition)}
        ${f("inspector", "Inspection Officer / Committee", sg.inspector)}${f("inspectorPosition", "Position", sg.inspectorPosition)}
        ${f("approver", "RIS approved by", sg.approver)}${f("approverPosition", "Position", sg.approverPosition)}
        ${f("accountant", "Accounting (RSMI posted by)", sg.accountant)}${f("accountantPosition", "Position", sg.accountantPosition)}</div></fieldset>
      <div class="spanall btn-row end"><button class="btn primary" type="submit">Save settings</button></div></form>
    <div id="numbering" data-part="numbering"></div>
    <div id="chart" data-part="chart"></div>
    <div class="card" data-part="data"><div class="card-head"><h3>Backup</h3></div><p class="small muted">Downloads everything this app holds — register, AIRs, PAR / ICS / RIS, transfers, depreciation, Trial Balances, CIP and SWA, repairs, users and settings — as one JSON file. Keep it somewhere safe; Firestore on the free plan has no automatic backups.</p>
      <button class="btn" id="bk" type="button">Download full backup (JSON)</button></div>
    <div class="card" data-part="data"><div class="card-head"><h3>Item list</h3><span class="small muted">${S.d.items.length} items</span></div><p class="small muted">When an End-User types an item on a new AIR, its Item No. (stock no.), unit and type fill in from items accepted before. The list grows by itself as the GSO approves AIRs; run this once to add the items of AIRs approved earlier.</p>
      <button class="btn" id="items" type="button">Update the item list from approved AIRs</button></div>
    ${isSuper() ? `<div class="card danger-zone" data-part="data"><div class="card-head"><h3>Danger zone — clear recorded data</h3></div>
      <p class="small">Permanently deletes <b>every record, in all funds</b>: AIRs, PAR / ICS / RIS, the PPE, Semi-Expendable and Inventory registries,
        transfers, returns and disposals, History of Repair, CIP projects and SWAs, depreciation, Trial Balances, attachments, the item list
        and the document number series (numbering starts again from the start numbers above).</p>
      <p class="small muted">Kept: users, invitations, these settings and the activity log. This cannot be undone — <b>download the full backup above first</b>,
        and make sure nobody else is working in the app.</p>
      <button class="btn danger solid" id="clr" type="button">Clear recorded data…</button></div>` : ""}`;
  numberingCard($("#numbering", main));
  chartCard($("#chart", main));
  $("#items", main).onclick = e => busy(e.target, async () => { const n = await rebuildItemList(); toast(`${n} items in the list.`, "ok"); }).catch(() => {});
  const PHRASE = "DELETE ALL RECORDS";
  if ($("#clr", main)) $("#clr", main).onclick = async e => {
    const v = await confirmBox({ title: "Clear all recorded data?", danger: true, confirmText: "Delete everything",
      body: "Every AIR, document, registry item and posting in all funds will be permanently deleted. Users and settings stay. Have you downloaded the backup?",
      fields: [{ name: "phrase", label: `Type ${PHRASE} to confirm`, required: true }] });
    if (!v) return;
    if (v.phrase.trim() !== PHRASE) return toast(`Not cleared — type ${PHRASE} exactly.`, "err");
    busy(e.target, async () => {
      const n = await clearRecords(name => { e.target.textContent = `Clearing… (${name})`; });
      toast(`Recorded data cleared: ${n} records deleted.`, "ok");
    }).then(() => settingsPage(main)).catch(() => {}); // redrawn so the number series and item list show the cleared state
  };
  $("#bk", main).onclick = () => {
    const d = S.d, ts = new Date().toISOString();
    const data = { app: "PIM", exportedAt: ts, exportedBy: S.account?.email || S.user.email, settings: S.settings,
      assets: d.assets, airs: d.airs, issuances: d.docs, movements: d.movements, depreciation: d.depr, tbSnapshots: d.tb, cipProjects: d.cip, swa: d.swa, repairs: d.repairs, users: d.users };
    const blob = new Blob([JSON.stringify(data, (k, v) => v && typeof v === "object" && typeof v.toDate === "function" ? v.toDate().toISOString() : v, 1)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `pim-backup-${ts.slice(0, 10)}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    toast(`Backup downloaded: ${d.assets.length} property records, ${d.airs.length} AIRs, ${d.docs.length} documents.`, "ok");
  };
  $("#renoff", main).onclick = async e => {
    const list = settings().offices || [];
    const v = await confirmBox({ title: "Rename office", body: "The new name replaces the old one in the list above and on every user, AIR, CAR, PAR / ICS / RIS, property item, transfer, repair and attachment that carries it.",
      fields: [{ name: "from", label: "Office", type: "select", options: list.map(o => [o, o]), required: true },
        { name: "to", label: "New name", required: true, placeholder: "e.g. Municipal Accounting Office" }], confirmText: "Rename" });
    if (!v) return;
    busy(e.target, async () => {
      const n = await renameOffice(v.from, v.to);
      const ta = $("#sf [name=offices]", main); if (ta) ta.value = (settings().offices || []).map(o => o === v.from.trim() ? v.to.trim() : o).filter((o, k, arr) => arr.indexOf(o) === k).join("\n");
      toast(`"${v.from}" renamed to "${v.to}" — ${n} record${n === 1 ? "" : "s"} updated.`, "ok");
    }).catch(() => {});
  };
  // one part of Settings at a time (remembered while PIMS is open)
  const showPart = k => { settingsTab = k; $$("[data-part]", main).forEach(x => { x.hidden = x.dataset.part !== k; }); $$("#stabs [data-sec]", main).forEach(b => b.classList.toggle("active", b.dataset.sec === k)); };
  $$("#stabs [data-sec]", main).forEach(b => b.onclick = () => showPart(b.dataset.sec));
  showPart(settingsTab);
  $("#sf", main).onsubmit = e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target).entries());
    const cap = Number(v.capitalization), hv = Number(v.sxHighValue);
    if (!(cap > 0) || !(hv > 0) || hv >= cap) return toast("Thresholds must be positive, and the high-value threshold lower than the capitalization threshold.", "err");
    busy(e.submitter, async () => {
      await saveSettings({
        entityName: v.entityName.trim(), address: v.address.trim(),
        offices: [...new Set(v.offices.split("\n").map(x => x.trim()).filter(Boolean))],
        thresholds: { capitalization: cap, sxHighValue: hv },
        signatories: Object.fromEntries(Object.keys(sg).map(k => [k, String(v[k] || "").trim()]))
      });
      window.dispatchEvent(new Event("app:clean"));
    }, "Settings saved.").catch(() => {});
  };
}
settingsPage.deps = [];

export function audit(main) {
  main.innerHTML = `<div class="page-head"><div><h1>Audit Trail</h1></div></div><div class="card" id="t"></div>`;
  renderTable($("#t", main), {
    id: "audit", rows: S.d.audit, pageSize: 50,
    searchText: a => `${a.by} ${a.email} ${a.action} ${a.targetType} ${a.targetId} ${JSON.stringify(a.details || {})}`,
    columns: [
      { label: "When", render: a => `<span class="nowrap">${fmtDateTime(a.at)}</span>` },
      { label: "Who", render: a => `${esc(a.by)}<div class="xs muted">${esc(a.email)}</div>` },
      { label: "Action", render: a => esc(String(a.action).replace(/_/g, " ")) },
      { label: "Record", render: a => a.targetType === "air" ? `<a href="#/airs/${esc(a.targetId)}">AIR</a>` : a.targetType === "issuance" ? `<a href="#/issuances/${esc(a.targetId)}">Document</a>` : esc(a.targetType) },
      { label: "Details", render: a => `<span class="xs">${esc(Object.entries(a.details || {}).map(([k, v]) => `${k}: ${v}`).join(" · "))}</span>` }
    ],
    empty: "No activity yet."
  });
}
audit.deps = ["r:audit"];

export function profile(main) {
  const a = S.account || {};
  const pw = auth.currentUser?.providerData?.some(p => p.providerId === "password");
  main.innerHTML = `<div class="page-head"><div><h1>My Profile</h1><p>${esc(a.email)} · ${esc(ROLE_NAMES[a.role] || "")}</p></div></div>
    <form id="pf" class="card grid g2">
      <div><label class="req">Full name</label><input name="displayName" value="${esc(a.displayName)}"></div>
      ${["admin", "superadmin"].includes(a.role)
        ? `<div><label>Office / department</label><select name="office">${opts([...(a.office && !settings().offices.includes(a.office) ? [[a.office, `${a.office} (not in the list)`]] : []), ...settings().offices.map(o => [o, o])], a.office || "")}</select><div class="xs muted">The list is in Settings → Offices / departments.</div></div>`
        : `<div><label>Office / department</label><input value="${esc(a.office)}" disabled><div class="xs muted">Set by an administrator — ask one if your office changed.</div></div>`}
      <div><label>Position / designation</label><input name="position" value="${esc(a.position)}"></div>
      <div><label>Contact number</label><input name="contact" value="${esc(a.contact || "")}"></div>
      <div class="spanall btn-row end"><a class="btn" href="#/guide">How to use PIMS</a><button class="btn primary" type="submit">Save profile</button></div></form>
    ${pw ? `<form id="cp" class="card grid g3"><h3 class="spanall" style="margin:0">Change password</h3>
      <div><label>Current password</label><input type="password" name="cur" autocomplete="current-password"></div>
      <div><label>New password</label><input type="password" name="n1" autocomplete="new-password"></div>
      <div><label>Confirm new password</label><input type="password" name="n2" autocomplete="new-password"></div>
      <div class="spanall btn-row end"><button class="btn" type="submit">Change password</button></div></form>` : `<p class="small muted">You sign in with Google, so your password is managed by your Google account.</p>`}`;
  $("#pf", main).onsubmit = e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target).entries());
    if (!v.displayName.trim()) return toast("Enter your name.", "err");
    busy(e.submitter, async () => { await updateProfile(v); window.dispatchEvent(new Event("app:clean")); }, "Profile saved.").catch(() => {});
  };
  $("#cp", main) && ($("#cp", main).onsubmit = e => {
    e.preventDefault();
    const v = Object.fromEntries(new FormData(e.target).entries());
    if (v.n1.length < 8) return toast("Use a new password of at least 8 characters.", "err");
    if (v.n1 !== v.n2) return toast("The new passwords do not match.", "err");
    busy(e.submitter, async () => {
      try {
        const u = auth.currentUser;
        await reauthenticateWithCredential(u, EmailAuthProvider.credential(u.email, v.cur));
        await updatePassword(u, v.n1);
        e.target.reset(); window.dispatchEvent(new Event("app:clean"));
      } catch (err) { throw new Error(authError(err)); }
    }, "Password changed.").catch(() => {});
  });
}
profile.deps = ["account"];

/* ---------------- document numbering ---------------- */
const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const SERIES = NUMBERED_DOCS.flatMap(([t, l]) => t === "ics" ? [[t, "low", "ICS — low value (SPLV)"], [t, "high", "ICS — high value (SPHV)"]] : [[t, "", l.split(" — ")[0]]]);

/** How each document is numbered: automatic (format, restart, starting number) or typed by hand; and the next number of each series. */
/* ---------------- chart of accounts ---------------- */
const chartState = { kind: "ppe", q: "" };
const customAccounts = () => (S.settings?.accounts || []).filter(x => x && x.code);
function chartCard(el) {
  const kind = chartState.kind, custom = customAccounts(), q = chartState.q.trim().toLowerCase();
  const rows = ACCOUNTS_BY_CATEGORY[kind].filter(a => !q || `${a[0]} ${a[1]} ${a[2]}`.toLowerCase().includes(q));
  const tag = code => custom.some(x => x.code === code) ? (STANDARD_CHART[kind].some(a => a[1] === code) ? `<span class="badge b-gold">Changed</span>` : `<span class="badge b-ok">Added</span>`) : `<span class="badge">Standard</span>`;
  const extraHead = kind === "ppe" ? "<th class=\"right\">Useful life</th><th>Depreciation expense</th>" : kind === "cons" ? "<th>Expense account</th>" : "";
  const extra = a => kind === "ppe" ? `<td class="right">${a[3] ? `${a[5]} yrs` : "—"}</td><td class="small">${a[3] ? `${esc(a[4])} ${esc(DEP_EXPENSE_NAMES[a[4]] || "")}` : `<span class="muted">Not depreciated</span>`}</td>` : kind === "cons" ? `<td class="small">${esc(a[3] || "")}</td>` : "";
  const cols = kind === "ppe" ? 6 : kind === "cons" ? 5 : 4;
  let group = "";
  const body = rows.map(a => {
    const head = a[0] !== group ? `<tr><td colspan="${cols}" style="background:var(--green-soft);font-weight:650;color:var(--green)">${esc(a[0])}</td></tr>` : "";
    group = a[0];
    return `${head}<tr class="click" data-code="${esc(a[1])}"><td class="mono"><b>${esc(a[1])}</b></td><td>${esc(a[2])}</td>${extra(a)}<td>${tag(a[1])}</td><td class="right"><button class="btn sm" type="button" data-edit="${esc(a[1])}">Edit</button></td></tr>`;
  }).join("");
  el.innerHTML = `<div class="card" data-nodirty><div class="card-head"><h3>Chart of accounts</h3><button class="btn primary sm" id="acc-add" type="button">Add account</button></div>
    <p class="small muted">The accounts used for PPE, semi-expendable property and inventory, by group, with their codes. Add an account the standard chart doesn't have, or change a name, group, useful life or expense account. Standard accounts can be changed back but not deleted. The import, the AIR, the registries and the cards all use this chart.</p>
    <div class="tabs">${Object.entries(ACCOUNT_KINDS).map(([k, l]) => `<button type="button" data-k="${k}" class="${k === kind ? "active" : ""}">${l} <span class="xs muted">${ACCOUNTS_BY_CATEGORY[k].length}</span></button>`).join("")}</div>
    <div class="table-tools"><div class="grow"><label>Search</label><input type="search" id="acc-q" placeholder="Code, account name or group" value="${esc(chartState.q)}"></div></div>
    <div class="table-wrap"><table><thead><tr><th>Code</th><th>Account name</th>${extraHead}<th></th><th></th></tr></thead><tbody>${body || `<tr><td colspan="${cols}" class="empty">No account matches.</td></tr>`}</tbody></table></div></div>`;
  $$(".tabs [data-k]", el).forEach(b => b.onclick = () => { chartState.kind = b.dataset.k; chartCard(el); });
  const qi = $("#acc-q", el);
  qi.oninput = () => { chartState.q = qi.value; chartCard(el); const n = $("#acc-q", el); n.focus(); n.setSelectionRange(n.value.length, n.value.length); };
  $("#acc-add", el).onclick = () => accountModal(el, null);
  $$("[data-edit]", el).forEach(b => b.onclick = e => { e.stopPropagation(); accountModal(el, b.dataset.edit); });
  $$("tr[data-code]", el).forEach(tr => tr.onclick = () => accountModal(el, tr.dataset.code));
}
function accountModal(el, code) {
  const kind0 = chartState.kind, row = code ? ACCOUNTS_BY_CATEGORY[kind0].find(a => a[1] === code) : null;
  const custom = customAccounts(), mine = code ? custom.find(x => x.code === code) : null, standard = code && STANDARD_CHART[kind0].some(a => a[1] === code);
  const v = row ? { kind: kind0, code, group: row[0], name: row[2], depreciable: kind0 === "ppe" ? row[3] : false, expCode: kind0 === "ppe" ? row[4] : kind0 === "cons" ? row[3] : "", life: kind0 === "ppe" ? row[5] : "" }
    : { kind: kind0, code: "", group: "", name: "", depreciable: kind0 === "ppe", expCode: "", life: "" };
  const groups = k => [...new Set(ACCOUNTS_BY_CATEGORY[k].map(a => a[0]))];
  const m = openModal(`<h2>${code ? `Account ${esc(code)}` : "Add an account"}</h2>
    <p class="muted small">${code ? (standard ? "A standard account: you can change its name, group and settings, and change it back later." : "An account added for this LGU.") : "For an account the standard chart doesn't have. The code can't be changed afterwards."}</p>
    <form class="grid g2" id="acf">
      <div><label class="req">Kind</label><select name="kind" ${code ? "disabled" : ""}>${opts(Object.entries(ACCOUNT_KINDS), v.kind)}</select></div>
      <div><label class="req">Account code</label><input name="code" inputmode="numeric" maxlength="8" placeholder="e.g. 10405150" value="${esc(v.code)}" ${code ? "disabled" : ""}></div>
      <div class="spanall"><label class="req">Account name</label><input name="name" value="${esc(v.name)}"></div>
      <div class="spanall"><label class="req">Group</label><input name="group" list="acc-groups" value="${esc(v.group)}" placeholder="e.g. Machinery & Equipment"><datalist id="acc-groups"></datalist></div>
      <div data-ppe class="spanall"><label class="check"><input type="checkbox" name="depreciable" ${v.depreciable ? "checked" : ""}> Depreciated</label></div>
      <div data-ppe data-dep><label class="req">Useful life (years)</label><input type="number" min="1" name="life" value="${esc(v.life || "")}"></div>
      <div data-ppe data-dep><label class="req">Depreciation expense</label><select name="expCode">${opts(Object.entries(DEP_EXPENSE_NAMES).map(([c, n]) => [c, `${c} ${n}`]), v.expCode, "Choose…")}</select></div>
      <div data-cons class="spanall"><label>Expense account on issue</label><input name="expInv" value="${esc(v.kind === "cons" ? v.expCode : "")}" placeholder="e.g. 50203010"></div>
      <div class="spanall form-msg err" id="acm"></div>
      <div class="spanall modal-actions">${mine ? `<button type="button" class="btn danger" id="acc-rm">${standard ? "Change back to standard" : "Remove account"}</button>` : ""}<span style="flex:1"></span>
        <button type="button" class="btn" data-x>Cancel</button><button class="btn primary" type="submit">Save</button></div></form>`, { size: "narrow" });
  const f = $("#acf", m);
  const sync = () => {
    const k = f.kind.value;
    $$("[data-ppe]", m).forEach(x => x.hidden = k !== "ppe"); $$("[data-cons]", m).forEach(x => x.hidden = k !== "cons");
    $$("[data-dep]", m).forEach(x => x.hidden = k !== "ppe" || !f.depreciable.checked);
    $("#acc-groups", m).innerHTML = groups(k).map(g => `<option value="${esc(g)}">`).join("");
  };
  f.kind.onchange = sync; f.depreciable.onchange = sync; sync();
  $("[data-x]", m).onclick = () => m.close();
  const store = (list, msg, btn) => busy(btn, async () => {
    await saveSettings({ accounts: list });
    S.settings = { ...(S.settings || {}), accounts: list }; applyChartOfAccounts(list);
    m.close(); chartCard(el);
  }, msg).catch(err => { $("#acm", m).textContent = err.message; });
  f.onsubmit = e => {
    e.preventDefault();
    const k = code ? kind0 : f.kind.value;
    const x = { kind: k, code: code || f.code.value.trim(), name: f.name.value.trim(), group: f.group.value.trim(),
      depreciable: k === "ppe" && f.depreciable.checked, life: k === "ppe" && f.depreciable.checked ? Number(f.life.value) || 0 : 0,
      expCode: k === "ppe" ? (f.depreciable.checked ? f.expCode.value : "") : k === "cons" ? f.expInv.value.trim() : "" };
    const others = custom.filter(y => y.code !== x.code);
    const err = checkChartAccount(x, others);
    if (!code && ACCOUNTS_BY_CATEGORY[k].some(a => a[1] === x.code)) err.push(`Account ${x.code} is already in the chart — open it to change it.`);
    if (err.length) { $("#acm", m).textContent = err[0]; return; }
    store([...others, x], `Account ${x.code} saved.`, e.submitter);
  };
  const rm = $("#acc-rm", m);
  if (rm) rm.onclick = () => {
    const used = S.d.assets.filter(a => a.accountCode === code).length + S.d.airs.reduce((t, a) => t + (a.lines || []).filter(l => l.accountCode === code).length, 0);
    if (!standard && used) { $("#acm", m).textContent = `Account ${code} is used by ${used} record${used === 1 ? "" : "s"}; it can't be removed. You can rename it instead.`; return; }
    store(custom.filter(y => y.code !== code), standard ? `Account ${code} changed back to standard.` : `Account ${code} removed.`, rm);
  };
}

function numberingCard(el) {
  const cfg = Object.fromEntries(NUMBERED_DOCS.map(([t]) => [t, numberingFor(S.settings, t)]));
  const ex = (t, c) => c.mode === "manual" ? "typed when the document is saved" : formatDocNo(c.format, { date: today(), fund: "GF", cls: "low", seq: c.start });
  el.innerHTML = `<div class="card"><div class="card-head"><h3>Document numbering</h3></div>
    <p class="small muted">For each document, choose <b>Automatic</b> (the app gives the next number) or <b>Manual</b> (whoever saves it types the number, e.g. from a pre-numbered form). Every number is checked so it is never used twice in a fund.
      Format parts: <code>{YYYY}</code> year, <code>{YY}</code> 2-digit year, <code>{MM}</code> month (from the document date), <code>{FUND}</code> GF / SEF / TF, <code>{CLASS}</code> SPLV / SPHV (ICS),
      <code>{####}</code> the sequence with as many digits as #. Anything else is printed as typed, e.g. <code>AIR-{YYYY}-{#####}</code>. Each fund has its own series.</p>
    <form id="nf"><div class="table-wrap"><table class="lines"><thead><tr><th>Document</th><th>Numbering</th><th>Format</th><th>Numbers restart</th><th>Start at</th><th>Example</th></tr></thead>
      <tbody>${NUMBERED_DOCS.map(([t, l]) => { const c = cfg[t]; return `<tr data-t="${t}">
        <td><b>${esc(l.split(" — ")[0])}</b><div class="xs muted">${esc(l.split(" — ")[1] || "")}</div></td>
        <td><select name="${t}_mode" class="w-md">${opts([["auto", "Automatic"], ["manual", "Manual"]], c.mode)}</select></td>
        <td><input name="${t}_format" value="${esc(c.format)}" class="w-lg" style="min-width:210px"></td>
        <td><select name="${t}_reset" class="w-md">${opts(NUMBER_RESETS, c.reset)}</select></td>
        <td><input type="number" min="1" step="1" name="${t}_start" value="${c.start}" class="w-sm"></td>
        <td class="small" data-ex>${esc(ex(t, c))}</td></tr>`; }).join("")}</tbody></table></div>
      <p class="xs muted" style="margin:.6rem 0 0">"Start at" is the first number of every new series (each new month or year, or the first one ever). To continue from a number already reached — for example the last PAR issued in PMS — set the next number below.</p>
      <div class="form-msg err" id="nm"></div>
      <div class="btn-row end" style="margin-top:.8rem"><button class="btn primary" type="submit">Save numbering</button></div></form>
    <h3 style="margin-top:1.4rem">Next number of each series</h3>
    <div class="table-tools" data-nodirty><div><label>Fund</label><select id="nfund">${opts(FUNDS.map(f => [f.code, f.name]), S.fund)}</select></div>
      <div><label>As of date</label><input type="date" id="ndate" value="${today()}"></div><div class="grow small muted" style="align-self:center">Automatic series only. The series is the one this date falls in (its month, year, or the running series).</div></div>
    <div id="next"></div></div>`;
  const f = $("#nf", el);
  const read = t => ({ mode: f[`${t}_mode`].value, format: f[`${t}_format`].value.trim(), reset: f[`${t}_reset`].value, start: Math.floor(Number(f[`${t}_start`].value) || 0) });
  f.addEventListener("input", e => { const tr = e.target.closest("tr[data-t]"); if (tr) $("[data-ex]", tr).textContent = ex(tr.dataset.t, read(tr.dataset.t)); });
  f.addEventListener("change", e => { const tr = e.target.closest("tr[data-t]"); if (tr) $("[data-ex]", tr).textContent = ex(tr.dataset.t, read(tr.dataset.t)); });
  f.onsubmit = e => {
    e.preventDefault();
    const numbering = {};
    for (const [t, l] of NUMBERED_DOCS) {
      const c = read(t), err = checkNumbering(t, c);
      if (err) { $("#nm", el).textContent = `${l.split(" — ")[0]}: ${err}`; return; }
      numbering[t] = c;
    }
    $("#nm", el).textContent = "";
    busy(e.submitter, async () => { await saveSettings({ numbering }); window.dispatchEvent(new Event("app:clean")); drawNext(); }, "Numbering saved.").catch(() => {});
  };
  const drawNext = async () => {
    const fund = $("#nfund", el).value, date = $("#ndate", el).value || today(), box = $("#next", el);
    box.innerHTML = lineSkeleton(4);
    const rows = [];
    for (const [t, cls, label] of SERIES) {
      const c = numberingFor(S.settings, t);
      if (c.mode === "manual") { rows.push(`<tr><td>${esc(label)}</td><td colspan="3" class="muted small">Manual — typed when saved</td></tr>`); continue; }
      const { key } = seriesKey(c, fund, t, date, cls);
      const snap = await getDoc(doc(db, "counters", key)).catch(() => null);
      const next = snap?.exists() ? (Number(snap.data().seq) || 0) + 1 : c.start;
      rows.push(`<tr data-k="${t}|${cls}"><td>${esc(label)}</td><td><b>${esc(formatDocNo(c.format, { date, fund, cls, seq: next }))}</b><div class="xs muted">${snap?.exists() ? `${(Number(snap.data().seq) || 0)} used in this series` : "series not started"}</div></td>
        <td><input type="number" min="1" step="1" value="${next}" class="w-sm" data-nodirty></td><td><button type="button" class="btn sm" data-set>Set next</button></td></tr>`);
    }
    box.innerHTML = `<div class="table-wrap"><table class="lines"><thead><tr><th>Series</th><th>Next number</th><th>Set next to</th><th></th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
  };
  $("#next", el).addEventListener("click", async e => {
    const b = e.target.closest("[data-set]"); if (!b) return;
    const tr = b.closest("tr"), [t, cls] = tr.dataset.k.split("|"), n = $("input", tr).value;
    const fund = $("#nfund", el).value, date = $("#ndate", el).value || today();
    busy(b, async () => { const no = await setNextNumber(fund, t, date, cls, n); toast(`The next number will be ${no}.`, "ok"); drawNext(); }).catch(() => {});
  });
  $("#nfund", el).onchange = drawNext; $("#ndate", el).onchange = drawNext;
  drawNext();
}
