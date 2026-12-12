# Zaika Corner implementation handoff

Start with the [README](README.md) for the complete local demo. Use Node 24.12.0. The project uses npm, TypeScript, Zod, eve and Node SQLite. The npm lockfile pins the runtime and eve’s local just-bash dependency.

## Follow one order

1. Use the README last-plate example. The CLI passes the contact and event ID to the service. The eve adapter takes those IDs from the session and turn. Both read the same file-backed menu.
2. Inspect `agent/lib/menu.ts`. The offline parser recognizes dish quantities, address, pickup time, payment intention and a short list of spice notes. In live mode the model can supply typed order fields. Prices always come from the database.
3. In `agent/lib/orders.ts`, a draft has a stable ID and revision. A customer can send an explicit versioned confirmation or answer the latest quote with “haan”. A draft consumes no stock. The tool supplies an optional edit operation. The draft editor merges additions, applies targeted changes and requests clarification when it cannot uniquely select a dish. Run the README edit sequence to see each price change. An explicit `replace all` rewrites the list.
4. In `agent/lib/store.ts`, BEGIN IMMEDIATE serializes competing writers. A receipt handles a repeated event. A second affirmative with a new event ID sees the accepted order. The stock and order updates roll back together on failure.
5. Inspect the saved ticket using `npm run tickets`. Use the staff commands in the README to start cooking, propose a change and approve it. The local cashier CLI and dashboard share the staff approval boundary. The agent cannot grant staff permission.

## Frontend implementation standards

Use these rules for every new screen and when reviewing changes. Begin with a service decision. For example, when the kitchen has started a seekh, Faizan needs to see the existing ticket and the requested swap together before he can approve anything.

### Design direction

Zaika uses its own chef, Lucknow skyline, order messages and kitchen receipts. Keep the illustrated storytelling on Overview. Give the working screens their space for orders, staff decisions and stock. A new feature should answer a question a cashier or cook actually asks during service.

### Project structure

| File | Owns |
| --- | --- |
| [Layout](web/app/layout.tsx) | Metadata, document language and locally packaged fonts. |
| [Global styles](web/app/globals.css) | Colour tokens, display type, shared controls, breakpoints, print texture and motion preferences. |
| [Page](web/app/page.tsx) | Navigation, polling, conversation state, filters, cashier actions and feedback. |
| [Overview](web/components/Home.tsx) | The sample carousel, example message, corresponding receipt and entry points into real actions. |
| [Artwork](web/components/Scene.tsx) | Decorative vector artwork. Keep it independent of the order service. |
| [Desk API](web/app/api/desk/route.ts) | Local access checks, validation, service calls and snapshots. |
| [Order service](agent/lib/orders.ts), [staff service](agent/lib/staff.ts) and [store](agent/lib/store.ts) | Prices, availability, allowed transitions, approvals, event receipts and persistence. |

Use the root npm lockfile. Keep server-only modules out of client bundles. Import shared domain types with `import type`. Add a client component where input, state or browser APIs require one. Move repeated UI with a common responsibility to `web/components/`. Use Tailwind for layout utilities and shared CSS for repeated visual rules. Keep a single source for each business decision.

### Visual system

| Element | Standard |
| --- | --- |
| Canvas | Warm paper `#fff7e9`, card `#fffdf5`, dark ink `#101a37`. Keep grain subtle and pointer-transparent. |
| Accents | Cobalt `#214af5` for primary actions and active navigation, orange `#ee4c16` for display emphasis, yellow `#ffcb43` for the order entry action. Pair bright fills with dark ink. |
| Typography | Use Archivo Variable for prose and condensed headings. Use IBM Plex Mono for short readouts, timestamps and ticket IDs. Keep names, addresses and instructions readable in sentence case. |
| Composition | Centre content in a 1160px maximum width with fluid side margins. Use the two-column hero on wide screens. Align the headline and action group along their lower edge. |
| Surfaces | Use 2px ink outlines, small radii and crisp offset shadows on interactive controls and tickets. Reserve rotation, tape and torn-paper effects for illustrations. Keep operational rows straight. |
| Illustration | Use the chef and skyline to connect a sample message to its kitchen ticket. Keep item names, quantities, price and pickup time in accessible HTML. Treat the illustration as decorative. |
| Status | Always show a text label. Mint means ready, yellow means cooking, blue means confirmed and orange calls for review. Distinguish payment state from kitchen state. |
| Motion | Use brief transitions for actions and a gentle loop for decorative art. Honour reduced motion. Keep actionable content visible without animation. |

### Interaction and responsive behaviour

- Keep Overview, Order desk, Kitchen and Stock accessible from the sticky header. Use hash links so reload and browser history preserve the selected view. Keep New order available across screens.
- Overview shows clearly labelled examples. Switching examples changes the message and receipt together. Trying one pre-fills a new conversation. Only an explicit send creates a draft.
- The order desk accepts WhatsApp-style text and cashier phone notes. Keep the contact stable during a conversation. Show the latest summary, exact total and missing details before confirmation. A correction updates the existing draft revision.
- The kitchen queue shows confirmed work and change requests. Keep ordinary unconfirmed drafts in the order desk. Show the original order ID, proposed change, payment state and next legal action. Preserve the active ticket until the required decisions are complete.
- Stock is the number of portions currently available. Save whole nonnegative values only. A stale count requires a fresh read before retrying.
- Design for loading, missing menu, empty queue, no search results, offline, stale reads, rejected actions and success. State what happened and give the operator a recovery action. Show saved state before claiming success.
- At 760px and below, wrap navigation onto its own row, stack hero content and keep both sample slips readable. At narrow widths let cards collapse to one column. Test long names, notes and addresses at 360, 390, 768 and 1280 CSS pixels. Check actual layout for overflow and clipped controls.
- Use native links, buttons, form labels and dialogs. Give icon-only controls accessible names. Check keyboard order, visible focus, Escape, focus return, screen-reader announcements and reduced motion. Aim for 44px touch targets and maintain readable contrast. Never encode a decision solely through colour.

### API and data safety

The browser is a trusted local cashier console. Bind the server to loopback. Keep credentials on the server and use fictional contacts in the demo. Public deployment requires authenticated staff sessions and authorization for each action.

1. Read `GET /api/desk` for the current orders and stock. Refresh visible views every four seconds and after a mutation. Avoid overlapping responses that can replace newer state.
2. Write through same-origin JSON `POST /api/desk`. Validate the discriminated request with Zod. A message carries contact, channel and text. A staff decision carries command, ID and revision. A stock update carries dish, expected count and new availability.
3. Generate an event ID once per intended action and reuse it on an uncertain retry. Disable duplicate submissions while a write is running. Validate the revision or expected stock inside the transaction.
4. Treat returned records as authoritative. A successful HTTP request can still carry a rejected decision. Display the service reply and current state. Keep monetary values in integer paise through the service and format rupees for display.
5. Keep the CLI, eve tool and dashboard on the same SQLite store. Test with an isolated sample database before changing customer workflows. The dashboard uses the deterministic parser. Provider credentials belong only in local model configuration.

### Definition of done for a frontend change

- Start the local site with `npm run web`. Inspect the page at desktop and phone widths, check tab order and the empty, loading and failure states. Exercise each changed control.
- Send a pickup for two chicken biryanis, add four rotis and verify ₹500. Confirm once, then use `npm run tickets` to check one ticket and the expected stock. Reload the page and verify that the ticket survives.
- Start cooking and request a replacement. Verify both rejection and approval paths with separate fixtures. Try a stale ticket revision and an outdated stock count. Verify that neither overwrites newer state.
- Run `npm run check`, `npm test`, `npm run replay`, `npm run eval` and `npm run web:build`. Verify the production server with `npm run web:start`. Record the observed results and any gaps in the local project status.
- Include the web source and configuration when refreshing the submission ZIP. Exclude generated Next.js output, dependencies, environment files, SQLite data and personal project notes.

## Reproduce and extend

- Run `npm run replay` to exercise the service without touching demo data. Extend the assertions in `scripts/replay.ts` when adding new scenarios.
- Run `npm test` for independent database connections, failed writes and restart recovery. Run `npm run eval` for the actual eve tool loop with the scripted model.
- Run `npm run check` and `npx eve build` before packaging. Extract into a new directory and repeat installation, tests and replay.
- For live-model evaluation, use fictional contacts and confirm what the database recorded. Check whether free-form item edits retain earlier quantities. Model access requires the user’s Gateway key.
- A future live channel needs verified sender identity, persistent message IDs and a separate authenticated cashier interface. The local CLI assumes trusted operators. Validate voice transcription and payment-provider events separately before including them in a live workflow.

## Delivery roadmap

**Milestone 6 complete — local cashier and kitchen dashboard.** The browser and CLI share SQLite. A fictional ₹500 pickup was confirmed in the browser, read back through the CLI and advanced to cooking in Safari. The automated checks cover draft edits, retries, approval, stale revisions and stock conflicts. The dashboard currently uses the offline parser.

| Next milestone | Implementation scope | Completion check |
| --- | --- | --- |
| 7. Live AI extraction | Configure the Gateway locally, connect free-form dashboard messages to the eve tool and keep the offline replay available. | Run fictional Hinglish conversations through the live model. Compare saved dishes, notes, prices and clarifications with expected outcomes. Simulate an unavailable model and verify the draft survives. |
| 8. WhatsApp and staff access | Verify incoming message signatures, bind conversations to sender IDs, preserve delivery IDs on retry and require staff authentication before exposing any staff controls outside the local console. | Replay a duplicate webhook, exercise two customers with identical names and verify a customer cannot authorize a change. Confirm one outbound reply using a test account. |
| 9. Voice and delay updates | Transcribe sample voice notes, ask about unclear quantities and use recorded kitchen times to trigger delay updates. | Verify per-dish spice instructions, handle an unclear transcript and demonstrate one delay notification per eligible order with a test recipient. |
| 10. Release verification | Rehearse the full Friday rush, check keyboard and screen-reader workflows, review data handling and package a clean submission. | Install from the ZIP in a fresh directory. Reconcile all eight events with persisted outcomes. Document live and simulated coverage, required environment variable names and remaining limits. |

## Learning checkpoint

When two customers see the same last plate, what prevents the second confirmation from creating another ticket? Compare the database transaction with the event receipt and explain which one handles a duplicate delivery.
