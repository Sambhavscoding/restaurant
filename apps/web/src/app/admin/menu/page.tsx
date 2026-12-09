import Link from "next/link";
import { AdminMenuPanel } from "@/features/admin/menu/AdminMenuPanel";

export default function AdminMenuPage() {
  return (
    <main className="container">
      <header
        className="header"
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: "1rem",
          flexWrap: "wrap",
        }}
      >
        <div>
          <h1>Admin — Menu &amp; Allergens</h1>
          <p>Manage multilingual categories, menu items, Hinglish search aliases, and availability.</p>
        </div>
        <Link href="/admin/setup" className="btn">
          &larr; Staff &amp; Table Setup
        </Link>
      </header>
      <AdminMenuPanel />
    </main>
  );
}
