# Prayed & Poured Out — checkout page

## Put it on Netlify (about 10 minutes)
1. Create a free GitHub account if you don't have one. Make a new repository and upload everything in this folder (drag the files into "Add file → Upload files").
2. In Netlify: **Add new site → Import an existing project → GitHub** and pick that repository. Leave the build settings as they are and click Deploy.
3. In Netlify: **Site configuration → Environment variables → Add**. Name: `STRIPE_SECRET_KEY`. Value: your **test** secret key from Stripe (Developers → API keys → Secret key, starts with `sk_test_`). Then **Deploys → Trigger deploy**.
   (Netlify's drag-and-drop "Drop" upload can't run the checkout function, which is why this uses GitHub.)

## Test it
Use card `4242 4242 4242 4242`, any future date, any CVC, and an Alabama address.
Check in Stripe → Subscriptions that the next invoice date is the 20th and that sales tax shows on it.

## Before you go live
- Activate your live Stripe account, recreate the same products in live mode **with the same lookup keys**
  (post_kit_monthly, post_paint_monthly, gift_a_year, digital_kit_monthly), and turn on Stripe Tax with your Alabama registration.
- Swap the Netlify variable to your `sk_live_` key and redeploy.
- In `public/index.html`, replace the "Manage or cancel my subscription" link with the live customer portal link (Settings → Billing → Customer portal).

## Digital Kit ($3/month subscription)
- Sold through `create-checkout.js` with the recurring price `digital_kit_monthly`. After checkout, buyers land on `/download.html?session_id={CHECKOUT_SESSION_ID}`.
- A new subscriber pays $3 today for the current month's kit, then $3 on each 20th for the next month's kit. After the 20th they start with next month's kit.
- `OPEN_KIT.through` in `create-checkout.js` is the last day to start with that month's kit (January 10 for January). After it, and on the 18th and 19th of any month (Stripe needs 48 hours' notice), the card is saved and first charged on the 20th.
- `netlify/functions/download.js` unlocks one kit for each month a subscriber has paid for, including free first months from a promotion code. People who bought the November, December or January kit on its own can still download it with their email.
- PDFs live in `/private` **encrypted** (`.pdf.enc`), because this repo is public. The key is the Netlify environment variable `KIT_KEY`.
- **New month, before the 20th:** encrypt the PDF with the same key into `/private`, add it to `KITS` in `netlify/lib/kits.js`, and add its printing directions to `NOTES` in `download.html`. No new Stripe price is needed.
