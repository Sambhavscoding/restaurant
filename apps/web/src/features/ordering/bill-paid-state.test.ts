import test from "node:test";
import assert from "node:assert/strict";
import type { BillDto } from "@restaurant/shared";
import { applyBillPaidEvent, reconcileLoadedBill } from "./bill-paid-state.js";

function makeBill(overrides: Partial<BillDto> = {}): BillDto {
  return {
    id: "bill-1",
    restaurantId: "rest-1",
    tableSessionId: "sess-1",
    subtotalPaise: 10000,
    taxPaise: 500,
    totalPaise: 10500,
    gstRateBps: 500,
    gstNotice: "dummy value, to be confirmed",
    status: "open",
    paidMethod: null,
    paidAt: null,
    billRequestedAt: null,
    cashCollectedAt: null,
    cashCollectedBy: null,
    hasPendingOnlineAttempt: false,
    hasPendingCashAttempt: false,
    attempts: [],
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
    ...overrides,
  };
}

test("bill.paid during first load clears loading, triggers silent reload, and never downgrades to open", async () => {
  let loading = true;
  let billPaid = false;
  let bill: BillDto | null = null;
  const loadAbortRef: { current: AbortController | null } = { current: null };
  let calls = 0;

  async function loadData(silent: boolean, fetchBill: () => Promise<BillDto | null>) {
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    if (!silent) loading = true;
    try {
      const loaded = await fetchBill();
      if (controller.signal.aborted) return;
      if (loaded?.status === "paid") billPaid = true;
      bill = reconcileLoadedBill(bill, loaded, billPaid);
    } finally {
      if (loadAbortRef.current === controller) {
        loading = false;
      }
    }
  }

  let resolveFirst!: (val: BillDto | null) => void;
  const firstLoad = loadData(false, () => {
    calls += 1;
    return new Promise((resolve) => {
      resolveFirst = resolve;
    });
  });

  assert.equal(loading, true);
  assert.equal(bill, null);

  // bill.paid arrives before the first load completes
  billPaid = true;
  loadAbortRef.current?.abort();
  loadAbortRef.current = null;
  loading = false;
  bill = applyBillPaidEvent(bill, "cash");

  assert.equal(loading, false);

  // Silent reload runs immediately after aborting the first load
  const silentReload = loadData(true, async () => {
    calls += 1;
    // Even if server still returns open momentarily, bill must stay paid
    return makeBill({ status: "open" });
  });

  resolveFirst(makeBill({ status: "open" }));
  await Promise.all([firstLoad, silentReload]);

  assert.equal(calls, 2);
  assert.equal(loading, false);
  assert.equal(bill?.status, "paid");
  assert.equal(bill?.paidMethod, "cash");
});

test("reconcileLoadedBill never downgrades an already-paid bill back to open", () => {
  const paid = makeBill({ status: "paid", paidMethod: "upi" });
  const staleOpen = makeBill({ status: "open", paidMethod: null, hasPendingOnlineAttempt: true });

  const result = reconcileLoadedBill(paid, staleOpen, true);
  assert.equal(result?.status, "paid");
  assert.equal(result?.paidMethod, "upi");
  assert.equal(result?.hasPendingOnlineAttempt, false);

  // Fresh open bill before payment is accepted normally
  assert.equal(reconcileLoadedBill(null, staleOpen, false)?.status, "open");
});
