// Send to DMS: a printed PIM form (the same HTML Print uses) made into an A4 PDF in the browser and sent to
// the DMS of the Municipal Government of Candoni (through netlify/functions/send-to-dms.mjs, which holds PIM's
// secret). DMS gives it a DMS No. and QR code and starts its route at the sender's step; sending it again
// after a correction adds a new version there. The strip beside the document shows its DMS No., status and
// where it is now (asked from DMS each time the document is opened).
import { $, esc, toast, confirmBox } from "./ui.js";
import { auth } from "./fb.js";
import { loadQR } from "./print.js";

const FN = "/.netlify/functions/send-to-dms";
const LIBS = [
  "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js",
  "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js",
];
let libs;
const script = src => new Promise((ok, fail) => {
  const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = () => fail(new Error("A part of Send to DMS didn't load: check the internet connection.")); document.head.appendChild(s);
});
const loadLibs = () => (libs ||= Promise.all(LIBS.map(script)).catch(e => { libs = null; throw e; }));

// The form as an A4 PDF (base64): each printed page (.pf) on its own page(s), as it prints.
export async function formPdf(html, orientation = "portrait") {
  await loadLibs();
  const land = orientation === "landscape";
  const pageW = land ? 297 : 210, pageH = land ? 210 : 297, margin = 10;
  const box = document.createElement("div");
  box.style.cssText = `position:fixed;left:-20000px;top:0;width:${Math.round((pageW - 2 * margin) * 96 / 25.4)}px;background:#fff;color:#000;padding:0`;
  box.innerHTML = html;
  document.body.appendChild(box);
  try {
    const qrs = box.querySelectorAll("[data-qr]");
    if (qrs.length) await loadQR().then(() => qrs.forEach(el => new window.QRCode(el, { text: el.dataset.qr, width: 96, height: 96, correctLevel: window.QRCode.CorrectLevel.M }))).catch(() => {});
    await Promise.all([...box.querySelectorAll("img")].map(img => (img.complete ? null : new Promise(r => { img.onload = img.onerror = r; }))));
    const { jsPDF } = window.jspdf;
    const pdf = new jsPDF({ orientation: land ? "landscape" : "portrait", unit: "mm", format: "a4", compress: true });
    const pages = box.querySelectorAll(".pf, .tags");
    const parts = pages.length ? [...pages] : [box];
    let first = true;
    for (const el of parts) {
      const canvas = await window.html2canvas(el, { scale: 2, backgroundColor: "#ffffff", useCORS: true, logging: false });
      const w = pageW - 2 * margin, h = pageH - 2 * margin;
      const slice = Math.floor(canvas.width * h / w); // canvas pixels per printed page
      for (let y = 0; y < canvas.height; y += slice) {
        const part = document.createElement("canvas");
        part.width = canvas.width; part.height = Math.min(slice, canvas.height - y);
        part.getContext("2d").drawImage(canvas, 0, y, canvas.width, part.height, 0, 0, canvas.width, part.height);
        if (!first) pdf.addPage("a4", land ? "landscape" : "portrait");
        first = false;
        pdf.addImage(part.toDataURL("image/jpeg", 0.92), "JPEG", margin, margin, w, part.height * w / canvas.width);
      }
    }
    return pdf.output("datauristring").split(",")[1];
  } finally { box.remove(); }
}

async function call(body) {
  const user = auth.currentUser;
  if (!user) throw new Error("Sign in to PIMS again.");
  const r = await fetch(FN, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${await user.getIdToken()}` }, body: JSON.stringify(body) });
  const out = await r.json().catch(() => ({ ok: false, error: r.status === 404 ? "Send to DMS is not installed on this site yet." : `Error ${r.status}.` }));
  if (!out.ok) throw Object.assign(new Error(out.error || "DMS did not take it."), { status: r.status });
  return out;
}

/** Its status in DMS ({ received, dmsNo, url, status, nowAt, action, days }), or null if never sent. */
export async function dmsStatus(sourceId) {
  try { return await call({ action: "status", sourceId }); } catch (e) { if (e.status === 404) return null; throw e; }
}

const stripHtml = s => !s ? "" : s.received
  ? `<div class="dms-strip">In DMS: <b>${esc(s.dmsNo)}</b> <span class="badge ${s.status === "Processed" ? "b-ok" : s.status === "Returned" ? "b-bad" : "b-info"}">${esc(s.status)}</span>
      ${s.nowAt ? `<span>Now at <b>${esc(s.nowAt)}</b>${s.action ? ` · ${esc(s.action)}` : ""}${s.days != null ? ` · ${s.days === 0 ? "today" : `${s.days} day${s.days === 1 ? "" : "s"}`}` : ""}</span>` : ""}
      ${s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener">Open in DMS ↗</a>` : ""}</div>`
  : `<div class="dms-strip">Sent to DMS · <span class="badge b-warn">${esc(s.status)}</span></div>`;

/**
 * The Send to DMS button and the status strip of a document.
 * btn: the button; strip: where the status shows; meta: { sourceId, sourceNo, typeCode, typeName, title, refNo,
 * amount, office?, sourceUrl }; form: () => [html, orientation] (as given to Print).
 */
export function mountDms(btn, strip, meta, form) {
  if (!btn) return;
  const show = s => {
    if (strip) strip.innerHTML = stripHtml(s);
    btn.textContent = s ? "Send again to DMS (new version)" : "Send to DMS";
  };
  dmsStatus(meta.sourceId).then(show).catch(() => { /* status unknown: the button still works */ });
  btn.onclick = async () => {
    const again = /again/.test(btn.textContent);
    const ok = await confirmBox({
      title: again ? "Send a new version to DMS?" : "Send to DMS?",
      body: `<b>${esc(meta.sourceNo)}</b> · ${esc(meta.title)}<br>DMS files it with its own DMS No. and QR code, and it waits at your step in DMS to be checked and routed on. ${again ? "This replaces the PDF there with this one (a new version)." : "Sending it again after a correction adds a new version."}`,
      confirmText: "Send",
    });
    if (!ok) return;
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = "Preparing the PDF…";
    try {
      const [html, orientation] = form();
      const pdfBase64 = await formPdf(html, orientation);
      btn.textContent = "Sending…";
      const out = await call({ action: "send", ...meta, fileName: `${String(meta.sourceNo).replace(/[^\w.-]+/g, "-")}.pdf`, pdfBase64 });
      toast(out.newVersionOf ? `Sent to DMS: a new version of ${out.newVersionOf}.` : `Sent to DMS${out.receivedBy ? ` for ${out.receivedBy}` : ""}. It gets its DMS No. when it is received there.`, "ok");
      show(await dmsStatus(meta.sourceId).catch(() => ({ received: false, status: out.status })));
    } catch (e) {
      toast(e.message || String(e), "err");
      btn.textContent = label;
    } finally { btn.disabled = false; }
  };
}
