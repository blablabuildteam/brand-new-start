import { ScoutMark } from "@/components/scout-mark";

/** Direct zichtbaar tijdens het openen van een desk-pagina (loading.tsx). */
export function DeskLoading({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-[100dvh] flex-col items-center justify-center gap-4 bg-[var(--bg,#f7f8fb)] px-6 text-center"
    >
      <ScoutMark className="h-12 w-12" tone="cobalt" animated />
      <div>
        <p className="text-sm font-semibold text-[var(--ink,#111827)]">{label} laden…</p>
        <p className="mt-1 text-xs text-[var(--muted,#6b7280)]">Je werkruimte wordt opgehaald.</p>
      </div>
      <div className="h-1 w-40 overflow-hidden rounded-full bg-[var(--line,#e5e7eb)]">
        <div className="desk-loading-bar h-full w-1/3 rounded-full bg-[var(--accent,#2f5bea)]" />
      </div>
      <style>{`
        .desk-loading-bar { animation: desk-loading 1.1s ease-in-out infinite; }
        @keyframes desk-loading { 0% { transform: translateX(-100%); } 100% { transform: translateX(300%); } }
        @media (prefers-reduced-motion: reduce) { .desk-loading-bar { animation-duration: 3s; } }
      `}</style>
    </div>
  );
}
