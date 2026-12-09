import { Suspense } from "react";
import { GuestJoinCard } from "@/features/guest-join/GuestJoinCard";

export default function GuestJoinPage() {
  return (
    <main className="container" style={{ maxWidth: "480px" }}>
      <header className="header">
        <h1>Join Table</h1>
        <p>Enter the 4-digit code provided by your waiter to start ordering.</p>
      </header>
      <Suspense fallback={<div className="card"><p>Loading table...</p></div>}>
        <GuestJoinCard />
      </Suspense>
    </main>
  );
}
