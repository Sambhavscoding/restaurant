import type { BillDto } from "@restaurant/shared";

/**
 * Applies a realtime `bill.paid` event to the currently loaded bill without
 * clearing an already-loaded bill snapshot.
 */
export function applyBillPaidEvent(
  prev: BillDto | null,
  paidMethod: BillDto["paidMethod"]
): BillDto | null {
  if (!prev) return prev;
  return {
    ...prev,
    status: "paid",
    paidMethod: paidMethod ?? "cash",
    hasPendingOnlineAttempt: false,
  };
}

/**
 * Reconciles a bill fetched from the API with the current client state so a
 * bill that has already been marked paid (via realtime event or earlier fetch)
 * can never be downgraded back to open.
 */
export function reconcileLoadedBill(
  prev: BillDto | null,
  loaded: BillDto | null,
  billAlreadyPaid: boolean
): BillDto | null {
  if (prev?.status === "paid" && loaded?.status !== "paid") {
    return prev;
  }
  if (billAlreadyPaid && loaded && loaded.status !== "paid") {
    return {
      ...loaded,
      status: "paid",
      paidMethod: prev?.paidMethod ?? loaded.paidMethod ?? "cash",
      hasPendingOnlineAttempt: false,
    };
  }
  return loaded;
}
