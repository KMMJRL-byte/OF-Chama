# Family Chama App: Phase 1 (Core)

A phone app (PWA) for the chama's contributions, fines and statements. It runs free on
**GitHub Pages** (the app) and **Supabase** (the shared database and sign-in).

## What Phase 1 does

- **Sign-in by email link.** Only emails on the member list can see anything.
- **Monthly dues:** KES 3,500 is raised for every active member on the 1st and is due by the 15th.
- **Late fines:** KES 500 on the 16th for each contribution not paid in full, charged again each month it stays unpaid.
- **Paste-to-parse (treasurer):** paste one or more Co-op Bank or M-Pesa SMS. The app reads the amount, reference, date, name and phone, and suggests the member.
  - It rejects a reference already on file.
  - It learns names ("JANE W") for next time.
  - SMS that can't be matched yet go to an **Unmatched queue**.
  - Cash deposits can be entered by hand.
- **How payments are applied:** oldest unpaid contributions first, then fines. Anything left over is credit for the coming months.
  - If a payment is recorded late but was paid on time, the fine cancels itself.
- **Statements:** each member sees their own deposits, arrears, fines and payments, and can download them as a CSV (opens in Excel).
- **Officials:** members list and balances, an arrears list, adding and editing members, and opening arrears and manual fines (treasurer).
  - Waiving fines is for the chair and secretary only.
  - Reversing payments is for the treasurer only, with a reason.
  - There is a full change history (audit log).
- **Security:** each member's phone can only fetch that member's records. Money can only change through the checked actions in `schema.sql`, and nothing is deleted: mistakes are reversed with a reason.

**Not in Phase 1 yet:** loans and guarantors, the quarterly withdrawal, deposit-slip photos, and push reminders.

## Try it first (no setup)

Open `index.html` through any local web server with `?demo` added to the address. For example, on the laptop, in this folder:

```
python -m http.server 8000
```

then open `http://localhost:8000/?demo`. Add `&role=member`, `&role=chair` or `&role=treasurer` to see each person's view.

## Set it up (about 30 minutes, once)

### 1. Create the database (Supabase, free)
1. Sign up at supabase.com and create a **New project**. Pick the region nearest Kenya and save the database password somewhere safe.
2. Open **SQL Editor → New query**. Paste in all of `supabase/schema.sql` and click **Run**.
3. Go to **Database → Extensions**, search for `pg_cron` and enable it. Then run `supabase/cron.sql` in the SQL Editor.
   - This is the daily job that raises dues and charges fines just after midnight, Kenya time.
4. Edit `supabase/seed-example.sql` with your real officials and members:
   - name, phone in the form 2547XXXXXXXX, email and role;
   - `start_month` = the go-live month.

   Then run it.

### 2. Connect sign-in
1. **Authentication → URL Configuration:** set **Site URL** to your GitHub Pages address from step 3, for example `https://yourname.github.io/family-chama/`, and add the same address under **Redirect URLs**.
2. Supabase's built-in email service only sends a few emails an hour, which is enough to test.
   - For 20+ members, connect a free email sender under **Authentication → Emails → SMTP Settings**. Brevo and Resend both have free tiers.
   - Members only need the link once per phone, because the app keeps them signed in.

### 3. Put the app online (GitHub Pages, free)
1. Go to **Project Settings → API** in Supabase. Copy the **Project URL** and the **anon / publishable** key into `js/config.js`.
   - This key is meant to be public. The access rules in the database protect the data.
2. In GitHub Desktop, add this folder as a new repository and publish it.
   - On a free GitHub plan the repository must be **public** for Pages. That's fine: the code holds no member data.
3. On github.com, open the repository's **Settings → Pages**. Under **Build and deployment** choose **Deploy from a branch**, then `main` and `/ (root)`, and click Save. The address appears after a minute.

### 4. Install on phones
Open the address on each phone:
- **iPhone:** Safari → Share → **Add to Home Screen**.
- **Android:** Chrome → ⋮ → **Install app**.

Each member signs in with their email.

## Going live

1. Agree each member's position on the go-live date.
2. Enter deposits so far in each member's **Deposits before the app** field.
3. Enter any unpaid contributions or fines from before go-live with **Add a charge** on that member's statement.
4. From then on, the treasurer pastes every SMS as money arrives.
5. Run the app alongside the current records for one month. Check that its totals match the Co-op Bank statement before switching over.

## Changing the rules

Edit the one row in **Table Editor → settings** (contribution, due day, fine, whether the fine repeats). New months use the new values.

## Files

| File | What it is |
| --- | --- |
| `index.html`, `styles.css` | The app's page and look |
| `js/app.js` | Screens |
| `js/api.js` | Talks to Supabase (and the demo data) |
| `js/parser.js` | Reads M-Pesa and bank SMS |
| `js/config.js` | Your Supabase address and key |
| `sw.js`, `manifest.webmanifest`, `icons/` | What makes it installable and work offline |
| `supabase/schema.sql` | Tables, rules, access control, audit log |
| `supabase/cron.sql` | The daily job |
| `supabase/seed-example.sql` | Example of adding members |
| `tests/parser.test.mjs` | Parser tests: `node tests/parser.test.mjs` |

## Improving the SMS reader

The sample SMS in `tests/parser.test.mjs` are illustrative. Before go-live, collect 10 to 20 real alerts from the chama account and members' M-Pesa messages, mask the names and numbers, and add them as tests. If one doesn't read correctly, adjust `js/parser.js` until all the tests pass.
