# Restaurant QR Ordering and Loyalty System — PRD

**Status:** Draft for owner review  
**Product scope:** One independent dine-in restaurant with 15–20 tables  
**Pilot:** Exploratory universal loyalty-card offer for eligible first-time phone numbers; no no-card comparison group

## Problem Statement

Independent restaurants with 15–20 dine-in tables may struggle to bring guests back, especially on slow days and during off-peak hours when tables sit empty. The owner or manager feels the impact as fewer repeat visits and lower sales. The size and frequency of this problem have not yet been measured for the target restaurant.

Inconsistent waiter service is a secondary problem. Paper or memory-based ordering and handoffs can contribute to missed or incorrect orders, wrong-table deliveries, slow responses, billing errors, and difficulty explaining dishes or understanding a guest's language. These can lead to wasted food, replacements, lost bills, slower table turnover, and unhappy guests. The frequency and financial cost are unmeasured.

## Evidence

- **Observed context supplied for this PRD:** Target restaurants commonly take orders on paper or from memory, hand orders to the kitchen, and prepare bills at a counter or in a POS. Training helps, but service quality can vary between staff and during rush periods.
- **Unmeasured assumption:** Service mishaps reduce revenue and increase costs. A suggested estimate is mishaps per day × average loss per mishap × 30. For example, 5 mishaps per day at ₹150 each would imply ₹22,500 per month; these inputs are illustrative, not measured evidence.
- **Unvalidated premise:** Guests already use QR codes for UPI, and text AI can support Hindi, Hinglish, Bengali, and English. These are reasons to test the experience, not proof that guests or owners will adopt it.
- **Product constraint:** Guests encounter the QR system after arriving at the restaurant. Version 1 is intended mainly to encourage repeat visits; it cannot reliably promise new-customer acquisition. The claim that AI chat will make the restaurant stand out or attract guests remains an assumption to test.
- **Needed baseline:** Current repeat visits, order completion, guest experience, average bill, and monthly orders are not measured yet.

## Thesis (Why Build It)

Give independent dine-in restaurants a memorable, easy-to-understand way to order and a reason for guests to return. A simple loyalty program is the main bet for improving repeat visits during slow periods. Local-language AI chat is an additional ordering path that may help the restaurant stand out; the tap-to-order menu remains a complete alternative. Waiters continue accepting orders and providing personal service.

QR ordering alone is not a meaningful differentiator. The product must demonstrate that local-language ordering and a reliable return-visit incentive make the experience better for guests and more valuable to the restaurant. Fewer service mistakes are a secondary benefit, not the primary product promise.

## Pilot objective

**Proposed Version 1 pilot:** Run a universal-offer exploratory pilot. Every eligible diner is offered the loyalty card and may accept or decline. A customer who declines may enroll on a later visit. Measure offer acceptance, the share of enrolled diners who return within 60 days, stamps earned, redemptions, order completion, and experience ratings. Report the results as observations only. Since enrollment is self-selected, enrolled and non-enrolled diners are not a fair comparison; do not claim the card caused any change.

**Proposed period from the prior plan:** enroll for 60 days, then allow 60 days of follow-up after the last enrollee. This duration is not yet owner-approved.

**Future controlled pilot (optional; not part of Version 1):** Randomly assign primary phone numbers to card or no-card groups and keep assignments fixed until the pilot ends. A no-card diner may enroll only after the pilot ends. Set sample size, success thresholds, and guardrails only after observing the return rate and getting fresh approval. The earlier 10-point lift test, comparison-based guardrails, intention-to-treat and mixed-group analyses do not apply to the Version 1 exploratory pilot.

“First-time” means no prior eligible paid visit is recorded under the normalized phone number in this restaurant’s database. It does not prove that the person has never visited using a different number or an unrecorded visit. The waiter-provided table code confirms access to the table only; it does not verify phone ownership.

The primary observation unit is the primary phone number that starts the table’s first order. Other diners at the table are not separate pilot participants unless they later become the primary diner on another visit. At billing, show the same prompt to confirm or correct that number for every eligible diner. An unrecorded return counts as no recorded return; number changes and entry errors can cause undercounting.

## Target User & JTBD

- **Primary user and buyer:** Owner or manager of a single independent restaurant with 15–20 dine-in tables, especially when tables are empty and first-time guests are not returning.
- **Job to be done:** “When my tables are empty and customers aren't coming back, I want to give them a memorable ordering experience and a reason to return, so I can get more visits and sales.”
- **Other users:** Guests ordering and tracking a meal; waiters accepting orders and serving; kitchen staff preparing accepted orders.
- **Explicit non-users for version 1:** Delivery-only, takeaway-only, and cloud kitchens; chains and multiple outlets; locations with few repeat customers such as highway or transit stops; owners expecting guaranteed new-customer acquisition.
- **Operating constraints:** One independent restaurant, 15–20 dine-in tables, internet access, text AI chat in Hindi, Hinglish, Bengali, and English. Marketing messages require separate opt-in consent.

## MVP

### Guest ordering and service

- **[DRAFT — Single-Controller Update]** Each table session has **exactly one controlling guest** (the primary diner). The first guest to scan the table QR code, enter their phone number, and enter the waiter-provided four-digit table code becomes the controller in one atomic step (first committed request wins). Any other device that enters the code sees: *"This table is already being ordered by another guest. Please ask them or call a waiter."* and gets no menu or cart access. Only a waiter or admin can transfer control (with an audit log entry). **Normal expiry:** the code expires when confirmed payments cover the full bill. **Owner-approved exception:** a waiter or admin may replace the code only if it may be exposed or has hit the wrong-attempt limit. The old code stops working for new joins immediately; the existing controller's session, cart, orders, timer, and bill stay unchanged unless the waiter disconnects/revokes the controller (which removes controller access until a waiter re-enables control or transfers it). **Proposed protection:** five wrong attempts per device per table trigger a 15-minute block; 15 wrong attempts per table within 15 minutes stop new joins and alert the waiter. Also rate-limit by IP (looser for shared Wi-Fi).
- The controlling guest orders through either the tap-to-order menu or the additional text AI chat. Both paths support browsing and ordering; chat is available in Hindi, Hinglish, Bengali, and English. Voice is out of scope.
- Optional, skippable preferences include veg/non-veg/Jain and spice level. **Proposed allergy handling:** before ordering, the controller is prompted *"Does anyone at the table have allergies?"*. If any allergy is mentioned, hold the entire order in a visible pending-check state; do not send any item to the kitchen until the waiter checks with the kitchen, informs the customer, records the outcome, updates the order as agreed, and then accepts it. If safety is uncertain, the affected dish is not served to that diner. Ask about allergies again for each add-on order. The AI uses only kitchen-entered allergen tags, excludes dishes with unverified tags from allergen filters, and never promises a dish is safe.
- Sold-out items are hidden. The system may make one gentle, relevant suggestion, without pushy upselling.
- **[DRAFT — Single-Controller Update]** **Table cart permissions:** Only the controlling guest can browse the menu, use the AI chat, change the cart, submit orders and add-ons, make service requests, and see/pay the bill; a waiter or admin can edit or remove any unsent item (logged). Before sending, show once for that order: *"Once preparation starts, your order cannot be cancelled."* Sending locks that batch; later changes go through a waiter and become a new order. Each change carries `expectedVersion`; reject stale changes (`409 CART_VERSION_CONFLICT`), reload the cart, and ask the controller to retry. Submit uses a unique idempotency key so retries or concurrent submits create only one order.
- A phone number is required to start the table order and is used as the primary diner key for visit matching and stamps. It is unverified in the prototype; the waiter table code also does not verify phone ownership. A mistyped or shared number can misattribute visits or stamps. Email OTP protects loyalty-card access but does not prove phone ownership. Use dummy data only for the prototype. Add phone OTP verification before relying on visit history or stamps with real customers. At billing, show a masked-number confirmation and allow correction. Marketing consent is separate and unticked; phone collection is not marketing consent.
- Guest order status is Sent → Accepted → Preparing → Ready → Served, with Allergy check pending when a customer mentions an allergy and Cancelled as a terminal status. When kitchen preparation starts, show a timer. If it expires, show “almost ready” with an updated time.
- During a meal, guests can add items or repeat an item. A waiter must accept each add-on. Guests can call a waiter or request water, tissues, cutlery, or cleaning.
- “Ask for bill” shows the bill on the guest screen. The full bill is paid in one payment by cash, UPI, or card; partial payments and mixing methods are not supported. Equal split only displays each diner’s share and never creates separate payments. While an online payment is pending, block other payment attempts and bill changes until it is confirmed successful, failed, or expired. The table code expires when full payment is confirmed.
- After payment, offer loyalty-card enrollment to every eligible first-time phone number. Create/activate a card only for customers who choose it by entering an email address and verifying it through a one-time code. Link that email to the primary phone number. **Proposed:** to view the card or redeem a reward, the customer enters the phone number and verifies a one-time code sent to the linked email. No customer account or password is needed. An optional Google review button and private feedback box are offered to everyone together. Rewards and discounts never depend on a review, and the review option is not limited to happy guests.
- **Proposed allergy-data limits:** do not store allergy details in customer profiles or phone records or prefill them on later visits. Keep allergy details only temporarily for the active shared order and show them only to the assigned waiter and kitchen while the order is active. Delete them when the order is served or cancelled; do not copy them to logs, reports, or analytics. Delete chat text containing allergy details at the same time and exclude temporary allergy data from backup exports. The audit record stores only that the waiter completed the allergy check, with the waiter’s name and time.

### Waiter operations

- Individual staff logins identify who accepted, edited, moved an order, or marked a payment. Waiters have assigned tables. **Only a waiter can accept orders; there is no admin backup.** Accepted orders go to the kitchen and admin dashboard.
- Table status is Empty → Occupied → Bill requested → Needs cleaning → Empty. The waiter seats guests at an empty table and gives them the code.
- **Proposed table move:** A waiter or admin may move a party only to an empty table. Move the code and dining session with the party; the code does not change. Joined phones update to the new table number, and new guests scan the new table QR and enter the same code. The old table QR plus that code must not join the session. Move cart, orders, timer, bill, and join lockout together; moving does not reset attempt limits. Two active sessions cannot share a code. The old table becomes Needs cleaning and Empty after the waiter marks it clean; it gets a new code for its next party. Save the move as one transaction; if the destination is no longer empty, move nothing.
- Waiters can add or remove items for unavailability or guest requests before preparation starts, with every change shown to the guest. **Proposed:** once preparation starts, no guest or waiter can remove items from that order. New items can still be added as a separate order.
- Ready status notifies the waiter, who delivers the food and marks it Served.
- Calls, quick requests, and cash-collection requests alert the assigned waiter first. If there is no response in about two minutes, alert all waiters and the admin.
- After full payment, the table becomes Needs cleaning. The waiter marks it Empty after cleaning.

### Shared kitchen screen

- One shared kitchen screen receives only waiter-accepted orders, oldest first.
- Tickets show table number, order time, items, quantities, notes, and highlighted allergies, including allergies associated with later add-on orders. **Proposed:** a cancelled ticket remains visibly marked CANCELLED with an alert until the chef acknowledges it.
- Add-ons appear as new, clearly marked tickets. Waiter edits and table moves update the ticket with a visible changed mark.
- Starting preparation starts the customer's timer, prefilled from the menu prep time; the chef can edit or extend it.
- Ready notifies the waiter. The chef can mark an item sold out, hiding it from the menu and alerting the waiter.
- New and changed tickets have a sound or visual alert. The screen shows a clear warning if its connection is lost.

### Admin, menu, and billing

- Admin functions in version 1:
  - Add and edit tables and generate their QR codes; view live table status; move guests to an empty table; create named staff accounts using each person’s email, assign roles, and assign waiters to tables. Staff cannot self-register. **Proposed staff sign-in:** a pre-provisioned staff member enters their email, receives a one-time code through Resend, and receives a backend-managed session after verification. The session token is random, stored only as a hash in Supabase, and sent in a Secure, HttpOnly cookie; it ends after 12 hours, logout, or deactivation. Protect cookie requests against CSRF. The first admin is created through a one-time setup script. Resend OTP is separate from loyalty email verification. **Proposed OTP security settings:** six digits, expires after 10 minutes, single-use, and stored hashed. Five wrong attempts invalidate it. Resend after 60 seconds; maximum 3 sends per 15 minutes and 5 per day per email, with device/IP limits. A new code invalidates the old one. Alert before the provider quota runs out.
  - Add, edit, and remove menu categories and items with price and prep time; mark items available or sold out; maintain dietary and allergen tags, with allergen tags marked verified only after a kitchen check.
  - View each table's running bill, including add-ons and removals; configure and show GST and other charges; view an equal-split display of each person’s share (display only); verify cash and mark it paid; view online payment status and resolve failed or stuck payments, recording a reason. **Proposed payment flow:** UPI uses only gateway-created payments (Razorpay Checkout or Razorpay dynamic UPI QR); do not offer the restaurant’s static UPI QR. Mark online payments paid only after a verified webhook or gateway status check matches the bill, amount, and payment ID. The admin can never manually mark an online payment paid. Cash remains admin-verified.
  - View order progress and receive escalated waiter calls. See loyalty redemptions applied to bills, configure the minimum bill, rewards, and expiry when decided, view private feedback and experience ratings, and export pilot data (first eligible visit, card offer/activation, visit dates, order completion, and ratings).
  - View daily paid-sale counts and gross amounts collected by cash, UPI, and card. Count each fully paid bill once and attribute it to its single payment method, and exclude unpaid, cancelled, failed, or unverified payments. Label the report “external refunds not included”; version 1 does not track refunds. Show pending and failed online payments separately from completed sales.
- The admin dashboard receives accepted orders and escalated alerts and supports table moves. Only the admin marks cash paid. UPI and card payments are marked paid after gateway confirmation that matches the bill, amount, and payment ID. To resolve a stuck online payment, the admin requests a gateway status recheck: confirmed paid is marked paid automatically; confirmed failed or expired allows another online attempt or cash; pending or unknown remains pending and unpaid. The admin can never manually mark an online payment paid. While an online payment is pending, block cash and all other payment attempts; after a failed or expired result, another attempt or cash may be recorded. The waiter records cash collected and the amount; the admin verifies it.

### Loyalty program and pilot

- Look up the primary diner’s normalized phone number in the restaurant’s database when the table visit starts. The phone number is the key for finding an existing card and identifying a first eligible visit. A new number is only “first-time” in the system; the number is not phone-owner verified.
- After the first eligible paid bill for a number with no prior eligible paid visit, offer enrollment to that customer. Create/activate a card only if the customer chooses to get it by entering an email address. The customer verifies the email by OTP; link the verified email to the phone number. This does not verify phone ownership. No customer account or password is needed.
- If the customer declines to provide an email, record that the card offer was declined/not activated. Do not change eligibility or pretend that the card was delivered. If the customer provides an email, create the card at 2/10. Later paid visits add one stamp if the bill meets a minimum amount, with a maximum of one stamp per phone number per day. An equal split bill earns one stamp for the primary number.
- When an existing phone number is found, retrieve its existing card and do not create a duplicate. A customer who declined may enroll on a later visit.
- There is a small reward at 5/10 and a main reward at 10/10. **To be decided after the pitch:** reward details and minimum bill. A customer may redeem an already-earned reward at checkout after verifying the email linked to the card with a one-time email code. Resend OTP is used only for loyalty email verification/card redemption, never for staff access. The admin sees it applied on the bill. After the main reward is redeemed, the next card starts at 2/10. The card expires after a period without a visit; **to be decided after the pitch:** the expiry period and related data-deletion period, both shown clearly to the guest once set.
- For Version 1, offer the card to every eligible diner; each may accept or decline, and a customer who declines may enroll on a later visit. Record offer acceptance, enrolled diners returning within 60 days, stamps, redemptions, order completion, and experience ratings. Report observations only; self-selected enrolled and non-enrolled diners are not a fair comparison, and results do not establish causation. Random assignment, the 10-point lift test, comparison-based guardrails, intention-to-treat and mixed-group analyses are excluded from Version 1. See the optional future controlled pilot above.
- **Proposed duration:** 60 days of offers plus 60 days of follow-up for the last eligible first-time number. This timing remains subject to approval.
- Staff explanation draft: “We offer a loyalty card to new customers. After your bill is paid, you can enter an email if you want us to send the card. Your email is for the card, and marketing messages require separate consent.” Keep the visit phone-number notice accurate; the number is required to start a QR order and is not an SMS-verified phone identity.
- **Proposed billing confirmation wording:** “We have this number for your visit: ••••1234. Is it correct?” Offer Confirm and Change to all eligible diners. Keep marketing consent separate and unticked. Finalize the notice and consent text before launch.

### Internet outage procedures

- The product has no offline mode. During an outage, customer and staff screens show “connection lost” and never show an unsent order as sent.
- Waiters take new orders on numbered manual slips, one copy for the kitchen and one for billing. The admin bills manually using a printed price list and any bill details noted before the outage. Guests pay by cash for the manual outage workflow. If a gateway-backed UPI/card payment is accepted outside the app, record it on the slip as unconfirmed and do not mark it paid in the app until gateway confirmation is available. The proposed V1 flow does not use a restaurant-owned UPI QR; any such manual verification flow requires an explicit owner change before use. Guests call waiters in person.
- After service returns, staff check existing orders against kitchen and billing slips before continuing, to avoid duplicates. A waiter enters unfinished slip orders and marks them manual so they are not cooked again. The admin records manual bills and payments with the slip number. Unclear online payments are checked with the gateway before collecting again.
- With the guest's consent, note the phone number on the slip so the admin can record the visit and any stamp later using the original date. Do not redeem rewards during an outage because the card balance cannot be checked. Flag these visits and report the outage separately when judging order completion.
- The restaurant accepts that orders and bills may be unavailable during an internet outage; a backup mobile connection can reduce this risk.

### Cancellations and discounts

**Proposed cancellation rules:**

- Only the admin can cancel a whole order, with a reason. Cancellation is allowed only before preparation starts. Any successful payment or pending online payment on the table bill blocks cancellation. Failed or expired attempts do not block it once all attempts are terminal.
- Once the chef taps “Start preparing,” the order cannot be cancelled by anyone; enforce this on the server. Before the customer places the order, show once for that order: “Once preparation starts, your order cannot be cancelled.” Do not show another cancellation-condition notice when preparation starts. If cancellation is blocked, show the reason to the admin only.
- If cancelled before preparation, notify the guest and waiter, mark the kitchen ticket CANCELLED with an alert until the chef acknowledges it, remove the order from the bill, and show the customer the terminal order status “Cancelled.” Keep the record, reason, acting user, and time. A cancelled order earns no stamp and uses no reward.
- If cancellation and “Start preparing” happen at the same time, the first change saved wins. If cancellation is blocked, show the reason to the admin only; update the other screen to the saved order state without showing the customer a cancellation-condition explanation.
- Once preparation starts, neither guests nor waiters may remove items from that order. New items may be sent as a new order.
- Discounts are out of scope for version 1. Loyalty redemption requires email OTP verification for the email linked to the card. Paid orders cannot be cancelled in the system; refunds are out of scope and must be handled manually.

### Data retention and backups (Proposed)

- **Proposed billing retention:** keep bills and payment records for 72 months from the due date of the annual GST return for that financial year, longer if there is an appeal or investigation. Accountant confirmation is required before launch.
- Customer phone, customer email, and loyalty data: deletion/anonymization timing is open and must be set after the pitch together with the loyalty-card expiry period.
- **Proposed marketing withdrawal:** stop messages immediately. Keep a minimal suppression record containing a keyed phone-number hash, restaurant, withdrawal date, and source, used only to prevent further marketing. Keep it while the restaurant runs marketing and review it yearly; it is an exception to the final inactive-customer deletion period, which is still to be decided after the pitch. Any new opt-in requires fresh consent.
- **Proposed deactivated-staff retention:** revoke access and sessions immediately. Delete the staff email from the app after 90 days unless there is an open dispute or investigation. Keep the internal staff ID and name with audit entries for one year, or longer when the entries form part of required billing records.
- AI chat text is retained for 30 days, except chat text containing allergy details, which is deleted when the related order is served or cancelled. Security and general audit logs are retained for at least one year; audit evidence needed to support bills/payment records follows the bill/payment retention period. The separate pilot-analysis dataset is anonymized within 90 days after final analysis.
- **Proposed allergy recovery after restore (approval needed):** Enter a recovery state and reconcile all nonterminal orders against kitchen/service status before resuming live actions. Any open order held for an allergy, or whose state may have changed since the backup, stays out of the kitchen until the waiter asks the customer and checks again. If it may already have been cooked or served, staff must check before acting to avoid duplicate preparation. Do not promise deletion everywhere: Supabase backups and the selected AI provider may retain data under their own terms. Verify those terms and disclose actual retention in the privacy notice. Do not finalize that notice or send real allergy data until provider terms are verified. Prototype testing uses dummy data, including dummy allergy data.
- **Proposed backup encryption and retention:** encrypt every daily and weekly export before upload using an established tool such as age with public-key encryption. The backup job holds only the public key; keep the private key offline, with a second secure copy held by an authorized person. Never store the private key with backups or in the code repository. Upload over TLS to private storage with restricted access. Delete backups after 30 days and alert on failed backups. Test decryption and restore monthly and before the pilot. If a key may be exposed, replace it and re-encrypt or delete affected backups. Exclude temporary allergy data from backup exports; after any restore, reapply deletion requests before restored data returns to service.

## Success Metrics


### Primary exploratory outcome

- **60-day repeat paid-visit rate:** enrolled primary phone numbers with a later-day paid visit within 60 days ÷ enrolled primary phone numbers with a full 60-day observation window. Report numerator, denominator, observed rate, and uncertainty range. Count a diner without a recorded return as no recorded return. This is descriptive and does not establish that the loyalty offer caused a change.

### Adoption and operational measures

- Loyalty offer acceptance: eligible first-time numbers that provide an email ÷ eligible numbers offered the card.
- Card activation: cards successfully linked to a verified email and primary phone number.
- Loyalty progress: cards reaching 5/10 and 10/10; reward redemptions.
- Order completion: orders marked Served ÷ orders accepted by a waiter. Report admin-cancelled orders as not completed and outages separately. Report as an observation, without applying comparison-based guardrails.
- Guest experience: after payment ask everyone, “How was your dining experience today?” (1 very poor to 5 very good). Report average, response count, response rate, and missing ratings without filling them in; do not apply comparison-based guardrails.
- Monthly orders, average bill, new Google reviews, and reported ordering issues, compared with available historical baselines and described without causal claims unless a valid comparison design is later approved.

## Non-goals

- Voice AI, including mixed-language speech.
- Split bills by item, or mixing cash and online methods within an equal split.
- Other marketing campaigns or paid advertising.
- Delivery, takeaway-only, and cloud-kitchen workflows.
- Multiple outlets or restaurant chains.
- A promise of guaranteed new customers. The in-restaurant QR experience primarily supports repeat visits.
- Incentives, stamps, rewards, or discounts tied to Google reviews.
- Printed kitchen tickets as an app-generated backup; manual numbered slips are the confirmed outage procedure.
- Integration with an existing billing/POS system; no integration is planned for now.
- Offline operation; use the manual outage procedures above instead.
- Discounts and system refunds.

## Open Questions

- [ ] After the pitch, decide the minimum bill amount for earning a stamp.
- [ ] After the pitch, decide the 5-stamp and 10-stamp rewards, including whether the main reward is a specific item or a capped amount.
- [ ] After the pitch, decide the loyalty-card expiry period and the related data-deletion timing.
- [ ] If a future controlled pilot is pursued, set its sample size, success thresholds and guardrails after observing the return rate and obtaining fresh approval.
- [ ] Approve the proposed 60-day enrollment plus 60-day follow-up duration for the universal-offer exploratory pilot.


- [ ] Finalize the required-phone notice, masked billing confirmation, and staff explanation. Keep marketing consent separate and unticked; explain that the waiter table code does not verify phone ownership.
- [ ] Approve the proposed Resend email OTP flow/security settings, cancellation and allergy handling, table-code limits, data-retention schedule, and backup plan before launch.
- [ ] Approve the proposed Recovery mode procedure. Verify Supabase and AI-provider retention terms before any real allergy data; describe actual retention in the privacy notice.
- [ ] Approve the proposed backend-managed staff sessions, first-admin setup, CSRF protection, and Resend OTP limits. Confirm the 90-day staff-email deletion timing.


## Architecture Hand-off

Pitch prototype: use Vercel frontend and Render backend on their default domains, with a Vercel rewrite forwarding HTTP API calls so staff login cookies remain same-origin. WebSockets connect directly to Render using the single-use ticket. Test this on real phones. Use dummy data and test payments only. Hosting after the pitch remains open. Do not rely on unverified phone numbers for real customer visit history or stamps; add phone OTP before that use. The AI provider/model and live hosting are to be decided after the pitch.






