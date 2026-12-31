# Kenzol - Shipping Tracking

Shipment register, Bill of Lading tracking, reminders and document scanning for the Kenzol team. The website runs on Cloudflare; the document scanner and scanned documents live on Google Cloud.

- `worker/index.ts`: Cloudflare Worker serving the `/api/*` endpoints and the built frontend.
- `frontend/`: React/Vite app (built into `frontend/dist`, served by the Worker).
- D1 database `kenzol`: the shipment register and app data (`schema.sql`). Each workbook row is stored as JSON keyed by its Excel header.
- `shared/dates.mjs`: date parsing used by the Worker and the scripts. Register dates are stored as `YYYY-MM-DD`.
- `scanner/`: Python service (Docling OCR) that reads customs declarations; runs on Google Cloud Run.
- Tracking data comes from the SafeCube/Sinay Container Tracking API.
- `docs/Kenzol-Website-Guide.docx`: the step-by-step guide for employees, with annotated screenshots (see [Employee guide](#employee-guide)).

## What the app does

| Page | What it is for |
|---|---|
| Sign-in | Everyone signs in. Animated harbour scene; the card shakes on a wrong password. |
| Dashboard | Every register row with quick filters (arriving in 15 days, refunds due, telex pending). Click a row to update cheque amount, cheque issue date, telex, payment and refund status. |
| Track shipment | Live carrier tracking by BL, plus Export / Import / Local views. Clicking the logo always opens this page. |
| Shipping agents | Every shipment of one agent. Admins can add, edit and delete agents from the buttons at the top. |
| Register | Full table, **date-wise by default** (Order menu: Date newest/oldest first, or recently added; rows from a BL sync with no Date yet are placed by their ETD), a filter under every column (dropdowns for short lists, text for the rest), sorting by any heading (click again to reverse), a column picker (Standard / All; columns and order remembered per browser), a row panel with every field and ↑/↓ navigation, Add entry, Sync by BL **or container number**, .xlsx download, cheque total of the rows shown. The Dashboard lists rows date-wise too. |
| Scan document | Upload a declaration, or **Enter manually** to type the same columns by hand; review the values next to the register row with that Exit No; save. **Documents** tab: every scanned file, filed by month. |
| Notification history | Every reminder, in two sections, with read / dismissed / resolved state per person. |
| Admin | Users, Agent Master (merge spellings), Activity log, Deleted rows (restore). |

**Reminders** (bell in the top bar, in two sections; no pop-up):

- **Shipping & ETA**: from 15 days before a BL's vessel ETA (and after it) until payment is marked received.
- **Cheque refunds**: from **30 days after the cheque is issued** until the refund is marked received. A cheque is valid for **45 days**, so the reminder shows the expiry and turns orange within 3 days of it. The issue date is the row's `CHEQUE DATE` (read by the scanner or typed in); until a row has one, the declaration `Date` stands in and the reminder says "(declaration date)".

Read and dismissed apply only to the person; "received" applies to everyone and can be undone from the history. Pages refresh by themselves within about 15 seconds when anyone saves.

The UI is checked at phone width (390 px): panels that hang off a button span the screen, wide tables scroll inside their box, and nothing scrolls the page sideways. Loading states use small SVG/CSS animations (a ship sailing between ports; a document under a scanning beam beside an oil can and gears) that hold still for `prefers-reduced-motion`.

## Settings and secrets

Secrets live in Cloudflare (`npx wrangler secret put NAME`), never in the frontend. For local runs put the same names in a root `.env` (git-ignored).

| Name | Kind | Purpose |
|---|---|---|
| `SAFECUBE_API` | secret | SafeCube/Sinay tracking API key. |
| `MCL_SCAC` | secret, optional | Verified provider sealine code for MCL. |
| `BOOTSTRAP_ADMIN_PASSWORD` | secret, temporary | Creates the first admin (see below); delete it afterwards. |
| `SCANNER_URL` | secret | The scanner service, e.g. `https://kenzol-scanner-745294756799.me-central1.run.app` (locally `http://127.0.0.1:8000`). |
| `SCANNER_API_KEY` | secret | Shared key the Worker sends to the scanner (`x-scanner-key`). |
| `GCS_SIGNER_KEY` | secret | JSON key of the read-only `kenzol-docs-viewer` service account; signs links to open scanned documents. |
| `APP_TIMEZONE` | var | `Asia/Dubai`: what "today" means for reminders. |
| `PASSWORD_ITERATIONS` | var | Password hashing cost; 10,000 fits the free Workers plan. |
| `DOCUMENTS_BUCKET` | var | `kenzol-documents-745294756799`, the bucket scanned documents are kept in. |

Check what is set with `npx wrangler secret list`. In `.env`, each name should appear once (a second `SCANNER_API_KEY` line where `SCANNER_URL` was meant is an easy slip).

## Users and roles

Everyone signs in. Each person is either an admin or a member of one or more teams, ticked on **Admin → Users**:

| Team | Does |
|---|---|
| Customs | The shipment side, the software's original pages: dashboard, tracking, register, scanned declarations, Shipping agents, cheque refunds and arrival reminders. Uploads each order's export declarations from its EST number |
| Sales | Raises the EST number (starts the order) |
| Purchase | Raises the PO with the PM expected date, then enters the PM received date |
| Production | Expected, then actual production date |
| Dispatch | Expected, then actual loading date, then the PL number |
| Accounts | Invoice number, then payment **Received** or **Pending** (the `INVOICE PAYMENT` column; `PAYMENT STATUS` stays the shipping line's payment) |

Only Customs (and admins) can open the shipment pages and their APIs (`requireCustoms` in [worker/index.ts](worker/index.ts)); the other teams see **Orders** and the notification history. Everyone sees the **Order status** tab, one line per order with every team's dates and numbers from the EST to the payment.

An order goes through these steps strictly in that order: the **Orders** page shows each person the orders waiting for their team, and the server refuses a step whose earlier steps are not done, or a step entered by another team ([worker/index.ts](worker/index.ts), `ORDER_STEPS`). Payment **Pending** keeps the order waiting for Accounts until it is **Received**. The values are columns of the order's register row. Only orders raised on the Orders page follow the steps; older rows with an EST number do not. One EST has at most one order, but any number of shipments: several register rows (and their scanned documents) can carry the same EST. Sales sets the EST on an order; Customs may also enter it on a shipment's row. The Documents page finds a document by the EST or cheque number of its row, and typing a cheque number in the Dashboard search shows the ID (Exit No) it belongs to. Only Purchase can change a PM ordered date.

**Delay reasons.** A PM received after its PO's expected date, or production done after its expected date, needs a reason before it saves: the field appears on the Orders page as soon as the date is late, and the server refuses a late date without one. They are the register columns PM DELAY REASON (first PO) and PRODUCTION DELAY REASON, and `order_pos.delay_reason` for further POs.

**Several POs per EST.** After the first PO, Purchase can click **Add PO** to raise another, each with its own PM expected date and then PM received date. The first PO's dates are the order row's PM EXPECTED / PM RECEIVED DATE; further POs are in the `order_pos` table (so only the first is in the register and its Excel download). Production is told each PO's expected date, and can plan production once every PO's PM is received. A PO whose PM has not arrived can be removed.

**Several dispatches per EST.** An order can be loaded in two or three goes. Once production is done and the first dispatch has its expected loading date, Dispatch clicks **Add another dispatch** and enters the next one's expected loading date. Each dispatch is a register row with the order's EST (the order's own row is the first; `orders.parent` links the others to it) and has its own loading dates, PL number, export declaration, invoice number and payment. The order is complete once every dispatch's payment is **Received**.

**Export declarations.** Once a dispatch's loading is done, Customs is notified to upload its export declaration. **Upload export declaration** on that dispatch opens the scan page with the EST filled in, and the declaration is saved on that dispatch's row. Any further declaration under the same EST becomes a new register row, and the order lists them all under **Export declarations**.

**Change EST, hold, cancel.** Sales has three buttons on an order. **Change EST** corrects the EST number on the order's row and on every register row with the old EST (its dispatches and export declarations), refused if another open order has the new one (`POST /api/orders/est`). **Cancel order** keeps the order on record but stops all steps and notifications; its EST may be raised again, and **Reopen order** brings it back unless another order has taken the EST (`POST /api/orders/cancel`).

**On hold.** Sales can put an order on hold (with an optional reason) and take it off hold. While it is on hold no team can enter a step or add a dispatch, and nobody is notified about it (`POST /api/orders/hold`).

Each hand-off notifies the next team in the bell's **Orders** tab (Purchase when the EST is raised, Production once the PM is received, Dispatch once production is done, Customs once loading is done, Accounts once the PL number is in), and Production is also told the PM expected date as soon as the PO is raised. A notification clears when its step is entered; order notifications go only to members of that team, not to admins outside it. Arrival and refund reminders go to Customs ([worker/index.ts](worker/index.ts), `orderNotifications`, `forUser`).

Admins can do everything: every team's steps, delete and restore rows, manage users (including renaming the name shown, `POST /api/users/update {id, displayName}`) and the Agent Master list, and read the activity log. A person can be in several teams.

The first admin comes from a secret:

```powershell
npx wrangler secret put BOOTSTRAP_ADMIN_PASSWORD   # at least 10 characters
npm run db:schema                                  # creates the tables; safe to re-run
```

Sign in as `admin` with that password and choose a new one when asked. The secret only works while no users exist, so delete it afterwards with `npx wrangler secret delete BOOTSTRAP_ADMIN_PASSWORD`.

## Local development

```powershell
npm install
npm run dev                 # Worker + local D1 on http://127.0.0.1:8787
cd frontend; npm run dev    # optional: Vite with hot reload, proxies /api to 8787
```

`wrangler dev` uses a local copy of D1, which starts empty. Load data with
`npx wrangler d1 execute kenzol --local --file=schema.sql` and then a seed file.

If wrangler says the compatibility date is newer than its runtime, add `--compatibility-date=2026-05-01` for local runs. After `npm run build`, restart `wrangler dev`: a running one keeps serving the previous build's file list and answers 404 for the new files.

## Deploy

```powershell
npm run db:schema   # only when schema.sql gained tables; it never drops or changes existing ones
# a change to an existing table comes as a file in migrations/: run each new one once, before deploying
#   npx wrangler d1 execute kenzol --remote --file=migrations/2026-12-05-order-teams.sql
#   npx wrangler d1 execute kenzol --remote --file=migrations/2026-12-28-dispatches-hold.sql
#   npx wrangler d1 execute kenzol --remote --file=migrations/2026-12-31-order-cancel.sql
#   npx wrangler d1 execute kenzol --remote --file=migrations/2026-12-31-order-pos.sql
#   npx wrangler d1 execute kenzol --remote --file=migrations/2027-01-01-delay-reasons.sql
npm run build       # builds frontend/dist
npm run deploy      # wrangler deploy
```

The scanner deploys separately (see [Hosting the scanner](#hosting-the-scanner-on-google-cloud-run)).

## Register data

- `node scripts/import-xlsx.mjs backend/data/customs_exit_with_est.xlsx seed.sql` builds a fresh seed from the workbook.
  **The seed wipes the tables**, including edits made in the app (cheque amounts and issue dates, telex and payment status).
- `scripts/fix-dates.mjs` repairs date cells in the live database in place, without losing app edits (usage at the top of the file).
- Keep `backend/data/` out of git (it holds the workbook and database backups).
- `HIDE_BEFORE` in `wrangler.jsonc` (now `2026-03-01`) hides older rows from every page and the download. They stay in the
  database and the nightly backups, and duplicate checks and BL syncs still see them. A row's date is its Date, or its vessel ETD
  until it has one. Change or remove the line and deploy to show them again.
- Deleting a row moves it to `deleted_rows`, so an admin can restore it. Row 445 (an exact copy of row 443, Exit 1-1-55-7-26-4214) was removed this way in November 2026. Ten other Exit Nos appear on more than one row but differ in other columns, so they were left for review.

## Document scanning

`scanner/` reads scanned customs declarations and deposit receipts with [Docling](https://github.com/docling-project/docling) and maps them onto the register's columns, including the cheque number, amount and **cheque date** from the deposit block. Docling needs Python and about 2 GB of models, so it runs as its own service instead of in the Worker.

```powershell
python -m venv scanner\.venv
scanner\.venv\Scripts\pip install -r scanner\requirements.txt

# Command line: reads input/ and writes .md, .txt and .json to output/ (both git-ignored)
scanner\.venv\Scripts\python scanner\scan.py input\

# Service for the website's "Scan document" page
$env:SCANNER_API_KEY = "<long random value>"
scanner\.venv\Scripts\python -m uvicorn app:app --app-dir scanner --port 8000
```

What the scanner does when the OCR is imperfect (each case leaves a note beside the value for the reviewer):

- **Garbled DEC DATE label** ("D�C DATE"): the date beside DEC NO. is used; if the date itself is unreadable, the cheque date stands in.
- **MARKS & NUMBERS label overwritten** by its own value: containers are taken from anywhere on the declaration page. A container whose check digit fails is corrected only when a lookalike-letter fix (SOBU → SUDU) matches the owner code of another container on the same form; otherwise it is flagged.
- **Cheque number missing**: it is printed only on the deposit receipt, so a declaration scanned without its receipt page has none. A receipt for a different declaration (its "Transit/NNNN" does not match the Exit No) is flagged.
- **Not a declaration** (none of the form's labels): nothing is read and the file is not kept in the bucket.
- **Garbled EXIT PORT label** ("EXIT POAT"): the box written "<place>/U.A.E." in the lower half of the form is used.
- **Truck exports** ("VEH NO: 18627-DXB" under MARKS & NUMBERS): the vehicle registration goes in Container No as `VEHICLE NO. 18627 DXB`, as the register has always recorded trucks; NO. OF CONTAINERS stays blank.
- **Voyage by container**: on the review screen, *Look up voyage of …* asks the tracking provider about the first container and fills the BL (when the carrier reports one), shipping line, ETD and ETA that are still blank, and shows the vessel name.

Nothing is saved until someone reviews the values. Where a document goes:

1. The register row with the same Exit No (spaces and leading zeros ignored).
2. Otherwise a row with no Exit No yet that holds the same containers (such as one added by a BL sync); the Exit No is filled in.
3. Otherwise a new row.

Values already in the row are only replaced if the reviewer ticks them. Several exits often share one booking's containers: when another row dated within 60 days (its `Date`, or its ETD) has the same containers and a BL, the reviewer can take its BL number, shipping line, ETD and ETA for any of those the row is missing, so the exit is tracked and reminded with its voyage. The 60-day window keeps reused containers from linking old bookings. If the register changes between scan and save, saving is refused and the document has to be scanned again.

### Hosting the scanner on Google Cloud Run

The scanner runs as the Cloud Run service `kenzol-scanner` in project `project-410827a6-10a5-4b76-91a` ("My First Project"), region **me-central1** (Doha, closest to Dubai and Sharjah). Cloud Run builds [scanner/Dockerfile](scanner/Dockerfile) (CPU-only PyTorch, models downloaded at build time), scales to zero when idle, and bills only while a scan runs. It needs an **open** billing account.

```powershell
$PROJECT = "project-410827a6-10a5-4b76-91a"
$REGION  = "me-central1"
gcloud config set project $PROJECT
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com

# The key the Worker sends, kept in Secret Manager (one time)
$bytes = New-Object byte[] 36; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
$KEY = [Convert]::ToBase64String($bytes) -replace '[+/=]', 'x'
$KEY | gcloud secrets create scanner-api-key --data-file=- --replication-policy=user-managed --locations=$REGION
$SA = "$(gcloud projects describe $PROJECT --format='value(projectNumber)')-compute@developer.gserviceaccount.com"
gcloud secrets add-iam-policy-binding scanner-api-key --member="serviceAccount:$SA" --role=roles/secretmanager.secretAccessor
gcloud projects add-iam-policy-binding $PROJECT --member="serviceAccount:$SA" --role=roles/cloudbuild.builds.builder --condition=None

# Build and deploy (about 15 minutes); run again to deploy code changes
gcloud run deploy kenzol-scanner --source scanner --region $REGION `
  --memory 4Gi --cpu 2 --cpu-boost --concurrency 4 --min-instances 0 --max-instances 1 --timeout 900 `
  --update-secrets SCANNER_API_KEY=scanner-api-key:latest --update-env-vars DOCUMENTS_BUCKET=kenzol-documents-745294756799 `
  --allow-unauthenticated
```

- `--allow-unauthenticated` only opens the URL; every scan still needs the `x-scanner-key` header. `--max-instances 1` caps the cost. Use `--update-secrets`, not `--set-secrets`: the service also has the backup's `CF_API_TOKEN` secret, which `--set-secrets` would remove.
- The service URL answers `/health` with `{"status":"ok"}`. Point the Worker at it: `npx wrangler secret put SCANNER_URL` (the URL) and `gcloud secrets versions access latest --secret scanner-api-key --project $PROJECT | npx wrangler secret put SCANNER_API_KEY`.
- A deploy is live only when it prints `Service [...] revision [...] has been deployed`. Until then scans go to the previous revision; check with `gcloud run revisions list --service kenzol-scanner --region me-central1`.
- After a quiet spell the service scales to zero, and a new instance takes about a minute to start (it loads the models and runs one warm-up conversion before it opens its port, so the first scan is not slower than the rest). A scan sent straight to a sleeping scanner used to run past the time Cloudflare keeps a request open, so it failed and only a second attempt worked. The Scan page now wakes the scanner when it opens (`GET /api/scan/ready`, which waits on the scanner's `/health`) and, if it is still starting when a file is chosen, shows "Starting the scanner…" and uploads once it answers. Setting `--min-instances 1` removes the wait altogether, at the cost of keeping one instance running all the time.
- Costs: Cloud Run normally stays within the free tier; the ~3–4 GB image in Artifact Registry is roughly $0.30 a month; document storage in me-central1 is about $0.02–0.03 per GB a month.

### Second reading with Gemini

Values printed over their blue form labels can defeat the local OCR. The scanner therefore also sends each upload to Gemini (`gemini-3.5-flash` on Vertex AI, see [scanner/gemini.py](scanner/gemini.py)), which reads the page image itself. Gemini runs while the local OCR does, so it adds no waiting. Its answer is used only for columns the scanner left blank or flagged for checking: where the two agree, the note says so; where they differ, Gemini's value is shown and stays flagged. A column the scanner read confidently is never changed. Measure any change with `scanner/evaluate.py`.

The uploaded pages go to Google (Vertex AI does not train on them). The model is not offered in me-central1, so the scanner calls it at the `global` location. One-time setup:

```powershell
gcloud services enable aiplatform.googleapis.com --project $PROJECT
gcloud projects add-iam-policy-binding $PROJECT --member="serviceAccount:$SA" --role=roles/aiplatform.user --condition=None
```

- Settings (environment variables on the service): `GEMINI_MODEL` (default `gemini-3.5-flash`), `GEMINI_THINKING` (default `low`), `GEMINI_LOCATION` (default `global`), `GEMINI_PROJECT` (default: the service's own project), `GEMINI_DISABLED=1` to turn the second reading off.
- If Gemini is slow, unreachable or not permitted, the scan still completes with the scanner's own readings.
- Running the scanner locally, it uses Application Default Credentials (`gcloud auth application-default login`), or failing those the signed-in gcloud user.
- Cost: about 1,700 input and 1,700 output tokens per document, a fraction of a US cent each.

### Scanned documents

Each document that scans successfully is kept in the private bucket `gs://kenzol-documents-745294756799` (me-central1, uniform access, public access prevented), named `scans/<sha256><ext>` so a repeat scan is stored once. The scanner writes with its Cloud Run identity; a storage failure never fails the scan. The `documents` table lists each file (name, who scanned it and when, pages, size, Exit No, and the row once saved), and **Scan document → Documents** shows them in month folders plus "Not saved to the register".

The website opens files with ten-minute V4 signed links (the browser fetches straight from Cloud Storage), signed with the key of a read-only service account. One-time setup:

```powershell
$P = "project-410827a6-10a5-4b76-91a"
gcloud iam service-accounts create kenzol-docs-viewer --project $P --display-name "Kenzol website: view scanned documents"
gcloud storage buckets add-iam-policy-binding gs://kenzol-documents-745294756799 `
  --member "serviceAccount:kenzol-docs-viewer@$P.iam.gserviceaccount.com" --role roles/storage.objectViewer
gcloud iam service-accounts keys create docs-viewer-key.json --iam-account "kenzol-docs-viewer@$P.iam.gserviceaccount.com"
Get-Content docs-viewer-key.json -Raw | npx wrangler secret put GCS_SIGNER_KEY
Remove-Item docs-viewer-key.json
```

Until `GCS_SIGNER_KEY` is set the list still fills, but the Open and Download buttons stay hidden. `*-key.json` is git-ignored in case a key file is left behind.

## Backups

| Layer | What it covers | How long |
|---|---|---|
| Cloudflare D1 Time Travel | Every change, restorable to any minute | 7 days (30 on a paid plan) |
| Nightly SQL export | The whole database (all tables) as `gs://kenzol-documents-745294756799/backups/kenzol-YYYY-MM-DD.sql` | 90 days (bucket lifecycle rule on `backups/` only) |
| Deleted rows / Activity log | Single rows deleted in the app; every change with old and new values | Kept |
| Scanned documents | Bucket soft delete | 7 days after deletion |

The nightly export runs at 02:00 Dubai time: a Worker cron (`triggers.crons` in `wrangler.jsonc`) calls the scanner's `POST /backup`, which asks Cloudflare's D1 export API for a full SQL dump and stores it in the bucket ([scanner/backup.py](scanner/backup.py)). The Worker only starts it, so the free plan's CPU limit does not apply. A same-day rerun replaces that day's file. An export briefly blocks other database requests, which is why it runs at night.

One-time setup (already done for this project except where noted):

```powershell
$P = "project-410827a6-10a5-4b76-91a"
# 1. In the Cloudflare dashboard: My Profile -> API Tokens -> Create token -> Custom token,
#    permission Account / D1 / Edit, account "Aishwaryasingh1205@gmail.com's Account". Then store it:
$t = Read-Host "Cloudflare D1 token" -AsSecureString
$f = New-TemporaryFile
[IO.File]::WriteAllText($f, [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($t)))
gcloud secrets create cloudflare-d1-token --data-file=$f --replication-policy=user-managed --locations=me-central1 --project $P
Remove-Item $f   # PtrToStringBSTR, not PtrToStringAuto: in Windows PowerShell the latter returns only the first character
# 2. Let the scanner read it, and give the scanner the database coordinates
gcloud secrets add-iam-policy-binding cloudflare-d1-token --project $P --member="serviceAccount:745294756799-compute@developer.gserviceaccount.com" --role=roles/secretmanager.secretAccessor
gcloud run services update kenzol-scanner --region me-central1 --project $P `
  --update-secrets CF_API_TOKEN=cloudflare-d1-token:latest `
  --update-env-vars "CF_ACCOUNT_ID=f5d31f3517bd1b9ff82a6280f0427ab4" --update-env-vars "CF_D1_DATABASE_ID=b43d75cc-f9e7-43f0-9623-d73d91d5abd5"   # one flag each: PowerShell splits a comma list
```

Run a backup by hand, and list them:

```powershell
$KEY = gcloud secrets versions access latest --secret scanner-api-key --project project-410827a6-10a5-4b76-91a
Invoke-RestMethod -Method Post -Uri https://kenzol-scanner-745294756799.me-central1.run.app/backup -Headers @{ "x-scanner-key" = $KEY } -ContentType "application/json" -Body "{}"
gcloud storage ls -l gs://kenzol-documents-745294756799/backups/
```

Restoring:

- **Within 7 days:** `npx wrangler d1 time-travel restore kenzol --timestamp=2026-11-15T10:00:00Z` (or `--bookmark=...`; `npx wrangler d1 time-travel info kenzol` shows the current one). This replaces the live database.
- **From a nightly file:** download it (`gcloud storage cp gs://kenzol-documents-745294756799/backups/kenzol-2026-11-15.sql .`), load it into a **new, empty** database (`npx wrangler d1 create kenzol-restore`, then `npx wrangler d1 execute kenzol-restore --remote --file=kenzol-2026-11-15.sql`), check it, then point `database_id` in `wrangler.jsonc` at it and deploy. The file creates every table, so it does not load into a database that already has them.

## Employee guide

[docs/Kenzol-Website-Guide.docx](docs/Kenzol-Website-Guide.docx) explains every page in plain language, with screenshots carrying numbered orange markers and a matching legend under each picture. To refresh it after UI changes, [docs/guide-tools/](docs/guide-tools/) holds the scripts that made it:

1. Run the site locally with data (`wrangler dev`, signed in once to get a session cookie; scanning shots also need `SCANNER_URL` and `SCANNER_API_KEY`).
2. `node --experimental-websocket shoot.mjs <outdir> <session cookie> <path to scenarios.mjs>` drives headless Chrome through [scenarios.mjs](docs/guide-tools/scenarios.mjs) and records where each marked element is. `ONLY=name1,name2` retakes single shots.
3. `python annotate.py <outdir>` draws the markers into `<outdir>/annotated/*.jpg`; then save their sizes as `sizes.json` in that folder (`{name: [width, height]}`).
4. In a folder with `npm install docx@9.5.1`: `node build.js <annotated dir> docs/brand/kenzol-logo-tagline.png <out.docx>`. Open it in Word once to refresh the table of contents.

The screenshots show real register data, so keep the guide internal.

## API

```http
POST /api/auth/login                         # {"username": "...", "password": "..."}; every route but this and health needs a session
POST /api/auth/logout
POST /api/auth/password                      # {"currentPassword": "...", "newPassword": "..."}
GET  /api/health
GET  /api/carriers
GET  /api/track?bl_number=...&carrier=...    # carrier optional: MSC, Hapag-Lloyd, CMA CGM, Maersk, MCL
GET  /api/sealines                           # provider's official sealine codes
GET  /api/shipments                          # dashboard rows, incl. chequeIssued, refundRemindOn, chequeExpiresOn
POST /api/shipments/update                   # {"row": 457, "fields": {"telexStatus": "Released"}}
GET  /api/notifications                      # open reminders: arrivals within 15 days; cheque refunds from 30 days after issue
GET  /api/notifications/history
POST /api/notifications/state                # {"ids": ["..."], "read": false} or {"ids": ["..."], "dismissed": false}
GET  /api/excel[?view=all]                   # raw register; view=all also lists app columns not yet in any row
GET  /api/excel/download[?format=csv]        # .xlsx (dates as real dd/mm/yyyy cells) or CSV
POST /api/update-excel?bl_number=...         # sync carrier data into the register
POST /api/register/create                    # {"values": {...}, "allowDuplicate": false}
POST /api/register/update                    # {"row": 12, "values": {...}, "original": {...}, "allowDuplicate": false}
GET  /api/register/row?row=12
GET  /api/sync                               # version that changes whenever the register changes
GET  /api/agents
POST /api/scan                               # multipart "file": OCR + the matching row; records the stored document; writes nothing to the register
POST /api/scan/save                          # {"exitNo", "values", "containers", "date", "expectRow", "copyFrom", "documentId"}
GET  /api/documents                          # scanned documents, newest first
GET  /api/documents/file?id=<sha256>[&download=1]   # 302 to a ten-minute signed Cloud Storage link

# Admin only
POST /api/register/delete                    # {"rows": [12]} or {"bl": "..."}; rows are kept and can be restored
POST /api/register/restore                   # {"row": 12}
GET  /api/register/deleted
GET  /api/audit?q=&limit=&offset=
GET  /api/users, POST /api/users, POST /api/users/update
POST /api/agents, POST /api/agents/update, POST /api/agents/merge
POST /api/agents/delete                      # {"id": 3}; refused while register rows use the agent (merge or deactivate it instead)
```

Editable fields for `/api/shipments/update`: `chequeAmount`, `chequeDate` (cheque issue date), `refundStatus` (per row) and
`telexStatus`, `paymentStatus` (applied to every row sharing the BL).

## Troubleshooting

- `SAFECUBE_API is missing`: set the secret (see above) and redeploy, or add it to `.env` for local runs.
- `401/403` from tracking: check the key is valid and has access to the Container Tracking API.
- `429`: wait before retrying; avoid repeated requests for the same BL.
- No tracking results: verify the BL and try Auto-detect if a carrier was selected.
- Tracking data is only as fresh as the carrier's published events; it is not live GPS.
- "Document scanning is not set up yet": set `SCANNER_URL` and `SCANNER_API_KEY` on the Worker.
- A scan takes one to two minutes: the scanner is starting from zero; later scans take about 30 seconds.
- Scanned documents do not appear under Documents: check the scanner's latest revision is live and has `DOCUMENTS_BUCKET` (`gcloud run services describe kenzol-scanner --region me-central1`), that the deployed Worker is current, and that the `documents` table exists (`npm run db:schema`). Documents scanned before storage was live are not kept; scan them again.
- Documents list but will not open: set `GCS_SIGNER_KEY` (see [Scanned documents](#scanned-documents)).
- Google Cloud commands fail with a billing error: the billing account must be **open** and linked to the project.
- `wrangler deploy` fails with "No access to the specified service" and mentions `CF_API_TOKEN`: wrangler reads `.env` and treats `CF_API_TOKEN` / `CLOUDFLARE_API_TOKEN` as its own login. Keep the backup token in `.env` only under another name (`D1_BACKUP_API_TOKEN`); the scanner gets it from Secret Manager.
