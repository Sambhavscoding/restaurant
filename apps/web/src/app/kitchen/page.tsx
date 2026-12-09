import Link from "next/link";
import { KitchenShellPanel } from "@/features/kitchen/KitchenShellPanel";

export default function KitchenPage() {
  return (
    <main className="container">
      <header className="header">
        <h1>Kitchen — Live Queue (K1)</h1>
        <p>Live kitchen queue status, allergen verification, and 86/sold-out controls.</p>
      </header>
      <KitchenShellPanel />
      <section className="card" style={{ marginTop: "1rem" }}>
        <h2>Kitchen Tools</h2>
        <p style={{ marginBottom: "0.75rem" }}>
          Manage dish allergen verification and sold-out availability.
        </p>
        <Link href="/kitchen/allergens" className="badge">
          Open Allergen Verification &amp; 86 Controls →
        </Link>
      </section>
    </main>
  );
}
