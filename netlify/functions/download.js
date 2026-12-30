// Prayed & Poured Out — delivers Digital Kit downloads.
// Works for Digital Kit subscribers ($3/month) and for everyone who bought the
// November, December or January kit on its own before the subscription started.
// Uses the same STRIPE_SECRET_KEY environment variable as create-checkout.
//
//   GET ?session_id=cs_...           -> the newest kit's PDF (add &check=1 for a JSON status check)
//   GET ?email=you@example.com       -> JSON list of kits paid for with that email
//   GET ?email=...&kit=2026-11       -> the PDF, if that email paid for that kit
//
// Kits are listed in ../lib/kits.js.

const fs = require("fs");
const path = require("path");
const Stripe = require("stripe");
const { TZ, KITS, kitLabel, digitalKitMonth, isDigitalPrice } = require("../lib/kits");
const stripe = Stripe(process.env.STRIPE_SECRET_KEY);

const json = (statusCode, body) => ({
  statusCode,
  headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  body: JSON.stringify(body),
});

// PDFs are stored encrypted (AES-256-GCM: 12-byte IV + 16-byte tag + data) so the public
// GitHub repo never holds a readable copy. Key: Netlify env var KIT_KEY (64 hex chars).
function decrypt(buf) {
  const key = Buffer.from(process.env.KIT_KEY || "", "hex");
  if (key.length !== 32) throw new Error("KIT_KEY is missing or invalid");
  const iv = buf.subarray(0, 12), tag = buf.subarray(12, 28), data = buf.subarray(28);
  const d = require("crypto").createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]);
}

function readKitFile(file) {
  file = file + ".enc";
  const candidates = [
    path.join(process.cwd(), "private", file),
    path.join(__dirname, "private", file),
    path.join(__dirname, "..", "..", "private", file),
    path.join("/var/task/private", file),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return decrypt(fs.readFileSync(p));
  }
  throw new Error(`Kit file not found: ${file}`);
}

function pdfResponse(kit) {
  const data = readKitFile(kit.file);
  return {
    statusCode: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${kit.file}"`,
      "Cache-Control": "private, no-store",
    },
    body: data.toString("base64"),
    isBase64Encoded: true,
  };
}

// "paid" covers normal and $0 checkouts; "no_payment_required" covers free first months
// and cards saved for a first charge on the 20th.
const isComplete = (s) => s.status === "complete" &&
  (s.payment_status === "paid" || s.payment_status === "no_payment_required");

// Earlier kits were sold on their own with a price per month: digital_kit_2026_11 -> "2026-11"
const singleKitId = (price) => {
  const m = /^digital_kit_(\d{4})_(\d{2})$/.exec(price?.lookup_key || "");
  return m && `${m[1]}-${m[2]}`;
};

// Months a Digital Kit subscription has paid for: the one covered at signup, plus one for
// each renewal invoice that was paid. An unpaid renewal doesn't unlock the new kit.
async function subscriptionKitIds(sub) {
  const ids = [];
  const atSignup = sub.metadata?.paid_at_signup || digitalKitMonth(new Date(sub.created * 1000));
  if (atSignup !== "none") ids.push(atSignup);
  for await (const inv of stripe.invoices.list({ subscription: sub.id, status: "paid", limit: 100 })) {
    if (inv.billing_reason !== "subscription_cycle") continue;
    if (!inv.lines.data.some((line) => isDigitalPrice(line.price))) continue;
    ids.push(digitalKitMonth(new Date(inv.created * 1000)));
  }
  return ids;
}

// Everything these completed checkout sessions unlock, newest kit first, plus a message
// when a subscriber's kit isn't ready to download yet.
async function kitsForSessions(sessions) {
  const ids = new Set();
  let message = null;
  for (const s of sessions) {
    const prices = (s.line_items?.data || []).map((li) => li.price);
    prices.map(singleKitId).filter(Boolean).forEach((id) => ids.add(id));
    if (!s.subscription || !prices.some(isDigitalPrice)) continue;

    const sub = await stripe.subscriptions.retrieve(s.subscription);
    const subIds = await subscriptionKitIds(sub);
    subIds.forEach((id) => ids.add(id));
    if (!subIds.length && !sub.cancel_at_period_end && (sub.status === "active" || sub.status === "trialing")) {
      const on = new Date(sub.current_period_end * 1000)
        .toLocaleString("en-US", { month: "long", day: "numeric", timeZone: TZ });
      message = `You're subscribed! Your first Digital Kit is ${sub.metadata.first_kit}. Your card is charged on ${on}, and then you can download it here with your email.`;
    }
  }
  const newestFirst = [...ids].sort().reverse();
  const waiting = newestFirst.find((id) => !KITS[id]);
  if (waiting) message = `Your ${kitLabel(waiting)} Digital Kit is paid for and isn't posted yet. Come back to this page and enter your email to download it.`;
  return { kits: newestFirst.map((id) => KITS[id]).filter(Boolean), message };
}

async function sessionsForEmail(email) {
  const sessions = [];
  for await (const s of stripe.checkout.sessions.list({
    customer_details: { email }, status: "complete", limit: 100,
    expand: ["data.line_items.data.price"],
  })) {
    if (isComplete(s)) sessions.push(s);
  }
  return sessions;
}

const kitList = (kits) => kits.map((k) => ({ id: k.id, title: k.title }));

exports.handler = async (event) => {
  if (event.httpMethod !== "GET") return json(405, { error: "Method not allowed" });
  const q = event.queryStringParameters || {};

  try {
    if (q.session_id) {
      if (!/^cs_(live|test)_[A-Za-z0-9]+$/.test(q.session_id)) return json(400, { error: "That link doesn't look right." });
      const session = await stripe.checkout.sessions.retrieve(q.session_id, { expand: ["line_items.data.price"] });
      const { kits, message } = await kitsForSessions(isComplete(session) ? [session] : []);
      if (!kits.length && !message) return json(402, { error: "We couldn't find a completed purchase for this link." });
      if (q.check) {
        return json(200, {
          ok: true,
          email: session.customer_details?.email || null,
          kits: kitList(kits),
          message,
        });
      }
      if (!kits.length) return json(404, { error: message });
      const kit = kits.find((k) => k.id === q.kit) || kits[0];
      return pdfResponse(kit);
    }

    if (q.email) {
      const email = String(q.email).trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: "Please enter a valid email." });
      const { kits, message } = await kitsForSessions(await sessionsForEmail(email));
      if (!kits.length && !message) {
        return json(404, { error: "We couldn't find a Digital Kit for that email. Try the email on your receipt, or email prayedandpouredout@gmail.com." });
      }
      if (q.kit) {
        const kit = kits.find((k) => k.id === q.kit);
        if (!kit) return json(404, { error: "That kit isn't on this email's purchases." });
        return pdfResponse(kit);
      }
      return json(200, { ok: true, kits: kitList(kits), message });
    }

    return json(400, { error: "Missing session_id or email" });
  } catch (err) {
    console.error(err);
    if (err && err.type === "StripeInvalidRequestError") {
      return json(404, { error: "We couldn't find that purchase." });
    }
    return json(500, { error: "Something went wrong. Please email prayedandpouredout@gmail.com and I'll send your kit." });
  }
};
