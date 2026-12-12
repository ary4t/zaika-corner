# Zaika Corner Order Desk

A local [eve](https://github.com/vercel/eve) agent for a takeaway counter in Lucknow. It turns WhatsApp-style messages and typed phone notes into numbered kitchen tickets. Customers review a quote before stock is reserved. A cashier reviews changes to accepted orders, including cancellations after cooking starts.

The demo uses fictional contacts, prices, messages and a supplied voice-note transcript. It runs on one machine. WhatsApp delivery, telephony, audio transcription and payment-provider verification are outside this build.

## Open the cashier dashboard

Use Node.js 24.12.0 and npm from the project root. Run `npm ci` to install the locked dependencies. On a fresh project, run `npm run demo:reset` once to seed the disposable sample database. Running reset again clears the saved demo orders.

Run `npm run web` and open [Zaika Corner](http://127.0.0.1:3000). Choose **Try this order**, review the sample message, press **Send** and confirm the quote. Open **Kitchen** to start cooking. **Order desk** shows drafts and accepted tickets. **Stock** changes the available portions used by the next order check.

The dashboard is a local staff console built with Next.js, React and Tailwind. Anyone with access to it can perform cashier actions. It shares the CLI database, defaults to the offline order parser, and refreshes every four seconds. When `AI_GATEWAY_API_KEY` is configured in `.env.local` on the server (with optional `ZAIKA_AI_MODEL`, defaulting to `openai/gpt-5-mini`), the cashier can opt into **AI Gateway** mode inside the Order desk dialog; the active mode is shown before sending. For a production-mode local preview, run `npm run web:build` followed by `npm run web:start` with the development server stopped.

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

For free-form model extraction, set **AI_GATEWAY_API_KEY** in a private `.env.local` and run `npm run dev` instead of the offline command. This uses Vercel AI Gateway and may incur model charges. The automated demo uses a fixture model. Live model quality remains unverified.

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
| `npm test` | Ownership, retries, last-plate race, rollback, stock changes, AI mode, webhooks, staff auth, voice notes, delays, and a11y checks. |
| `npm run eval` | Start a temporary local eve server and test draft edits, pickup, status and sell-out with the scripted model in a separate disposable database. |
| `npx eve build` | Compile the agent into local build output. |

## Environment variables & external modes

Keep all secrets in a private `.env.local` on the server. Without these variables, the local offline demo, `npm test`, `npm run replay`, and dashboard remain runnable.

| Variable | Purpose |
| --- | --- |
| `AI_GATEWAY_API_KEY` | Enables live AI Gateway extraction (`openai/gpt-5-mini` default) and Whisper audio transcription. |
| `ZAIKA_AI_MODEL` | Optional language model override for AI Gateway extraction. |
| `ZAIKA_TRANSCRIPTION_MODEL` | Optional transcription model override (default `openai/whisper-1`). |
| `ZAIKA_STAFF_TOKEN` | Requires staff authentication (`HttpOnly` cookie via `/api/staff/session` or Bearer token) for `staff`, `stock`, and `delays` actions. |
| `ZAIKA_ALLOW_REMOTE` | Set to `1` only when exposing the console beyond loopback (requires `ZAIKA_STAFF_TOKEN`). |
| `ZAIKA_WHATSAPP_APP_SECRET` | Verifies `X-Hub-Signature-256` HMAC signatures on `POST /api/whatsapp`. |
| `ZAIKA_WHATSAPP_VERIFY_TOKEN` | Verifies Meta webhook setup challenges on `GET /api/whatsapp`. |
| `ZAIKA_WHATSAPP_TOKEN` / `ZAIKA_WHATSAPP_PHONE_ID` | Optional outbound WhatsApp Cloud API credentials; replies are also logged in SQLite `outbound_messages`. |
| `ZAIKA_DELAY_MINUTES` | Minutes after `cooking` starts before a ticket is marked overdue (default `25`). |

### Simulated vs. live checks

- **Simulated checks:** `npm test` (21 tests), `npm run replay`, `npm run check`, and `npm run web:build` verify the order service, AI extraction (`MockLanguageModelV4`), webhook signatures & delivery deduplication, staff token auth, voice-note transcription/missing-quantity guards, delay persistence across restarts, and dashboard markup/a11y rules locally without live credentials.
- **Live checks & known limitations:** Live AI Gateway extraction (`AI_GATEWAY_API_KEY`), live WhatsApp Cloud outbound delivery (`ZAIKA_WHATSAPP_TOKEN`), and live audio transcription require external credentials and were not exercised against external APIs in the offline test run. The `eve` CLI (`npm run eval`, `npm run offline`, `npm run dev`, `npx eve build`) requires Node.js `>=24`.

Node 24.12 may print an experimental SQLite warning. The agent supplies a context window so offline builds can proceed when eve cannot fetch the Gateway catalog.
