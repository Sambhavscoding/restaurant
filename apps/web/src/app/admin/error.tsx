"use client";

import React from "react";
import { ErrorBoundaryCard } from "@/components/ErrorBoundaryCard";

export default function AdminError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <ErrorBoundaryCard
      title="Could not load the admin screen"
      reset={reset}
    />
  );
}
