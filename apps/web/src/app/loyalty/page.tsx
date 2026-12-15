import { GuestShell } from "@/components/GuestShell";
import { LoyaltyCardPanel } from "@/features/loyalty/LoyaltyCardPanel";

export default function LoyaltyPage() {
  return (
    <GuestShell
      title="Loyalty Card"
      subtitle="Collect stamps & redeem rewards — no password needed"
    >
      <LoyaltyCardPanel />
    </GuestShell>
  );
}
