"use client";

import React from "react";

interface ErrorBoundaryCardProps {
  title: string;
  description?: string;
  reset: () => void;
}

export function ErrorBoundaryCard({
  title,
  description = "Something went wrong loading this screen. Your data is safe on the server.",
  reset,
}: ErrorBoundaryCardProps) {
  return (
    <main className="mx-auto flex min-h-[60vh] max-w-md items-center justify-center p-6">
      <div
        role="alert"
        className="w-full rounded-xl border border-amber-200 bg-white p-6 shadow-sm"
      >
        <h1 className="text-lg font-semibold text-stone-900">{title}</h1>
        <p className="mt-2 text-sm text-stone-600">{description}</p>
        <div className="mt-5 flex gap-3">
          <button
            type="button"
            onClick={() => reset()}
            className="rounded-lg bg-stone-900 px-4 py-2 text-sm font-medium text-white hover:bg-stone-800"
          >
            Try again
          </button>
        </div>
      </div>
    </main>
  );
}
