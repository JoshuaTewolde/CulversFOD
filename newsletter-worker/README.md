# Culver's FOD flavor alerts

Optional email alerts for extension users. A person picks up to **5 flavors** and up to
**3 of their saved locations** on the options page. When one of those flavors is on a
location's calendar in the next 7 days, they get one email about it.

- Runs on **Cloudflare Workers** with a **D1** (SQLite) database and an hourly scheduled run.
- Sends email through **Brevo**'s transactional API.
- No dependencies. Tests use Node's built-in test runner and `node:sqlite`.

## How it works

| Piece | What it does |
| --- | --- |
| `POST /api/subscribe` | Called by the options page. Saves the request as *pending* and emails a confirmation link. The same reply is given whether or not the address is already subscribed. |
| `GET /confirm` | Link in the confirmation email. Turns the pending preferences into live ones. Links expire after 48 hours and only work for the latest request, so nobody can change someone else's alerts without access to their inbox. |
| `GET /unsubscribe` | Link in every alert. Shows a confirm button, so email security scanners that open links don't unsubscribe people. |
| `POST /unsubscribe` | Deletes the subscriber and their alert history. Mail apps' one-click unsubscribe (RFC 8058) also posts here. |
| Hourly run | Refreshes each watched location's flavor calendar from culvers.com once a day, in batches. After 8 a.m. Central, sends each subscriber at most **one email a day** covering everything new. Each flavor date is alerted only once. |

**Staying inside free plans**

- **Brevo free (300 emails/day):** a daily counter stops at `DAILY_EMAIL_LIMIT` (290). The last `CONFIRM_RESERVE` (40) are kept for sign-up confirmations, and alerts that don't fit wait until the next day. Because people only hear from it when a watched flavor shows up, most subscribers get an email a few times a month, not daily.
- **Cloudflare Workers free:** each run fetches at most `FETCH_BATCH` (15) calendar pages and sends at most `EMAIL_BATCH` (20) emails, under the per-run limit of 50 outside requests. Hourly runs cover about 360 locations and 480 emails a day.

**Data kept:** email address, chosen locations and flavors, and which alerts were sent. Unconfirmed sign-ups are deleted after 7 days, records of past alerts are deleted once their date passes, and unsubscribing deletes everything about that person.

## Run the tests

```powershell
cd newsletter-worker
npm test
```

Needs Node 22.13 or later. Nothing is installed or sent.

## Setup (not done yet: each step needs you)

1. **Domain.** Buy or pick a domain to send from (for example `culversfod.com`).
2. **Brevo.** Create a free account, add the domain under *Senders, Domains & Dedicated IPs*, and add the DNS records it gives you (DKIM, DMARC, and the Brevo code). Create an API key under *SMTP & API*.
3. **Cloudflare.** Create a free account, then from this folder:
   ```powershell
   npx wrangler login
   npx wrangler d1 create culversfod-alerts
   ```
   Put the `database_id` it prints into `wrangler.toml`, then create the tables:
   ```powershell
   npx wrangler d1 execute culversfod-alerts --remote --file=schema.sql
   ```
4. **Secrets.** Never put these in a file:
   ```powershell
   npx wrangler secret put TOKEN_SECRET
   ```
   ```powershell
   npx wrangler secret put BREVO_API_KEY
   ```
   `TOKEN_SECRET` is any random string of 32+ characters. Changing it later breaks the unsubscribe links in emails already sent.
5. **Config.** In `wrangler.toml`, set `FROM_EMAIL` to an address on your verified domain. Leave `DRY_RUN = "true"` for the first deploy.
6. **Deploy.** Run `npx wrangler deploy`, then set `PUBLIC_BASE_URL` in `wrangler.toml` to the URL it prints and deploy again.
7. **Try it in dry run.** Set `NEWSLETTER_API_URL` in `../newsletter-config.js` to the same URL, load the unpacked extension, and sign up. With `DRY_RUN` on, emails are only logged (`npx wrangler tail`), so you won't receive the confirmation link.
8. **Go live.** Set `DRY_RUN = "false"`, deploy, and sign up with your own address. Check that the confirmation, an alert and unsubscribe all work.
9. **Publish.** Update the privacy policy (the README has a draft), then publish the extension update.

## Local development

```powershell
npx wrangler dev --test-scheduled
```

Create a `.dev.vars` file (git-ignored) with `TOKEN_SECRET=...` for local runs. Open
`http://localhost:8787/__scheduled` to trigger the hourly job.

## Caveats

- Flavors come from the calendar data embedded in culvers.com restaurant pages, which isn't a published API. If Culver's changes the page, calendar fetches will fail and be logged, and no alerts go out until the parser in `src/lib.js` is updated.
- Flavor matching ignores case, punctuation and trademark symbols, so "Oreo Reeses Cheesecake" matches "OREO® REESE'S Cheesecake". A misspelled custom flavor will never match.
- Dates use US Central time (`TIME_ZONE`), which is right for most locations.
