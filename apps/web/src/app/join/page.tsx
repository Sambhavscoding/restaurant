import { Suspense } from "react";
import { GuestJoinCard } from "@/features/guest-join/GuestJoinCard";

export default function GuestJoinPage() {
  return (
    <main className="auth-page">
      <Suspense
        fallback={
          <article className="auth-card">
            <p className="meta">Loading table...</p>
          </article>
        }
      >
        <GuestJoinCard />
      </Suspense>
    </main>
  );
}
