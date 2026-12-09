import { KitchenAllergensPanel } from "@/features/kitchen/KitchenAllergensPanel";

export default function KitchenAllergensPage() {
  return (
    <main className="container">
      <header className="header">
        <h1>Kitchen — Allergen Verification</h1>
        <p>Verify dish allergen tags before they appear in guest allergen filters, or mark dishes sold out.</p>
      </header>
      <KitchenAllergensPanel />
    </main>
  );
}
