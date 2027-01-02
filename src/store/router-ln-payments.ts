import { create } from "zustand";
import type { LightningPaymentStatus } from "../api/types";

export interface RouterLnPayment {
  hash: string;
  /** `submitting` until the pay request answers, so a remount cannot submit it again. */
  status: LightningPaymentStatus | "submitting";
}

// The router's last Lightning payment outlives its Tx tab, which unmounts when the tab
// switches; dropping it would stop the status checks and allow a second pay of the same
// invoice. Memory only: the node remains the record of what was paid.
interface RouterLnPaymentsState {
  payments: Record<string, RouterLnPayment | null>;
  set: (routerId: string, payment: RouterLnPayment | null) => void;
}

export const useRouterLnPaymentsStore = create<RouterLnPaymentsState>((set) => ({
  payments: {},
  set: (routerId, payment) => set((s) => ({ payments: { ...s.payments, [routerId]: payment } })),
}));
