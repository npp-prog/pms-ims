// Keyboard and screen-reader support, applied to every page as it is drawn (WCAG 2.1 AA):
// clickable rows and cards open from the keyboard, sortable headings work with Enter / Space and say how a list is
// sorted, labels are tied to their fields (and required fields say so), table boxes and icon buttons get names,
// card headings sit at the right level, in-page tabs say which one is selected.
let n = 0;
const newId = p => `${p}-${(++n).toString(36)}`;
const CONTROL = "input:not([type=hidden]), select, textarea";
const text = el => (el?.innerText || el?.textContent || "").replace(/\s+/g, " ").trim();

function enhance(root) {
  // clickable rows and phone cards: reachable with Tab, opened with Enter
  root.querySelectorAll("tr.click, .mcard.click").forEach(el => {
    if (el.hasAttribute("tabindex")) return;
    el.tabIndex = 0;
    const first = el.querySelector("td b, td, .mtop b");
    if (first && !el.hasAttribute("aria-label")) el.setAttribute("aria-label", `Open ${text(first).slice(0, 80)}`);
  });
  // sortable headings: reachable with Tab, Enter / Space sorts; the sorted one says so
  root.querySelectorAll("th.sortable").forEach(th => {
    if (!th.hasAttribute("tabindex")) th.tabIndex = 0;
    const s = th.classList.contains("asc") ? "ascending" : th.classList.contains("desc") ? "descending" : "none";
    if (th.getAttribute("aria-sort") !== s) th.setAttribute("aria-sort", s);
  });
  // labels tied to the field next to them; required fields marked for screen readers
  root.querySelectorAll("label:not([for])").forEach(lab => {
    if (lab.querySelector(CONTROL)) return;
    let ctl = null;
    for (let el = lab.nextElementSibling; el && !ctl; el = el.nextElementSibling) ctl = el.matches(CONTROL) ? el : el.querySelector?.(CONTROL);
    if (!ctl || ctl.labels?.length) return;
    if (!ctl.id) ctl.id = newId("f");
    lab.htmlFor = ctl.id;
    if (lab.classList.contains("req") && !ctl.hasAttribute("aria-required")) ctl.setAttribute("aria-required", "true");
  });
  // boxes in table cells: named after their column and row ("Quantity, line 2")
  root.querySelectorAll("table.stk td[data-label]").forEach(td => {
    const label = td.dataset.label; if (!label) return;
    const row = td.closest("tr"), i = row ? [...row.parentElement.children].indexOf(row) + 1 : 0;
    td.querySelectorAll(CONTROL).forEach(c => { if (!c.labels?.length && !c.hasAttribute("aria-label")) c.setAttribute("aria-label", `${label}, line ${i}`); });
  });
  // row checkboxes: "Select <first cell>"
  root.querySelectorAll("td input[type=checkbox]:not([aria-label])").forEach(c => {
    if (c.labels?.length) return;
    const row = c.closest("tr"); const cells = row ? [...row.children].filter(td => !td.contains(c)) : [];
    c.setAttribute("aria-label", `Select ${text(cells[0]).slice(0, 60) || "this row"}`);
  });
  // search boxes named only by a placeholder get a name
  root.querySelectorAll("input[type=search]:not([aria-label])").forEach(c => { if (!c.labels?.length) c.setAttribute("aria-label", c.placeholder || "Search"); });
  // icon-only buttons (✕, ×) and repeated "Edit" buttons get a clear name
  root.querySelectorAll("button, a.btn").forEach(b => {
    if (b.hasAttribute("aria-label")) return;
    const t = text(b);
    if (/^[✕×x]$/i.test(t)) { const row = b.closest("tr"); const i = row ? [...row.parentElement.children].indexOf(row) + 1 : 0; b.setAttribute("aria-label", b.title || (i ? `Remove line ${i}` : "Close")); }
    else if (/^(Edit|Open|Remove)$/.test(t)) { const row = b.closest("tr, li"); const what = row ? text(row.querySelector("td b, td, .t b, b")).slice(0, 60) : ""; if (what && what !== t) b.setAttribute("aria-label", `${t} ${what}`); }
  });
  // card headings are second-level headings under the page title
  root.querySelectorAll(".card > h3, .card-head > h3, .card > h4").forEach(h => { if (!h.hasAttribute("aria-level")) { h.setAttribute("role", "heading"); h.setAttribute("aria-level", h.tagName === "H4" ? "3" : "2"); } });
  // in-page tabs say which one is selected; error lines are announced
  root.querySelectorAll(".tabs button").forEach(b => { const on = String(b.classList.contains("active")); if (b.getAttribute("aria-pressed") !== on) b.setAttribute("aria-pressed", on); });
  root.querySelectorAll(".form-msg.err:not([role])").forEach(m => m.setAttribute("role", "alert"));
}

let timer = 0;
new MutationObserver(() => { clearTimeout(timer); timer = setTimeout(() => enhance(document), 40); }).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
// Enter (and Space on headings) on a focused row, card or sortable heading does what a click does
document.addEventListener("keydown", e => {
  const el = e.target;
  if (!(el instanceof HTMLElement) || e.target.matches(CONTROL + ", button, a")) return;
  if ((e.key === "Enter" && el.matches("tr.click, .mcard.click, th.sortable")) || (e.key === " " && el.matches("th.sortable"))) { e.preventDefault(); el.click(); }
});
