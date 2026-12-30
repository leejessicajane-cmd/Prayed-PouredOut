// Prayed & Poured Out — the Digital Kit list and the billing calendar,
// shared by create-checkout.js and download.js.

const TZ = "America/Chicago";
const BILL_DAY = 20; // every subscription bills on the 20th

// The $3/month Digital Kit subscription in Stripe (IDs are not secret).
const DIGITAL_LOOKUP_KEY = "digital_kit_monthly";
const DIGITAL_PRODUCT = "prod_Vty4lorhUAmqgz";

// To add a new month: encrypt the PDF into /private (see README) and add a line here.
const KITS = {
  "2026-11": {
    id: "2026-11",
    title: "November 2026 Digital Post Kit — Grace upon Grace",
    file: "PPO-November-2026-Digital-Post-Kit.pdf",
  },
  "2026-12": {
    id: "2026-12",
    title: "December 2026 Digital Post Kit — She Believed",
    file: "PPO-December-2026-Digital-Post-Kit.pdf",
  },
  "2027-01": {
    id: "2027-01",
    title: "January 2027 Digital Post Kit — Richly Dwell",
    file: "PPO-January-2027-Digital-Post-Kit.pdf",
  },
};

// Today's date in Central time, as {y, m, d}
function centralToday(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TZ, year: "numeric", month: "numeric", day: "numeric",
  }).formatToParts(now);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  return { y: get("year"), m: get("month"), d: get("day") };
}

// "2027-02" -> "February 2027"
function kitLabel(id) {
  const [y, m] = id.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}

// The Digital Kit a charge on this date pays for: this month's kit before the 20th,
// next month's kit from the 20th on.
function digitalKitMonth(date = new Date()) {
  const { y, m, d } = centralToday(date);
  const first = new Date(Date.UTC(y, m - 1 + (d >= BILL_DAY ? 1 : 0), 1));
  return first.toISOString().slice(0, 7);
}

const isDigitalPrice = (price) => !!price &&
  (price.lookup_key === DIGITAL_LOOKUP_KEY || (price.product?.id || price.product) === DIGITAL_PRODUCT);

module.exports = {
  TZ, BILL_DAY, DIGITAL_LOOKUP_KEY, KITS, centralToday, kitLabel, digitalKitMonth, isDigitalPrice,
};
