"use client";

import React from "react";
import { ErrorBoundaryCard } from "@/components/ErrorBoundaryCard";

export default function TableError({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <ErrorBoundaryCard
      title="Could not load your table screen"
      reset={reset}
    />
  );
}
