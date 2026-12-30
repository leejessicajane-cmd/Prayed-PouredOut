// Prayed & Poured Out — creates a Stripe Checkout Session.
// Needs one Netlify environment variable: STRIPE_SECRET_KEY
// (sk_test_... while testing, sk_live_... when you go live).

const Stripe = require("stripe");
const { TZ, BILL_DAY, DIGITAL_LOOKUP_KEY, KITS, centralToday, kitLabel, digitalKitMonth } = require("../lib/kits");
const stripe = Stripe(process.env.STRIPE_SECRET_KEY);

// ---- Settings you may want to change ----
const FOUNDING_DEADLINE = "2026-11-10";    // Post Kit subscribers by this date get the November Post Kit free
// Join-now offer: through this date a new subscriber pays for the current kit today
// (it mails within a week), then the monthly charge starts on the next 20th.
// It ends by itself. For a later month, change all three values.
// "through" is also the last day a new Digital Kit subscriber can start with that month's kit.
const OPEN_KIT = { from: "2026-12-25", through: "2027-01-10", month: "January" };
const PAINT_KIT_LIMIT = 10;                // active subscriptions that include painting supplies
// -----------------------------------------

// Next 20th at 9:00 a.m. Central (15:00 UTC; 10 a.m. during daylight time).
// Returns null if today IS the 20th — then Stripe charges right away and keeps the 20th.
function nextBillingAnchor(now = new Date()) {
  const { y, m, d } = centralToday(now);
  if (d === BILL_DAY) return null;
  let year = y, month = m; // 1-12
  if (d > BILL_DAY) { month += 1; if (month > 12) { month = 1; year += 1; } }
  return Math.floor(Date.UTC(year, month - 1, BILL_DAY, 15, 0, 0) / 1000);
}

// Which month's kit the first one will be (for your packing list).
// The free founding November kit applies to the Post Kit only.
function firstKitMonth(now = new Date(), item = "post_kit") {
  const { y, m, d } = centralToday(now);
  const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  if (item === "post_kit" && iso <= FOUNDING_DEADLINE) {
    return { label: "November 2026 (free founding Post Kit)", founding: true };
  }
  let add = d <= BILL_DAY ? 1 : 2;
  const dt = new Date(Date.UTC(y, m - 1 + add, 1));
  const label = dt.toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
  return { label, founding: false };
}

// The join-now kit if the offer is open today (Central time), otherwise null.
function openKit(now = new Date()) {
  const { y, m, d } = centralToday(now);
  const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return iso >= OPEN_KIT.from && iso <= OPEN_KIT.through ? OPEN_KIT : null;
}

// How a Digital Kit subscription starting now begins.
//   chargeToday: they pay today and can download `kit` right after checkout.
//   otherwise:   the card is saved and first charged on the 20th, for `kit`.
//   anchor:      the next charge on the 20th (null on the 20th itself, when Stripe keeps the day).
function digitalStart(now = new Date()) {
  const anchor = nextBillingAnchor(now);
  const kit = digitalKitMonth(now);
  if (!anchor) return { kit, anchor, chargeToday: true };
  const { y, m, d } = centralToday(now);
  const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const closed = kit === OPEN_KIT.through.slice(0, 7) && iso > OPEN_KIT.through;
  // Stripe needs the delayed charge to be at least 48 hours away, so on the 18th and 19th
  // new subscribers start with the charge on the 20th instead.
  const tooClose = anchor - now.getTime() / 1000 < 49 * 3600;
  if (closed || tooClose) return { kit: digitalKitMonth(new Date(anchor * 1000)), anchor, chargeToday: false };
  return { kit, anchor, chargeToday: true };
}

// Sends test checkouts on a deploy preview back to that preview instead of the live site.
function siteUrl(event) {
  const host = event.headers.host || "";
  if (/^[a-z0-9-]+--[a-z0-9-]+\.netlify\.app$/.test(host)) return `https://${host}`;
  return process.env.URL || `https://${host}`;
}

// One-time copies of the monthly line items, charged today for the current kit.
// keepProduct puts the charge on the real Stripe product, so promotion codes limited
// to that product also apply to it.
async function firstKitItems(lineItems, month, { keepProduct = false } = {}) {
  return Promise.all(lineItems.map(async ({ price }) => {
    const p = await stripe.prices.retrieve(price, { expand: ["product"] });
    return {
      quantity: 1,
      price_data: {
        currency: p.currency,
        unit_amount: p.unit_amount,
        tax_behavior: "exclusive",
        ...(keepProduct ? { product: p.product.id } : {
          product_data: {
            name: `${month} kit today: ${p.product.name.replace(/^The /, "")}`,
            ...(p.product.tax_code ? { tax_code: p.product.tax_code } : {}),
          },
        }),
      },
    };
  }));
}

async function priceId(lookupKey) {
  const res = await stripe.prices.list({ lookup_keys: [lookupKey], active: true, limit: 1 });
  if (!res.data.length) throw new Error(`No active price with lookup key ${lookupKey}`);
  return res.data[0].id;
}

// Counts painting supplies already spoken for. The standalone Paint Kit is no longer sold, but
// anyone still subscribed to it uses a set, so its old price is counted even if it's archived.
async function paintKitsTaken() {
  const prices = await stripe.prices.list({ lookup_keys: ["post_paint_monthly", "paint_kit_monthly"], limit: 100 });
  let count = 0;
  for (const { id: price } of prices.data) {
    for (const status of ["active", "trialing", "past_due"]) {
      for await (const sub of stripe.subscriptions.list({ price, status, limit: 100 })) {
        if (!sub.cancel_at_period_end) count += 1;
      }
    }
  }
  return count;
}

const json = (statusCode, body) => ({
  statusCode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") return json(405, { error: "Method not allowed" });

  let item;
  try {
    ({ item } = JSON.parse(event.body || "{}"));
  } catch {
    return json(400, { error: "Bad request" });
  }

  const site = siteUrl(event);
  const base = {
    // Sales tax is OFF until the Netlify variable TAX_ENABLED is set to "true"
    automatic_tax: { enabled: process.env.TAX_ENABLED === "true" },
    billing_address_collection: "required",
    shipping_address_collection: { allowed_countries: ["US"] },
    phone_number_collection: { enabled: true },
    success_url: `${site}/success.html?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${site}/`,
    allow_promotion_codes: false,
  };

  try {
    let params;

    if (item === "post_kit" || item === "post_paint") {
      if (item === "post_paint" && (await paintKitsTaken()) >= PAINT_KIT_LIMIT) {
        return json(409, { error: "Post + Paint is full right now. Please check back next month!" });
      }
      // Shipping is included in every kit price.
      const lineItems = [{ price: await priceId(`${item}_monthly`), quantity: 1 }];

      const first = firstKitMonth(new Date(), item);
      const anchor = nextBillingAnchor();
      const open = openKit();
      const chargeDate = anchor && new Date(anchor * 1000).toLocaleString("en-US", { month: "long", day: "numeric", timeZone: TZ });
      const subscription_data = {
        metadata: {
          kit: item, delivery: "ship",
          first_kit: first.label, founding_member: String(first.founding),
        },
      };
      if (open) {
        // Stripe can't mix a one-time charge with a no-proration anchor, so the monthly
        // charge waits until the 20th as a trial, and this month's kit is charged today.
        lineItems.push(...(await firstKitItems([...lineItems], open.month)));
        subscription_data.trial_end = anchor;
        subscription_data.metadata.first_kit = `${open.month} (paid at signup, mail within a week), then ${first.label}`;
      } else if (anchor) {
        subscription_data.billing_cycle_anchor = anchor;
        subscription_data.proration_behavior = "none"; // nothing charged today; first charge on the 20th
      }

      params = {
        ...base,
        mode: "subscription",
        line_items: lineItems,
        subscription_data,
        custom_text: {
          submit: {
            message: open
              ? `Today you pay for your ${open.month} kit, mailed within a week. On ${chargeDate} you'll be charged for your ${first.label} kit, then monthly on the ${BILL_DAY}th. Cancel before ${chargeDate} if you only want ${open.month}.`
              : anchor
              ? `Your card is saved today and first charged on the ${BILL_DAY}th. Your first kit: ${first.label}.`
              : `Your first kit: ${first.label}. You'll be billed on the ${BILL_DAY}th each month.`,
          },
        },
      };
    } else if (item === "digital_kit") {
      const lineItems = [{ price: await priceId(DIGITAL_LOOKUP_KEY), quantity: 1 }];
      const { kit, anchor, chargeToday } = digitalStart();
      const label = kitLabel(kit);
      const nextDate = anchor && new Date(anchor * 1000).toLocaleString("en-US", { month: "long", day: "numeric", timeZone: TZ });
      const subscription_data = {
        metadata: {
          kit: "digital_kit", delivery: "download", first_kit: label,
          paid_at_signup: chargeToday ? kit : "none", // download.js reads this
        },
      };
      if (chargeToday && anchor) {
        // Same as the join-now kits above: this kit is charged today, the monthly charge waits until the 20th.
        lineItems.push(...(await firstKitItems([...lineItems], label, { keepProduct: true })));
        subscription_data.trial_end = anchor;
      } else if (anchor) {
        subscription_data.billing_cycle_anchor = anchor;
        subscription_data.proration_behavior = "none";
      }
      const ready = KITS[kit] ? "ready to download right after checkout"
        : centralToday().d >= BILL_DAY ? `ready to download by ${label.split(" ")[0]} 1`
        : "ready to download as soon as it's posted";
      const renews = anchor && kitLabel(digitalKitMonth(new Date(anchor * 1000)));

      // Nothing is mailed, so no shipping address or phone number.
      const { shipping_address_collection, phone_number_collection, ...digitalBase } = base;
      params = {
        ...digitalBase,
        mode: "subscription",
        line_items: lineItems,
        subscription_data,
        allow_promotion_codes: true,
        payment_method_collection: "always", // save a card even when a code makes today free
        success_url: `${site}/download.html?session_id={CHECKOUT_SESSION_ID}`,
        custom_text: {
          submit: {
            message: !chargeToday
              ? `Digital Kit $3/month. Your card is saved today and first charged on ${nextDate} for your ${label} kit, then monthly on the ${BILL_DAY}th. Cancel anytime before the ${BILL_DAY}th.`
              : anchor
              ? `Digital Kit $3/month. Today covers your ${label} kit, ${ready}. On ${nextDate} you'll be charged for your ${renews} kit, then monthly on the ${BILL_DAY}th. Cancel anytime before the ${BILL_DAY}th.`
              : `Digital Kit $3/month. Today covers your ${label} kit, ${ready}. Renews on the ${BILL_DAY}th of each month. Cancel anytime before the ${BILL_DAY}th.`,
          },
        },
      };
    } else if (item === "gift_year") {
      params = {
        ...base,
        mode: "payment",
        line_items: [{ price: await priceId("gift_a_year"), quantity: 1 }],
        custom_fields: [
          { key: "recipient_name", label: { type: "custom", custom: "Gift recipient's name" }, type: "text" },
          {
            key: "gift_message", optional: true,
            label: { type: "custom", custom: "Gift note (optional)" }, type: "text",
            text: { maximum_length: 255 },
          },
        ],
        custom_text: { shipping_address: { message: "Enter the gift recipient's mailing address." } },
        payment_intent_data: { metadata: { item: "gift_a_year" } },
      };
    } else {
      return json(400, { error: "Unknown item" });
    }

    const session = await stripe.checkout.sessions.create(params);
    return json(200, { url: session.url });
  } catch (err) {
    console.error(err);
    return json(500, { error: "Something went wrong starting checkout. Please try again." });
  }
};

// exported for testing
exports._nextBillingAnchor = nextBillingAnchor;
exports._firstKitMonth = firstKitMonth;
exports._openKit = openKit;
exports._digitalStart = digitalStart;
