# Zaika Corner Order Desk

A local [eve](https://github.com/vercel/eve) agent for a takeaway counter in Lucknow. It turns WhatsApp-style messages and typed phone notes into numbered kitchen tickets. Customers review a quote before stock is reserved. A cashier reviews changes to accepted orders, including cancellations after cooking starts.

The demo uses fictional contacts, prices, messages and a supplied voice-note transcript. It runs on one machine. WhatsApp webhooks and audio transcription are optional integrations. Live phone calls and payment-provider verification are outside this build.

## Try the WhatsApp & Order Desk Demo

- **Live Web App (Vercel + Supabase Postgres):** [zaika-corner-pink.vercel.app](https://zaika-corner-pink.vercel.app/)  
  Sign in with the demo staff passcode provided in the submission notes (configured as `ZAIKA_STAFF_TOKEN` on the server) to view **Overview**, **Order desk**, **Kitchen**, and **Stock**. Judge Staff Passcode: zaika-staff-7d91c4e8a2b5f039 (enter in the staff sign-in prompt to unlock Order
desk, Kitchen, and Stock).
- **WhatsApp Business test number:** **`+1 (555) 633-0345`** ([wa.me/15556330345](https://wa.me/15556330345))  
  Send a Hinglish/English order or voice note (e.g., `2 chicken biryani aur 4 roti pickup 8:45 pm`, then reply `haan`; or send `1 pizza pickup` to see out-of-menu rejection). When staff click **Mark paid** in **Kitchen**, the customer receives an automatic thank-you message.  
  *(Note: Live replies from Meta's Cloud API test number require the sender's phone number to be registered in the Meta app's test recipient list and an active webhook deployment such as Vercel or an HTTPS tunnel. Otherwise, use the instant local dashboard or Friday replay below with zero credentials.)*
- **Local dashboard (no setup/keys needed):** `npm ci && npm run demo:reset && npm run web` → open [http://127.0.0.1:3000](http://127.0.0.1:3000) to simulate WhatsApp, Phone, and Transcript orders, manage Kitchen tickets, add dishes or update portions on **Stock**, and test **Mark paid**.
- **8-event Friday rush replay (in memory):** `npm run replay`
- **GitHub Repository:** [ary4t/zaika-corner](https://github.com/ary4t/zaika-corner)
- **Contributors:** [Arya (`ary4t`)](https://github.com/ary4t) · [Khushvinder Thakur (`thakursanju`)](https://github.com/thakursanju)

## Open the cashier dashboard

Use Node.js 24.12.0 and npm from the project root. Run `npm ci` to install the locked dependencies. On a fresh project, run `npm run demo:reset` once to seed the disposable sample database. Running reset again clears the saved demo orders.

Run `npm run web` and open [Zaika Corner](http://127.0.0.1:3000). Choose **Try this order**, review the sample message, press **Send** and confirm the quote. Open **Kitchen** to start cooking. **Order desk** shows drafts and accepted tickets. **Stock** changes the available portions used by the next order check.

The dashboard is a local staff console built with Next.js, React and Tailwind. It shares the CLI database and refreshes every four seconds. Configure a key from a Groq Free organization as `GROQ_API_KEY` in the private root `.env.local` to enable **Groq** mode in the Order desk dialog. The active mode appears before sending, and the cashier can select **Offline parser** at any time. For a production-mode local preview, run `npm run web:build` followed by `npm run web:start` with the development server stopped.

## Run the Friday rush

Use Node.js 24.12.0 and npm on macOS or Linux. From the extracted project directory, install the locked dependencies and replay all eight events. The replay runs in memory and needs no model credentials.

```sh
npm ci
npm run replay
```

The replay seeds three past orders for a regular and prints the conversations, counter decisions, final tickets and stock. It exits with an error if an assertion fails. Look for **All eight Friday events verified.** Sample times are IST. Saved records use UTC timestamps.

## Try the agent

Run the following once to clear and seed the disposable `data/demo.sqlite` database, then open the eve terminal with a scripted model. This mode uses the same order tool as the live model and a limited vocabulary.

```sh
npm run demo:reset
npm run offline
```

Send `menu`, then try the first conversation below. In another terminal run `npm run tickets` to read the saved queue. Each eve session represents one sample contact.

For free-form model extraction, set **GROQ_API_KEY** in a private `.env.local` and run `npm run dev`. Use a Groq Free organization for the no-payment demo. The automated demo uses a fixture model. Live Groq model quality remains unverified.

### Pickup and payment

> **Customer** — Bhaiya 1 chicken seekh pickup 8:45 pm. GPay karunga.
>
> **Desk** — ZK-B14B1016 v1 | draft | 1 × chicken seekh | pickup | 8:45 pm | ₹180 | GPay | payment pending … Confirm?
>
> **Customer** — haan
>
> **Desk** — ZK-B14B1016 v1 | confirmed | 1 × chicken seekh | pickup | 8:45 pm | ₹180 | GPay | payment pending …

The pickup time is the customer’s request. GPay stays pending until the cashier records payment. IDs and timestamps vary.

### Missing order

> **Customer** — Order kahan hai?? 50 min ho gaye.
>
> **Desk** — Is number se order match nahi hua. Order ID bhejiye ya counter se check karwa lijiye.

## Reproduce the last-plate race

These commands reset the sample database and give two contacts a quote for the same plate. Confirm both, then inspect the queue. Only C01 should get the chicken seekh. The automated test also races two independent SQLite connections.

```sh
npm run demo:reset
npm run desk -- chat C01 "1 chicken seekh pickup 8:45 pm GPay"
npm run desk -- chat C02 "1 chicken seekh pickup 9:00 pm"
npm run desk -- chat C01 haan
npm run desk -- chat C02 haan
npm run tickets
```

The CLI accepts `chat` or `phone`, a fictional contact ID and one message. Use the same contact ID for follow-ups. The CLI and eve sessions have separate identities. Set the optional `ZAIKA_EVENT` to the same ID on two identical CLI submissions to simulate a transport retry.

## Cashier workflow

Use `npm run desk --` followed by the arguments below. Replace ID and version placeholders with the latest values from `npm run tickets`. Local terminal and dashboard access are trusted. The customer-facing eve tool has no staff commands.

| Arguments | Effect |
| --- | --- |
| `phone S1 "1 mutton biryani 2 galouti pickup 8:45 pm"` then `phone S1 haan` | Record a phone quote and the caller’s confirmation. |
| `chat D1 "2 chicken biryani delivery"` then `chat D1 "Address: 32 Aliganj"` | Complete a delivery draft. Send `haan` to accept. |
| `staff stock chicken seekh 6` | Set six available plates. Stock changes apply on the next check. |
| `staff cooking ID v1` | Start an accepted ticket. Use the new revision for `ready`, then `collected` or `dispatched`. |
| `staff paid ID v2` | Record a verified payment and advance the revision. |
| `staff delays [MIN]` | Check overdue `cooking` tickets (`>= MIN` or `ZAIKA_DELAY_MINUTES`) and record one delay notice per ticket. |
| `voice V1 "1 veg biryani no spice pickup"` | Process a voice-note transcript through the order service (`Transcript` channel). |
| `chat C01 "Cancel the seekh from my order, add 2 galouti instead."` | Propose a replacement. Use `cancel order` for a full cancellation. |
| `staff approve CHANGE_ID v1` or `staff reject CHANGE_ID v1` | Decide on the **Review** row. The original ticket remains active until the customer confirms an approved change. |
| `chat C01 status` then `chat C01 haan` | Read and accept the revised quote. A changed original requires a new request. Use `discard` to clear a draft. |

In offline mode use explicit quantities, menu names, `pickup` or `delivery`, and an `Address:` prefix. Review the summary for missing items or modifiers before confirming. Address checks catch incomplete examples but cannot verify delivery coverage.

## Edit an open draft

Try these messages in order in a fresh session. The same draft ID follows the conversation. Each successful edit advances the version and recalculates the bill. Stock moves only after confirmation.

| Message | Expected result |
| --- | --- |
| `2 chicken biryani pickup 8:45 pm` | ₹440 for two biryanis |
| `add 4 roti` | Both dishes on the draft, ₹500 |
| `make it 3` | Ask which dish to change. The bill stays ₹500. |
| `roti teen kar do` | Set the roti count to three, ₹485 |
| `chicken biryani spicy nahi` | Add a no-spice note to the biryani |
| `ek roti hata do` | Two rotis remain, ₹470 |
| `haan` | One confirmed ticket with the original pickup time and spice instruction |

Use `remove roti` to remove the entire line or `replace all 1 veg biryani 2 roti` to rewrite the item list. Use `discard` to clear the last item. For an ambiguous change, repeat the action with a specific dish. For two portions with different notes, send the full corrected list using `replace all`. The [draft editor](agent/lib/edits.ts) applies changes to the saved draft. A repeat order starts a separate draft, leaving the old ticket intact.

## Design and verification

- [eve instructions](agent/instructions.md) guide the model’s replies. The [order tool](agent/tools/order.ts) reads the user message, session ID and turn ID from eve. Zod validates structured fields. Only the original message can trigger confirmation.
- The [order service](agent/lib/orders.ts) prices each variant in paise, checks contact ownership and rechecks stock when confirming. The [SQLite store](agent/lib/store.ts) saves the stock change, ticket and event receipt in one transaction. Replaying an event returns its saved response.
- The [cashier interface](agent/lib/staff.ts) reads the same records. Approval is tied to a proposed change and original ticket revision. Removing cooked food never adds it back to stock.
- [Friday replay](scripts/replay.ts) exercises both Sharma ji contacts, repeat-order ambiguity, the transcript’s per-dish spice instructions, a late swap, a sell-out and an unknown customer. It supplies the missing address, seekh variant and customer consent before cooking starts.

| Command | Check |
| --- | --- |
| `npm run check` | TypeScript contracts across the agent, scripts, tests and evals. |
| `npm test` | Ownership, retries, last-plate race, rollback, stock changes, dynamic menu, AI mode, webhooks, staff auth, voice notes, delays, and a11y checks. |
| `npm run eval` | Start a temporary local eve server and test draft edits, pickup, status and sell-out with the scripted model in a separate disposable database. |
| `npx eve build` | Compile the agent into local build output. |

## Project structure

```text
zaika-corner/
├── agent/
│   ├── agent.ts                  # eve agent config (Groq live model or offline mockModel)
│   ├── instructions.md           # Hinglish/English extraction & reply guardrails
│   ├── tools/
│   │   └── order.ts              # Zod-validated eve tool reading session & turn IDs
│   └── lib/
│       ├── auth.ts               # Staff token & signed HttpOnly cookie verification
│       ├── delays.ts             # Overdue cooking detection & single-shot alert persistence
│       ├── edits.ts              # Draft edits (add, remove, set, note, replace, clarify)
│       ├── env.ts                # Private server-side .env.local / process.env loader
│       ├── extract.ts            # Groq structured extraction against live SQLite menu
│       ├── menu.ts               # Seeded prices, Hinglish parser & out-of-menu item guard
│       ├── orders.ts             # Quotes, ownership, atomic confirmation & change proposals
│       ├── staff.ts              # Queue formatting, cooking/ready/paid/approval & menu creation
│       ├── store.ts              # Async SQLite / Postgres store (orders, menu, receipts, outbound, delays)
│       ├── voice.ts              # Whisper audio transcription & voice-note order workflow
│       └── whatsapp.ts           # Meta webhook signature check, audio download & reply dispatch
├── web/
│   ├── app/
│   │   ├── page.tsx              # Overview, Order desk, Kitchen & Stock/Add-menu console
│   │   ├── layout.tsx            # Document metadata & local fonts
│   │   ├── globals.css           # Design tokens, responsive & reduced-motion styles
│   │   └── api/
│   │       ├── desk/route.ts     # GET/POST /api/desk (orders, stock, menu, voice, delays)
│   │       ├── staff/session/route.ts # POST/DELETE /api/staff/session cookie login
│   │       └── whatsapp/route.ts # GET/POST /api/whatsapp Meta Cloud webhook
│   ├── components/
│   │   ├── Home.tsx              # Illustrated sample order carousel
│   │   └── Scene.tsx             # Decorative Lucknow skyline & chef vector art
│   └── lib/
│       ├── desk.ts               # Desk API handler & Zod validation
│       └── whatsapp.ts           # Webhook HTTP adapter
├── scripts/
│   ├── desk.ts                   # CLI (chat, phone, voice, staff, tickets, reset)
│   └── replay.ts                 # 8-event Friday-night rush replay & assertions
├── evals/
│   ├── evals.config.ts           # Isolated eval database setup (ZAIKA_EVAL=1)
│   ├── pickup.eval.ts            # Pickup, payment & sell-out eve eval
│   └── edits.eval.ts             # Hinglish draft edit sequence eve eval
├── test/
│   ├── ai.test.ts                # Groq extraction, timeout & retry tests
│   ├── dashboard.test.ts         # Shared SQLite & stale write tests
│   ├── edits.test.ts             # Draft editing & clarification tests
│   ├── milestones.test.ts        # Webhooks, staff auth, voice, delays, dynamic menu & a11y
│   ├── orders.test.ts            # Ownership, retries, rollbacks, out-of-menu & paid tests
│   ├── postgres.test.ts          # Optional live Postgres/Supabase race, dedup & delay checks
│   └── race.ts                   # Concurrent SQLite worker for last-plate race test
├── .env.example                  # Template of optional environment variable names
├── vercel.json                   # Vercel Next.js build & outputDirectory config
├── IMPLEMENTATION.md             # Architecture standards & Milestone 1–10 roadmap
├── package.json                  # Scripts & locked dependencies
└── tsconfig.json                 # TypeScript config
```

## Environment variables & external modes

Keep all secrets in a private `.env.local` on the server. Without these variables, the local offline demo, `npm test`, `npm run replay`, and dashboard remain runnable.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | Optional Supabase/Postgres pooler connection string (uses local SQLite when unset). |
| `GROQ_API_KEY` | Enables Groq text extraction and Whisper audio transcription. |
| `ZAIKA_AI_MODEL` | Optional Groq language model override (default `openai/gpt-oss-20b`). |
| `ZAIKA_TRANSCRIPTION_MODEL` | Optional Groq transcription model override (default `whisper-large-v3-turbo`). |
| `ZAIKA_STAFF_TOKEN` | Requires staff authentication (`HttpOnly` cookie via `/api/staff/session` or Bearer token) for every dashboard read and write, including messages and voice. The CLI assumes a trusted local operator. |
| `ZAIKA_ALLOW_REMOTE` | Set to `1` only when exposing the console beyond loopback (requires `ZAIKA_STAFF_TOKEN`). |
| `ZAIKA_WHATSAPP_APP_SECRET` | Verifies `X-Hub-Signature-256` HMAC signatures on `POST /api/whatsapp`. |
| `ZAIKA_WHATSAPP_VERIFY_TOKEN` | Verifies Meta webhook setup challenges on `GET /api/whatsapp`. |
| `ZAIKA_WHATSAPP_TOKEN` / `ZAIKA_WHATSAPP_PHONE_ID` | Optional outbound WhatsApp Cloud API credentials; replies are also logged in SQLite `outbound_messages`. |
| `ZAIKA_DELAY_MINUTES` | Minutes after `cooking` starts before a ticket is marked overdue (default `25`). |

### Local data and alerts

Use fictional data. The local SQLite file holds contact identifiers, delivery addresses, order notes, payment flags, request receipts, outbound replies and delay records. The dashboard omits outbound logs and alert bodies. The CLI prints order details. Keep database files, terminal output and webhook URLs containing verification tokens private. Use `npm run demo:reset` only on disposable data to clear the demo tables and reseed the menu.

Kitchen → Check delays records an alert once per overdue cooking ticket, even after a restart. It does not send a customer message. The Transcript channel accepts typed text. The desk API also accepts audio via `audioBase64` for server-side transcription. WhatsApp handles text messages, audio voice notes (when `ZAIKA_WHATSAPP_TOKEN` + `GROQ_API_KEY` are set), out-of-menu rejection, and automatic thank-you replies when marked paid.

### Simulated vs. live checks

- **Simulated checks:** `npm test` (26 local SQLite tests passing, plus 1 optional `PostgresStore` test skipped unless `TEST_DATABASE_URL` is set), `npm run replay`, `npm run check`, and `npm run web:build` verify the order service, AI extraction (`MockLanguageModelV4`), webhook signatures & delivery deduplication, staff token auth, voice-note transcription/missing-quantity guards, delay persistence across restarts, dynamic menu creation, out-of-menu rejection, paid thank-you replies, and dashboard accessibility markup locally without live credentials.
- **Live checks & known limitations:** Groq text extraction, Groq audio transcription, and WhatsApp Cloud delivery require external credentials. Use the Meta test business number and registered test recipients for the no-payment WhatsApp demo. The `eve` CLI (`npm run eval`, `npm run offline`, `npm run dev`, `npx eve build`) requires Node.js `>=24`.

Node 24.12 may print an experimental SQLite warning.
