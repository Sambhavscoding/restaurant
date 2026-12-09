import { LoyaltyCardPanel } from "@/features/loyalty/LoyaltyCardPanel";

export default function LoyaltyPage() {
  return (
    <main className="container">
      <header className="header">
        <h1>Loyalty Card</h1>
        <p>Enroll or view your stamp card using your phone number and a one-time email code — no password needed.</p>
      </header>
      <LoyaltyCardPanel />
    </main>
  );
}
