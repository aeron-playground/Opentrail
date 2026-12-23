import type { ReactNode } from "react";

/** One line of a trade's `<dl>`: what it is, and how much. */
export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-line border-b py-3">
      <dt className="text-ink-2">{label}</dt>
      <dd className="min-w-0 text-right tabular-nums">{children}</dd>
    </div>
  );
}
