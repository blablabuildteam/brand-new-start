import Link from "next/link";
import { AppShell } from "@/components/app-shell";
import { BlablaLogo } from "@/components/blabla-logo";
import { PRODUCT } from "@/lib/product-brand";
import { opdrachtgeversOnly } from "@/lib/client-scope";

export const metadata = {
  title: `Hoe het werkt — ${PRODUCT.name}`,
  description: "Van een vage post van een ander bureau naar een gesprek met de hiring manager.",
};

type Step = { t: string; href: string; d: string; you: string };

function steps(locked: boolean): Step[] {
  return [
    {
      t: "Recruiter feed",
      href: "/leads",
      d: "Scout leest de posts van de bureaus en recruiters die je volgt: “een klant van mij zoekt…”. Bij elke nieuwe post zoekt Scout zelf wie de opdrachtgever is, uit de tekst, eerdere posts van die recruiter, de vacature op de site van het bureau en vacatures die werkgevers zelf online hebben.",
      you: "Klopt de naam? ✓ Naar Kansen. Niet zeker? Kies een van de voorgestelde namen of vul zelf in. Niets voor jou? ✕ en hij is weg.",
    },
    {
      t: "Jobboards",
      href: "/radar",
      d: "Vacatures die werkgevers zelf op LinkedIn en Indeed zetten, in jouw functies. Bureaus filteren we eruit. De kans-score (0–100%) stijgt als de vacature vers is, al lang openstaat of als er meer rollen tegelijk open zijn.",
      you: "Vanaf 55% staat de werkgever vanzelf op Kansen.",
    },
    {
      t: "Kansen",
      href: "/kansen",
      d: "Elke opdrachtgever wordt een kans, gegroepeerd op de volgende stap: manager zoeken → mail/tel ophalen → benaderen.",
      you: "Jij klikt de knop in de rij, Scout doet het zoekwerk. Na je bericht of belletje zet je de kans op Gecontacteerd, en later op Gewonnen.",
    },
    locked
      ? {
          t: "Bericht",
          href: "/regie",
          d: "Komt na de demoperiode: per kans een eerste bericht of belscript aan de hiring manager, klaar om te versturen.",
          you: "Tot dan benader je de manager zelf, met naam, mail en telefoon van Kansen.",
        }
      : {
          t: "Bericht",
          href: "/regie",
          d: "Een concept aan de hiring manager, op basis van de opdracht.",
          you: "Jij kopieert en verstuurt zelf. Er gaat nooit iets automatisch de deur uit.",
        },
  ];
}

const SOURCES = [
  { t: "Recruiter-posts", d: "LinkedIn-posts van de bureaus en recruiters die je volgt" },
  { t: "Jobboards", d: "Vacatures die werkgevers zelf plaatsen op LinkedIn Jobs en Indeed" },
  { t: "Open web", d: "De site van het bureau, werken-bij-pagina’s en eerdere vacatures, om de opdrachtgever te bevestigen" },
] as const;

export default function MethodePage() {
  const autoSync = process.env.AUTO_SYNC?.trim() === "1";
  const STEPS = steps(opdrachtgeversOnly());
  return (
    <AppShell title="Hoe het werkt" subtitle="Van vage post naar hiring manager">
      <main className="ws-shell ws-shell--page">
        <section className="mb-6 max-w-2xl">
          <h2 className="text-[1.35rem] font-semibold leading-snug text-[var(--ink)]" style={{ fontFamily: "var(--display)" }}>
            Andere bureaus posten de opdracht. Scout vertelt je voor wíe.
          </h2>
          <p className="mt-2 text-sm leading-relaxed text-[var(--muted)]">
            Elke dag zetten bureaus vacatures online zonder klantnaam. Wie als eerste de hiring manager spreekt, maakt
            de meeste kans. Scout zoekt de opdrachtgever en de manager, jij houdt de regie.
          </p>
        </section>

        <section className="mb-6 max-w-2xl rounded-md border border-[var(--line)] bg-[var(--surface)] px-4 py-3 sm:px-5">
          <h2 className="text-base font-semibold" style={{ fontFamily: "var(--display)" }}>
            Elke dag
          </h2>
          <p className="mt-1 text-sm leading-relaxed text-[var(--ink)]/85">
            {autoSync
              ? "Elke ochtend vroeg haalt Scout nieuwe posts en vacatures op en zoekt bij elke nieuwe post de opdrachtgever. Rond 7:00 staat alles klaar (’s zomers rond 8:00). Zelf syncen hoeft niet; wat al gevonden is blijft staan."
              : "Nieuwe posts en vacatures komen binnen zodra je synct (op Sync). Eén keer per dag is genoeg; wat al gevonden is blijft staan."}
          </p>
        </section>

        <section className="mb-6 overflow-hidden rounded-md border border-[var(--line)] bg-[var(--surface)]">
          <div className="border-b border-[var(--line)]/80 px-4 py-3 sm:px-5">
            <h2 className="text-base font-semibold" style={{ fontFamily: "var(--display)" }}>
              In vier stappen
            </h2>
          </div>
          <ol className="divide-y divide-[var(--line)]/80 text-sm">
            {STEPS.map((row, i) => (
              <li key={row.t} className="flex gap-3 px-4 py-3.5 sm:px-5">
                <span
                  className="mt-0.5 grid h-6 w-6 shrink-0 place-items-center rounded-full bg-[var(--ink)] text-[0.7rem] font-bold text-[var(--surface)]"
                  style={{ fontFamily: "var(--mono)" }}
                >
                  {i + 1}
                </span>
                <span className="min-w-0">
                  <Link href={row.href} className="font-semibold text-[var(--ink)] no-underline hover:underline">
                    {row.t}
                  </Link>
                  <span className="mt-0.5 block text-[var(--ink)]/80">{row.d}</span>
                  <span className="mt-1 block text-[0.78rem] text-[var(--muted)]">
                    <strong className="font-semibold text-[var(--ink)]">Jij:</strong> {row.you}
                  </span>
                </span>
              </li>
            ))}
          </ol>
        </section>

        <div className="mb-8 grid gap-4 md:grid-cols-2">
          <section className="rounded-md border border-[var(--line)] bg-[var(--surface)] px-4 py-3 sm:px-5">
            <h2 className="mb-2 text-base font-semibold" style={{ fontFamily: "var(--display)" }}>
              Wat Scout leest
            </h2>
            <ul className="space-y-2 text-sm">
              {SOURCES.map((s) => (
                <li key={s.t}>
                  <strong className="text-[var(--ink)]">{s.t}</strong>
                  <span className="block text-[var(--muted)]">{s.d}</span>
                </li>
              ))}
            </ul>
          </section>
          <section className="rounded-md border border-[var(--line)] bg-[var(--surface)] px-4 py-3 sm:px-5">
            <h2 className="mb-2 text-base font-semibold" style={{ fontFamily: "var(--display)" }}>
              Wat jij in de hand houdt
            </h2>
            <ul className="space-y-2 text-sm text-[var(--ink)]/85">
              <li>Er gaat nooit iets automatisch de deur uit: contact met een manager loopt via jou.</li>
              <li>Elke opdrachtgever komt met een zekerheid in %, het bewijs en wat je nog kunt checken.</li>
              <li>Jij bevestigt: niets komt op Kansen zonder jouw ✓ (behalve sterke jobboard-vacatures).</li>
              <li>Er is een dagbudget, dus de kosten lopen nooit uit de hand.</li>
            </ul>
          </section>
        </div>

        <a
          href="https://blablabuild.com"
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 text-xs text-[var(--muted)] no-underline"
        >
          Tool gebouwd door <BlablaLogo className="h-4 w-4" />
          <span className="font-semibold text-[var(--ink)]">blablabuild</span>
        </a>
      </main>
    </AppShell>
  );
}
