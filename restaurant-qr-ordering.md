# Ticket Breakdown — Restaurant QR Ordering and Loyalty System

## Epic summary

Build a single-outlet dine-in ordering system for an independent restaurant with 15–20 tables. Guests can tap-order or use multilingual text chat, while staff manage orders, kitchen progress, billing, and loyalty. Version 1’s loyalty pilot is exploratory and universal-offer; report observations without causal claims.

**Planning inputs:** [PRD](../../restaurant-repeat-visits.prd.md) · [Architecture](../../outputs/restaurant-ordering-architecture.md)

**Codebase orientation:** The workspace has the PRD, architecture draft, and skill-repository materials, but no application source or existing ticket tracker. The paths below are suggested greenfield paths, not confirmed repository files. Tickets are written locally because no Jira, Linear, or GitHub issue-creation connector is available.

**Status and scope rules:** Keep all undecided technical choices marked as gates. Pitch prototype uses Vercel and Render default domains, HTTP through a Vercel rewrite, direct Render WebSockets with single-use tickets, dummy data, and test payments only. Live hosting and AI provider are after-pitch choices. Do not implement the optional controlled pilot in Version 1. Proposed operational/security rules remain subject to owner approval as noted in the source documents.

## Tickets

### RO-01 — Establish the prototype application and deployment skeleton

- **Scope:** Create the Next.js/TypeScript frontend, modular TypeScript API, shared request/response types, environment configuration, health endpoint, and local developer start commands. Configure the Vercel rewrite for HTTP API paths and the Render service shape. Keep this a single application with no microservices.
- **Acceptance criteria:**
  1. Frontend and API start locally through documented commands.
  2. A Vercel rewrite forwards the chosen API path to the Render backend.
  3. The backend health endpoint does not query Supabase.
  4. Secrets are read from environment configuration and are not committed.
  5. Prototype configuration clearly uses dummy data and test-only payment mode.
  6. No production host or production data configuration is silently selected.
- **Per-ticket context:** Architecture §§1–3 and §11; PRD Architecture Hand-off. Seams: frontend/API boundary, shared validation/types, deployment configuration.
- **Suggested files:** `apps/web/**`, `apps/api/**`, `packages/shared/**`, deployment config, root scripts. **Estimate:** ~500–900 lines including checks/docs.
- **Depends on:** None.

### RO-02 — Create tenant-safe Supabase schema and access foundation

- **Scope:** Add migration workflow and the restaurant/outlet ownership model. Establish standard PostgreSQL-compatible persistence patterns and enforce restaurant scoping with backend checks and database row policies.
- **Acceptance criteria:**
  1. Migrations can be applied to a clean Supabase test project and rolled forward reproducibly.
  2. Restaurant-owned rows carry tenant identity, with tenant-safe foreign keys and query filters.
  3. Row policies deny cross-restaurant reads/writes in automated policy checks.
  4. Routine API access does not use a service-role key that bypasses row security.
  5. Backend connection pooling uses TLS and does not rely on session state or `LISTEN/NOTIFY`.
  6. The schema has a path for tables, sessions, staff, menu, orders, bills, payment attempts, primary diners, loyalty, consent, and audit records.
- **Per-ticket context:** Architecture §§3–4 and data safeguards; PRD single-restaurant scope. Seam: persistence adapter and migration layer.
- **Suggested files:** `supabase/migrations/**`, `apps/api/src/db/**`, `apps/api/src/policies/**`. **Estimate:** ~700–1,200 lines including migration/policy checks.
- **Depends on:** RO-01.

### RO-03 — Implement owner-provisioned staff login and server-side permissions

- **Scope:** Admin-managed staff accounts, Resend-delivered one-time email codes, backend-owned sessions, role checks, and session revocation. No public staff signup and no Clerk.
- **Acceptance criteria:**
  1. Only the admin can add staff email/role; first admin is created through a one-time setup procedure.
  2. Login only succeeds for an active pre-provisioned staff account.
  3. OTP is single-use, expires after 10 minutes, and follows configured attempt/send/device/IP limits; new OTP invalidates the old one.
  4. Successful verification creates a random session token; only its hash is stored in Supabase.
  5. Staff session cookie is Secure, HttpOnly, host-only for the Vercel origin through the rewrite, and protected against CSRF.
  6. Session expires after 12 hours, logout, or deactivation; deactivation revokes active sessions and sockets.
  7. Every staff API action checks role, restaurant, and table assignment on the server.
- **Per-ticket context:** PRD Admin/menu/billing; Architecture §§5, 7, 9. Seam: authentication middleware and authorization policy service.
- **Suggested files:** `apps/api/src/auth/**`, `apps/api/src/middleware/**`, `apps/web/src/features/staff-auth/**`, staff/session migrations. **Estimate:** ~700–1,300 lines.
- **Depends on:** RO-01, RO-02.

### RO-04 — Build restaurant setup and menu administration

- **Scope:** Admin tools for the single outlet, tables/menu configuration baseline, menu categories/items/prices/prep times/availability, translations, and kitchen-maintained allergen tags.
- **Acceptance criteria:**
  1. Admin can create/edit menu categories and items, set prices and prep times, and mark items sold out.
  2. Menu names/descriptions support English, Hindi, and Bengali; the chat can understand Hinglish against the same menu records.
  3. Allergen tags are kitchen-entered and carry a verified/unverified state.
  4. Sold-out items cannot be added to carts through UI or API.
  5. All changes are tenant-scoped and privileged edits are audited.
  6. No product catalog, prices, ingredients, or allergen facts are invented by the application.
- **Per-ticket context:** PRD Admin/menu/billing and Guest ordering; Architecture §§4, 8. Seam: menu/catalog service.
- **Suggested files:** `apps/api/src/modules/menu/**`, `apps/web/src/features/admin/menu/**`, menu migrations. **Estimate:** ~600–1,000 lines.
- **Depends on:** RO-01, RO-02, RO-03.

### RO-05 — Implement table sessions, QR join, codes, and table operations [DRAFT — Single-Controller Update]

- **Scope:** Waiter-created table sessions, QR/table-code join for a single controlling guest per session, controller handover/revocation, code-attempt limits, emergency replacement, and table moves.
- **Acceptance criteria:**
  1. QR identifies the table; the first guest who enters a phone number and the waiter-provided four-digit code becomes the session's sole controller atomically (first committed request wins).
  2. Any other device entering the code sees *"This table is already being ordered by another guest. Please ask them or call a waiter."* and gets no menu or cart access.
  3. Controller session is limited to its restaurant/table session and cannot access staff functions.
  4. Enforce five wrong attempts per device/table with a 15-minute block and 15 per table/15 minutes to stop new joins and alert staff; also rate-limit by IP (looser for shared Wi-Fi).
  5. Code normally expires after confirmed full payment.
  6. Emergency replacement only occurs after suspected exposure or the attempt limit; old code immediately stops new joins, and the existing controller stays connected unless guests/controller are deliberately revoked.
  7. Only a waiter or admin can transfer control (with audit log). Table move preserves code/controller/session state and lockout, rejects non-empty destination, and makes old QR plus code unable to join.
  8. Table becomes Needs cleaning after close/move and Empty only after waiter confirms cleaning.
- **Per-ticket context:** PRD Guest ordering and Waiter operations; Architecture §7. Seam: table-session lifecycle service.
- **Suggested files:** `apps/api/src/modules/tables/**`, `apps/api/src/modules/guest-sessions/**`, `apps/web/src/features/guest-join/**`, waiter table screens. **Estimate:** ~700–1,200 lines.
- **Depends on:** RO-01, RO-02, RO-03.

### RO-06 — Deliver the tap-to-order menu and concurrency-safe controller cart [DRAFT — Single-Controller Update]

- **Scope:** Controller-only menu browsing and table cart with optimistic version checks, server-stored proposals, and atomic idempotent batch submit. This is the fallback path when AI is unavailable.
- **Acceptance criteria:**
  1. The controlling guest can browse categories, item descriptions, prices, availability, dietary data, and supported languages without installing an app.
  2. One cart per session, owned by the controller; waiter/admin can edit or remove any unsent item (logged).
  3. Stale cart versions (`expectedVersion`) are rejected (`409 CART_VERSION_CONFLICT`) and reloaded with a retry prompt.
  4. Sending one cart batch is atomic (with `assertItemsAvailable`, server-side prices/GST, and unique `idempotencyKey`) and creates one order even if submitted concurrently or retried.
  5. The controller confirms proposed cart changes (`apply-proposal`, server-stored, single-use, expiring) before they apply.
  6. New add-ons form a new batch; submitted batches are locked.
- **Per-ticket context:** PRD Guest ordering/table-cart permissions; Architecture §§4–6. Seams: menu read API, cart API, idempotency/version control.
- **Suggested files:** `apps/api/src/modules/carts/**`, `apps/web/src/features/ordering/**`, shared cart schemas. **Estimate:** ~700–1,200 lines.
- **Depends on:** RO-02, RO-04, RO-05.

### RO-07 — Add order acceptance, cancellation, allergy holds, and waiter actions

- **Scope:** Turn a submitted cart batch into a waiter-accepted order, support table call/quick requests, and enforce proposed allergy and cancellation rules atomically.
- **Acceptance criteria:**
  1. Only a waiter assigned to the table can accept an order; admin has no acceptance backup.
  2. Any allergy mention holds the whole shared order; nothing reaches kitchen until waiter records the customer/kitchen check and accepts it. Add-ons ask again.
  3. Allergy details appear only to waiter/kitchen while active, are not copied to logs/reports/analytics, and are removed from internal chat/order data when served/cancelled per approved policy.
  4. Before sending, show the single cancellation notice. Only admin can cancel before preparation and only when no successful or pending payment blocks it; server enforces the rule and concurrent Start/cancel uses first-saved transition.
  5. Cancelled order is removed from the bill, remains auditable, earns no stamp, and appears as Cancelled to guest and as an alert to kitchen until acknowledged.
  6. Once preparation starts, guest/waiter cannot remove that order’s items; new items use a new order.
  7. Guest calls and quick requests route to assigned waiter and escalate after the configured wait.
- **Per-ticket context:** PRD Guest ordering, Waiter operations, cancellations; Architecture §§5–6 and §8. Seams: order state machine, permission checks, temporary allergy data boundary.
- **Suggested files:** `apps/api/src/modules/orders/**`, `apps/api/src/modules/service-requests/**`, order/waiter screens. **Estimate:** ~900–1,500 lines.
- **Depends on:** RO-03, RO-05, RO-06.

### RO-08 — Implement authenticated live updates and recovery on reconnect

- **Scope:** Backend WebSockets for guest, waiter, kitchen, and admin screens, using single-use tickets and consistent snapshot recovery.
- **Acceptance criteria:**
  1. Browser requests a ticket over authenticated HTTPS; ticket is single-use, expires in 60 seconds, stored hashed, scoped to actor/session/restaurant/role/table, and checked with Origin.
  2. WebSocket connects directly to Render; ticket is not placed in URL or logs and no updates are sent before authentication.
  3. Reconnect obtains a fresh ticket; role changes, deactivation, logout, table close/move, or guest disconnect invalidates or updates the active socket scope as specified.
  4. Mutations persist to Supabase before broadcasts; only committed state is broadcast.
  5. Reconnect subscribes, buffers, fetches snapshot, then applies only newer events; stale versions are ignored and conflicting staff edits reload state.
  6. Exponential backoff/jitter caps at 30 seconds; heartbeat, online/visibility refresh, snapshot refresh, and disconnected polling match architecture policy.
  7. UI shows reconnecting/last-updated status and never marks an unconfirmed order as sent.
- **Per-ticket context:** Architecture §5 and WebSocket auth in §2; PRD Guest/Waiter/Kitchen/Admin experiences. Seam: event envelope, snapshot API, ticket endpoint.
- **Suggested files:** `apps/api/src/realtime/**`, `apps/api/src/modules/ws-tickets/**`, `apps/web/src/lib/realtime/**`. **Estimate:** ~700–1,200 lines.
- **Depends on:** RO-03, RO-05, RO-06, RO-07.

### RO-09 — Build the shared kitchen screen and order timers

- **Scope:** One shared kitchen screen with ticket queue, preparation states, timer, alerts, sold-out updates, and cancellation acknowledgement.
- **Acceptance criteria:**
  1. Only waiter-accepted orders appear in the kitchen queue, oldest first.
  2. Ticket shows table, time, items, quantities, notes, and active allergy warning.
  3. Start and Ready apply to the whole ticket; timer uses the longest item prep time and server-stored expected-ready timestamp.
  4. Restart/reload does not reset the timer; browser can recover current ticket state through snapshot/live update flow.
  5. Cancelled ticket stays marked CANCELLED with an alert until chef acknowledges it.
  6. Sold-out action updates the menu and alerts waiter; connection loss is visible.
- **Per-ticket context:** PRD Shared kitchen screen; Architecture §§4–5. Seam: kitchen-ticket state machine and live event feed.
- **Suggested files:** `apps/web/src/features/kitchen/**`, `apps/api/src/modules/kitchen/**`. **Estimate:** ~600–1,000 lines.
- **Depends on:** RO-07, RO-08.

### RO-10 — Implement bill calculation, full-bill payments, and sales reports

- **Scope:** Bill aggregation, equal-split display only, one full-bill payment by a single method, cash verification, payment status reporting, and daily collection totals.
- **Acceptance criteria:**
  1. Bill includes accepted orders/add-ons and excludes cancelled orders; configured taxes/charges are visible.
  2. Equal split calculates display shares only; payment API rejects partial payments and mixed methods.
  3. While online payment is pending, block other attempts and bill changes; failed/expired attempts permit a retry or cash.
  4. Online payment is never manually marked paid; webhook/status check must match bill, exact amount, and provider payment ID. Cash is admin-verified.
  5. Full confirmed payment expires the table code and closes the bill/session for checkout.
  6. Admin reports paid-bill count and gross collections by cash/UPI/card; show pending/failed separately and label “external refunds not included.”
  7. Use an interface/test simulator until payment provider/flow is approved. No live charge or production credentials in the pitch prototype.
- **Per-ticket context:** PRD Admin/menu/billing and payments; Architecture §§6–7. Seams: bill snapshot, payment-attempt state machine, gateway adapter, webhook inbox.
- **Suggested files:** `apps/api/src/modules/billing/**`, `apps/api/src/modules/payments/**`, `apps/web/src/features/billing/**`, report views. **Estimate:** ~900–1,400 lines.
- **Depends on:** RO-02, RO-03, RO-06. Gateway integration gate: owner approval of Razorpay checkout versus dynamic UPI QR.

### RO-11 — Add loyalty enrollment, card access, stamps, and exploratory measures

- **Scope:** Universal loyalty offer for eligible first-time diners, email OTP enrollment/card viewing/redemption, stamp ledger, and non-causal pilot reporting.
- **Acceptance criteria:**
  1. Offer all eligible first-time primary phone numbers the card; customer can accept or decline.
  2. A customer who declines may enroll on a later visit; create a card only after verified email is linked to phone.
  3. Customer enters phone and verifies email OTP to view card or redeem; no customer login/registration.
  4. Stamps issue only after qualifying paid bills, at most one per primary phone per day; idempotency prevents duplicate stamps/redemptions.
  5. Reward details, minimum bill, expiry, and related data deletion remain configuration/open decisions; do not invent values.
  6. Report offer acceptance, enrolled-diner 60-day returns, stamps, redemptions, order completion, and ratings as observations only. Do not compare self-selected enrolled/non-enrolled groups causally.
  7. No card/no-card assignment, fixed-group behavior, 10-point lift test, guardrails, intention-to-treat, or mixed-group analysis in Version 1. Future controlled pilot is a separate optional epic after fresh approval.
- **Per-ticket context:** PRD Pilot objective, Loyalty, Success Metrics; Architecture §4 and §7. Seams: primary-diner lookup, paid-bill event, email OTP, append-only stamp ledger.
- **Suggested files:** `apps/api/src/modules/loyalty/**`, `apps/web/src/features/loyalty/**`, pilot reports. **Estimate:** ~800–1,300 lines.
- **Depends on:** RO-02, RO-03, RO-10.

### RO-12 — Implement restaurant-scoped multilingual AI ordering adapter

- **Scope:** Text chat in Hindi, Hinglish, Bengali, and English as an additional ordering path. The AI may propose only real menu items and cannot directly mutate a cart.
- **Acceptance criteria:**
  1. Retrieve only relevant current menu data for the restaurant; do not send phone, consent, payment, or audit information.
  2. Model returns constrained intent, localized reply, item IDs, and modifiers; backend verifies all IDs, prices, availability, modifiers, and verified kitchen allergen tags.
  3. Customer confirms every cart change; tap-to-order remains available if model call fails or is uncertain.
  4. AI cannot write to database, invent menu items/ingredients, promise allergen safety, or take payment.
  5. Provider-independent adapter supports benchmark fixture runs and logging limited to safe operational metadata.
  6. Implement no external provider until selected after the pitch and terms are checked for retention, training, deletion/zero-retention, processing location, and subprocessors. Use dummy data, including allergy prompts, only.
- **Per-ticket context:** PRD Guest ordering; Architecture §8. Seam: retrieval/model adapter and validated intent boundary.
- **Suggested files:** `apps/api/src/modules/ai-ordering/**`, `apps/web/src/features/ai-chat/**`, benchmark fixtures. **Estimate:** ~700–1,200 lines.
- **Depends on:** RO-04, RO-06, RO-07. Provider selection is an approval gate.

### RO-13 — Add audit, privacy controls, backups, and Recovery mode

- **Scope:** Audit/security events, approved data retention mechanisms, encrypted exports, deletion/reapplication process, and manual restore reconciliation mode.
- **Acceptance criteria:**
  1. Privileged actions record actor, tenant, action, target, time, and reason when relevant; ordinary application roles cannot alter audit history.
  2. Logs exclude secrets, OTPs, session tokens, payment payloads, and allergy detail; allergy-check audit records only completion, staff identity, and time.
  3. Export job excludes active allergy declarations and flagged allergy chat; emits an auditable success/failure result.
  4. Daily and weekly exports are encrypted before upload, stored privately over TLS, retained 30 days, and alert on failure; monthly and pre-pilot isolated restore drills are documented.
  5. Recovery mode pauses new online orders and automatic kitchen sends; shows restored open orders as “Needs check”; waiter checks every occupied table and kitchen, including potentially missing orders.
  6. Record each recovered order as not started/preparing/ready/served; never resend preparing/ready/served. Not-started orders require waiter confirmation and fresh allergy check; unclear states stay held until staff/customer confirm.
  7. Re-enter missing work as manual to avoid duplicate cooking; reconcile gateway payments, cash, loyalty redemption, and table codes before recovery completion.
  8. Only admin ends recovery after every table is checked; record who and when.
  9. Do not promise provider-side allergy deletion until Supabase/AI terms are verified; privacy notice reflects actual retention. No real allergy data in prototype.
- **Per-ticket context:** PRD Data retention/backups and outage procedures; Architecture §§9–10. Seam: audit, export/deletion service, recovery state gate in order/payment/table APIs.
- **Suggested files:** `apps/api/src/modules/audit/**`, `apps/api/src/modules/recovery/**`, `apps/api/src/jobs/exports/**`, operational runbooks. **Estimate:** ~900–1,500 lines.
- **Depends on:** RO-02, RO-05, RO-07, RO-09, RO-10, RO-11. Recovery policy remains owner-approval gated.

### RO-14 — Integrate approved payment gateway flow (approval-gated)

- **Scope:** Add Razorpay gateway execution after the owner selects Checkout or dynamic UPI QR and approves live payment credentials/plan. Static restaurant UPI QR remains out of scope.
- **Acceptance criteria:**
  1. Test-mode integration uses dummy bill data and sandbox credentials only until live pilot approval.
  2. Verify webhook signature against raw body, deduplicate provider event IDs, tolerate out-of-order events, and reconcile uncertain attempts through gateway status API.
  3. Mark paid only when gateway state matches the bill, exact amount, and payment ID; never trust browser return alone.
  4. Pending state blocks other attempts and bill edits; failed/expired enables another attempt or cash.
  5. Never expose gateway secrets in frontend, logs, or repository.
- **Per-ticket context:** PRD payment/admin rules; Architecture §6. Seam: gateway adapter and webhook inbox.
- **Suggested files:** `apps/api/src/modules/payments/providers/razorpay/**`, webhook routes, sandbox config. **Estimate:** ~500–900 lines.
- **Depends on:** RO-10. **Blocked until:** owner approves Razorpay Checkout versus dynamic UPI QR and payment launch conditions.

### RO-15 — Verify the integrated pitch prototype on phones

- **Scope:** Demonstrate the critical guest/staff/kitchen/admin flows against Vercel/Render default-domain setup using seeded dummy data and test payments only.
- **Acceptance criteria:**
  1. On real phones, login cookie works through the Vercel rewrite; logout/expiry work; WebSocket direct connection obtains one-time ticket and reconnects.
  2. Guest scans QR, enters phone and waiter code, browses tap menu, shares cart, confirms one order, and sees status updates.
  3. Waiter accepts; kitchen starts/marks ready; timer survives refresh and reconnect.
  4. Guest completes a sandbox payment flow or cash test flow; admin sees gross sales by method; no real charge occurs.
  5. Universal loyalty offer can be accepted/declined and later enrolled; email OTP card viewing/redemption uses dummy/test addresses.
  6. AI uses dummy menu/allergy fixtures only; tap-to-order works when chat is unavailable.
  7. Recovery mode procedure is rehearsed with an isolated dummy-data restore before any pilot.
  8. Known open approvals and post-pitch decisions are visible and no prototype screen implies live payments or verified phone ownership.
- **Per-ticket context:** PRD whole MVP and Architecture §§2, 5, 8, 10–11. Seam: complete deployment and end-to-end workflow.
- **Suggested files:** deployment configs, seed scripts, end-to-end test flows, demo runbook. **Estimate:** ~500–900 lines.
- **Depends on:** RO-01 through RO-13 for prototype paths; RO-14 only if sandbox integration is approved and in schedule.

## Dependency graph

```mermaid
graph TD
  RO01[RO-01 App foundation] --> RO02[RO-02 Tenant DB]
  RO02 --> RO03[RO-03 Staff auth]
  RO02 --> RO04[RO-04 Menu admin]
  RO03 --> RO04
  RO02 --> RO05[RO-05 Table sessions]
  RO03 --> RO05
  RO04 --> RO06[RO-06 Menu and cart]
  RO05 --> RO06
  RO03 --> RO07[RO-07 Orders and safeguards]
  RO05 --> RO07
  RO06 --> RO07
  RO03 --> RO08[RO-08 Live updates]
  RO05 --> RO08
  RO06 --> RO08
  RO07 --> RO08
  RO07 --> RO09[RO-09 Kitchen and service]
  RO08 --> RO09
  RO06 --> RO10[RO-10 Billing]
  RO02 --> RO10
  RO03 --> RO10
  RO10 --> RO11[RO-11 Loyalty]
  RO02 --> RO11
  RO03 --> RO11
  RO04 --> RO12[RO-12 AI chat]
  RO06 --> RO12
  RO07 --> RO12
  RO07 --> RO13[RO-13 Privacy and recovery]
  RO09 --> RO13
  RO10 --> RO13
  RO11 --> RO13
  RO10 --> RO14[RO-14 Gateway integration]
  RO01 --> RO15[RO-15 Phone demo]
  RO09 --> RO15
  RO11 --> RO15
  RO12 --> RO15
  RO13 --> RO15
  RO14 --> RO15
```

## Suggested execution order

- **Wave 1:** RO-01.
- **Wave 2:** RO-02.
- **Wave 3:** RO-03.
- **Wave 4 (parallel):** RO-04 and RO-05.
- **Wave 5:** RO-06.
- **Wave 6 (parallel):** RO-07 and RO-10.
- **Wave 7 (parallel):** RO-08, RO-11, and RO-12. RO-11 needs RO-10; RO-12 needs RO-07.
- **Wave 8 (parallel):** RO-09 and RO-13.
- **Wave 9:** RO-14 after payment-flow approval; RO-15 after prototype paths are integrated. RO-14 is optional for the pitch demo if the test payment adapter suffices.

## Deferred or gated work

- Future controlled card/no-card pilot is optional and outside Version 1; fresh sample-size and threshold approval is required.
- Live host/plan and AI model are decided after the pitch.
- AI provider terms must be verified before sending real allergy data or finalizing the privacy notice.
- Razorpay Checkout versus dynamic UPI QR requires owner approval; no static restaurant UPI QR.
- Minimum bill, reward details, card expiry, and aligned data deletion are decided after the pitch.
- Recovery mode and other proposed security/privacy policies require owner approval before use with real data.

