import { createHmac } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { firebaseConfig } from "../../public/js/firebase-config.js";

// Send to DMS (the DMS of the Municipal Government of Candoni): the printed form of a PIM document goes to
// DMS, which gives it a DMS No. and QR code and starts its route at the sender's step. The browser sends
// the PDF here with the user's PIM sign-in; this function checks it is an active PIM user, then signs the
// request with PIM's own secret (never in the browser) and forwards it to DMS. Also asks DMS for its
// status (where it is now). Set in Netlify → Site configuration → Environment variables:
//   DMS_INTAKE_SECRET  the PIMS secret, the same as DMS_INTAKE_PIMS_SECRET in DMS (never in the code)
//   DMS_INTAKE_URL     optional; https://dms.mgocandoni.com/.netlify/functions/intake by default
// DMS's side: docs/INTAKE.md in the DMS repository.

const PROJECT = firebaseConfig.projectId;
const KEYS = createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));
const FS = `https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents`;
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// The signed-in PIM user (their Firebase ID token), active, with their PIM account (office, name).
async function pimUser(req) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  try {
    const { payload } = await jwtVerify(token, KEYS, { issuer: `https://securetoken.google.com/${PROJECT}`, audience: PROJECT });
    const r = await fetch(`${FS}/users/${payload.sub}`, { headers: { authorization: `Bearer ${token}` } });
    if (!r.ok) return null;
    const f = (await r.json()).fields || {};
    const s = (k) => f[k]?.stringValue || "";
    if (s("status") !== "active") return null;
    return { uid: payload.sub, email: String(payload.email || s("email")).toLowerCase(), name: s("name"), office: s("office") };
  } catch { return null; }
}

export default async (req) => {
  if (req.method !== "POST") return json(405, { ok: false, error: "Use POST." });
  const secret = process.env.DMS_INTAKE_SECRET || "";
  if (secret.length < 32) return json(503, { ok: false, error: "Send to DMS is not set up yet: its secret is missing in PIM's Netlify settings." });
  const user = await pimUser(req);
  if (!user) return json(401, { ok: false, error: "Sign in to PIM again." });
  let input;
  try { input = await req.json(); } catch { return json(400, { ok: false, error: "The request is not JSON." }); }

  // Who made it is the signed-in user (not what the browser says); their office unless the form names one.
  const body = input.action === "status"
    ? { action: "status", sourceId: String(input.sourceId || "") }
    : { ...input, action: "send", preparedByEmail: user.email, preparedByName: user.name || input.preparedByName || "", office: input.office || user.office };
  const raw = JSON.stringify(body);
  const ts = String(Date.now());
  const sig = createHmac("sha256", secret).update(`${ts}.${raw}`).digest("hex");
  try {
    const r = await fetch(process.env.DMS_INTAKE_URL || "https://dms.mgocandoni.com/.netlify/functions/intake", {
      method: "POST", headers: { "content-type": "application/json", "x-dms-app": "pims", "x-dms-timestamp": ts, "x-dms-signature": sig }, body: raw,
    });
    const out = await r.json().catch(() => ({ ok: false, error: `DMS answered ${r.status}.` }));
    return json(r.status, out);
  } catch {
    return json(502, { ok: false, error: "DMS could not be reached. Try again in a moment." });
  }
};
