import { TapMenuPanel } from "@/features/ordering/TapMenuPanel";

export default function TableMenuPage() {
  return (
    <main className="container">
      <header className="header">
        <h1>Menu</h1>
        <p>Browse dishes, filter by dietary/verified allergens, and add items to your table cart.</p>
      </header>
      <TapMenuPanel />
    </main>
  );
}
