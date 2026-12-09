# Phone Demo Verification Runbook (RO-15)

## Pre-Demo Setup (Dummy Data & Test Payments Only)
1. Apply all migrations (`0001`–`0011`): `npm run db:migrate --workspace=@restaurant/api`
2. Seed dummy data (`bistro-demo`, `T1`–`T6`, dummy menu & staff): `npm run db:seed --workspace=@restaurant/api`
3. Verify Vercel `/api/*` rewrite (`apps/web/vercel.json`) points to the Render API URL (`render.yaml`), and `NEXT_PUBLIC_WS_URL` points directly to the Render `wss://` origin.

## Phone-by-Phone Verification Checklist
1. **Staff Auth & WebSocket Ticket (Phone 1 — Waiter, Phone 2 — Kitchen, Laptop — Admin):**
   - Sign in at `/staff/login` (HttpOnly cookie flows through Vercel `/api/*` rewrite).
   - Confirm `<ConnectionStatusBanner />` disappears once WebSocket connects via `POST /api/ws-tickets`.
   - Toggle airplane mode off/on and verify automatic reconnect + snapshot recovery; verify logout/deactivation revokes the socket (`4001`).
2. **Guest QR Join & Ordering (Phone 3 — Diner):**
   - Waiter opens Table `T1` on `/waiter` and shares the 4-digit code.
   - Diner scans `/join?qr=qr-t1`, enters dummy phone + 4-digit code, browses `/table/menu`, proposes an item in `/table/chat` (confirming manually), and submits `/table/cart`.
3. **Waiter Acceptance & Kitchen Timer (Phone 1 & Phone 2):**
   - Waiter accepts on `/waiter/orders`.
   - Chef clicks **Start Preparing** on `/kitchen`; reload the browser and confirm the server-stored `expectedReadyAt` countdown does not reset.
   - Chef clicks **Mark Ready** and tests **86 / Sold Out** on `/kitchen/allergens` (waiter receives live alert).
4. **Test-Only Settlement & Daily Sales (Phone 3 & Laptop):**
   - Diner views `/table/orders` bill + display-only equal split, initiates **Pay Full Bill via UPI (Test)**, and Admin reconciles/verifies on `/admin/billing` (or verifies Cash).
   - Confirm zero real charges occur, table code expires, and `/admin/billing` shows gross totals by method (`"external refunds not included"`).
5. **Accountless Loyalty OTP (Phone 3):**
   - Visit `/loyalty`, enter phone + test email, verify 6-digit email OTP, view stamps and observational pilot measures on `/admin/billing`.
6. **AI Fallback & Recovery Mode Rehearsal:**
   - Verify `/table/menu` remains usable if AI chat is unavailable, and rehearse entering/reconciling/exiting Recovery mode on `/admin/recovery`.
7. **Visible Prototype Gates:**
   - Confirm `/` clearly displays `PITCH PROTOTYPE · Data Mode: DUMMY · Payments: TEST_ONLY` and `Open Prototype Gates` (gateway choice, AI provider terms, live hosting, loyalty terms).
