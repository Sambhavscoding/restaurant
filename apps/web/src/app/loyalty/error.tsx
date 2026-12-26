"use client";

import React from "react";
import { ErrorBoundaryCard } from "@/components/ErrorBoundaryCard";

export default function LoyaltyError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <ErrorBoundaryCard
      title="Could not load your loyalty card"
      reset={reset}
    />
  );
}
