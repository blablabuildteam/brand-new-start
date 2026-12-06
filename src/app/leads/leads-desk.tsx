"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { CompanyMark } from "@/components/company-mark";
import { RememberedFold } from "@/components/remembered-fold";
import { agencyLogoUrls } from "@/lib/company-logo";
import { BtnSpinner } from "@/components/btn-spinner";
import { ScoreChip } from "@/components/score-chip";
import { DismissButton } from "@/components/dismiss-button";
import { CompanyHideMenu, HiddenNote, type HideKind } from "@/components/company-hide-menu";
import { ResearchMeter } from "@/components/research-meter";
import { kansenHref, regieHref } from "@/lib/desk-links";
import { cachePeek } from "@/lib/client-cache";
import { DESK, hmSearchMessage } from "@/lib/desk-labels";
import { eurApprox, eurFormat, eurRange, SYNC_COST_PER_RUN, syncStillLocked } from "@/lib/costs";
import type { AgencyLead, LeadStatus } from "@/lib/opportunity";
import { huntSignals, type EvidenceOrigin } from "@/lib/end-client";
import { plainLinkedIn } from "@/lib/plain-text";
import { streamResearch } from "@/lib/research/client";
import { startingProgress } from "@/lib/research/progress";
import type { ResearchDepth, ResearchProgress } from "@/lib/research/types";

const MAX_PARALLEL_RESEARCH = 3;

type AiJob = {
  depth: ResearchDepth;
  progress: ResearchProgress;
  status: "queued" | "running" | "error";
  error?: string;
};

type Payload = {
  persistence?: "postgres" | "memory";
  watchlist: {
    id: string;
    name: string;
    note?: string;
    linkedinSlug?: string;
    recruiters: { name: string; title?: string; brand?: string; linkedinUrl?: string }[];
  }[];
  live: AgencyLead[];
  demo: AgencyLead[];
  /** Open posts die wegvallen omdat de eindklant als niet interessant is gemarkeerd. */
  parkedHidden?: number;
  sync?: {
    lastFeed: { at: string; kept: number; fetched: number; mode: string } | null;
    last: { at: string; channel: string; label: string } | null;
    checkedAt?: string | null;
    autoSync?: boolean;
    pending?: { name: string; agency: string }[];
    log?: {
      at: string;
      kept: number;
      fetched: number;
      mode: string;
      detail?: string;
      people: { name: string; agency?: string; window?: "week" | "year"; posts?: number }[];
      posts: string[];
    }[];
  };
};

function recruiterKey(agency: string, name: string) {
  return `${agency.trim().toLowerCase()}::${name.trim().toLowerCase()}`;
}

function timeAgoShort(iso: string) {
  const ms = Date.now() - new Date(iso).getTime();
  const m = ms / 60000;
  if (m < 1) return "zojuist";
  if (m < 60) return `${Math.round(m)}m geleden`;
  const h = m / 60;
  if (h < 48) return `${Math.round(h)}u geleden`;
  return `${Math.round(h / 24)}d geleden`;
}

const STATUS_NL: Record<LeadStatus, string> = {
  suggest: "Sterk voorstel",
  review: "Review",
  weak: "Te dun",
  confirmed: "Bevestigd",
  rejected: "Afgewezen",
};

const STATUS_HINT: Record<LeadStatus, string> = {
  suggest: "Hoge zekerheid (≥80%) — meestal veilig om te bevestigen",
  review: "Twijfelzone (45–79%) — check bewijs of kies een optie",
  weak: "Weinige signalen (<45%) — zelf invullen of AI opnieuw",
  confirmed: "Door jou bevestigd",
  rejected: "Afgewezen",
};

function factsLine(l: AgencyLead) {
  return [l.facts.location, l.facts.start, l.facts.duration, l.facts.hours, l.facts.stack.slice(0, 4).join(", ")]
    .filter((p): p is string => Boolean(p))
    .map((p) => plainLinkedIn(p))
    .join(" · ");
}

/** "16d" / "5u" — compact voor de rij; volledige tekst staat in het detail. */
function ageShort(l: AgencyLead) {
  if (!l.postedAt) return null;
  const ms = Date.now() - new Date(l.postedAt).getTime();
  if (Number.isNaN(ms)) return null;
  const h = ms / 3_600_000;
  if (h < 1) return "nu";
  if (h < 48) return `${Math.round(h)}u`;
  return `${Math.round(h / 24)}d`;
}

function postedLabel(l: AgencyLead) {
  if (!l.postedAt) return null;
  const t = new Date(l.postedAt).getTime();
  if (Number.isNaN(t)) return null;
  return `Geplaatst ${timeAgoShort(l.postedAt)}`;
}

const ORIGIN_NL: Record<EvidenceOrigin, string> = {
  post: "uit de post",
  web: "online gevonden",
  memory: "eerder bevestigd",
  history: "eerdere opdracht van deze recruiter",
  knowledge: "marktkennis",
};

function whyLine(lead: AgencyLead): string | null {
  const g = lead.guess;
  if (!g) return null;
  if (g.summary) return g.summary;
  if (g.source === "serp") return "De naam kwam terug in zoekresultaten die bij deze opdracht passen.";
  if (g.source === "deep") return g.report?.hypothesis || "Via diep onderzoek.";
  const top = g.evidence?.[0];
  if (top?.label) return top.label;
  if (g.report?.hypothesis) return g.report.hypothesis;
  return null;
}

/** Aanwijzingen = losse stukjes in de post die naar één organisatie kunnen wijzen. */
function cluesInPost(lead: AgencyLead) {
  const text = `${lead.title}\n${lead.summary || ""}`;
  const s = huntSignals({ title: lead.title, text });
  return [...s.project_signals, ...s.hard_signals, s.location.city || "", ...lead.facts.stack.slice(0, 2)]
    .filter(Boolean)
    .filter((v, i, a) => a.indexOf(v) === i)
    .slice(0, 4);
}

function clientExplain(lead: AgencyLead): { kind: "ok" | "thin" | "hunt"; why: string; short: string } {
  if (lead.status === "confirmed") return { kind: "ok", why: "Door jou bevestigd.", short: "" };
  if (lead.status === "rejected") {
    const why = lead.aiMiss?.notAssignment ? `Weggezet door AI — ${lead.aiMiss.detail}` : "Afgewezen.";
    return { kind: "ok", why, short: lead.aiMiss?.notAssignment ? "AI: geen opdracht" : "" };
  }
  const g = lead.guess;
  if (g && g.confidence >= 45) {
    return { kind: "ok", why: `${g.confidence}% · ${whyLine(lead) || "past bij de post"}`, short: "" };
  }
  if (lead.aiMiss) {
    return {
      kind: "thin",
      why: `AI heeft gezocht, geen zekere naam. ${lead.aiMiss.detail}`,
      short: "AI vond geen zekere naam — vul in als je hem kent",
    };
  }
  const clues = cluesInPost(lead);
  return {
    kind: "hunt",
    why: clues.length
      ? `Nog niet uitgezocht. Aanwijzingen in de post: ${clues.join(", ")}. Klik AI om de opdrachtgever te zoeken.`
      : "Nog niet uitgezocht. De post noemt geen naam; AI zoekt de opdracht online terug en kijkt naar eerdere klanten van dit bureau.",
    short: clues.length ? `Nog niet uitgezocht · ${clues.slice(0, 3).join(", ")}` : "Nog niet uitgezocht",
  };
}

function linkHost(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function isLinkedInPost(url: string) {
  try {
    const u = new URL(url);
    return u.hostname.includes("linkedin.com") && !u.pathname.includes("/jobs");
  } catch {
    return false;
  }
}

/** The public vacancy that actually names the client, when the bureau post does not. */
function proofVacancy(lead: AgencyLead) {
  return lead.guess?.evidence.find((e) => e.origin === "web" && e.url && e.weight >= 80) || null;
}

function WhyBlock({ lead }: { lead: AgencyLead }) {
  const g = lead.guess;
  if (!g?.evidence?.length) {
    return <p className="text-[0.78rem] leading-relaxed text-[var(--muted)]">{clientExplain(lead).why}</p>;
  }
  return (
    <div className="lead-why">
      <p className="lead-why__label">Waarom {g.name || "deze opdrachtgever"}?</p>
      {g.summary ? <p className="lead-why__summary">{g.summary}</p> : null}
      <ul className="lead-why__list">
        {g.evidence.slice(0, 4).map((e, i) => (
          <li key={i}>
            {e.origin ? (
              <span className={`lead-why__origin lead-why__origin--${e.origin}`}>{ORIGIN_NL[e.origin]}</span>
            ) : null}
            <span className="text-[var(--ink)]">{e.label}</span>
            {e.quote ? (
              <span className="lead-why__quote">
                “{e.quote.replace(/\s+/g, " ").normalize("NFKC").trim()}”
                {e.url ? (
                  <>
                    {" "}
                    <a href={e.url} target="_blank" rel="noopener noreferrer">
                      bron
                    </a>
                  </>
                ) : null}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      {g.contacts?.length ? (
        <div className="lead-why__contacts">
          <p className="lead-why__label">Mogelijke manager</p>
          <ul>
            {g.contacts.map((c) => (
              <li key={c.name}>
                <a
                  href={`https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${c.name} ${g.name}`)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  {c.name}
                </a>
                {c.title ? <span className="text-[var(--muted)]"> · {c.title}</span> : null}
                <span className="lead-why__contact-why">
                  {c.why}
                  {c.url ? (
                    <>
                      {" "}
                      <a href={c.url} target="_blank" rel="noopener noreferrer">
                        bron
                      </a>
                    </>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {g.check ? <p className="lead-why__check">Check: {g.check}</p> : null}
      {g.alternatives.length ? (
        <p className="lead-why__alts">
          Ook mogelijk:{" "}
          {g.alternatives
            .slice(0, 3)
            .map((a) => `${a.name} (${a.confidence}%)`)
            .join(" · ")}
        </p>
      ) : null}
    </div>
  );
}

/** Eén werklijst ("Te doen"); afgehandeld is alleen een andere weergave. */
type Bucket = "open" | "confirmed" | "rejected";

/** Periode-filter bovenin — data blijft, jij kiest het venster. */
type DayFilter = 7 | 14 | 20 | 30 | 60 | "all";
const DAY_OPTIONS: { id: DayFilter; label: string }[] = [
  { id: 7, label: "7d" },
  { id: 14, label: "14d" },
  { id: 20, label: "20d" },
  { id: 30, label: "30d" },
  { id: 60, label: "60d" },
  { id: "all", label: "Alles" },
];
const DAY_STORAGE = "scout-feed-days";

function readDayFilter(): DayFilter {
  if (typeof window === "undefined") return 20;
  try {
    const v = window.localStorage.getItem(DAY_STORAGE);
    if (v === "all") return "all";
    const n = Number(v);
    if (n === 7 || n === 14 || n === 20 || n === 30 || n === 60) return n;
  } catch {
    /* ignore */
  }
  return 20;
}

function withinDayFilter(l: AgencyLead, days: DayFilter) {
  if (days === "all") return true;
  if (!l.postedAt) return false;
  const t = new Date(l.postedAt).getTime();
  if (Number.isNaN(t)) return false;
  return Date.now() - t <= days * 86_400_000;
}

const BUCKET_NL: Record<Bucket, string> = {
  open: "Te doen",
  confirmed: "Bevestigd",
  rejected: "Weggezet",
};

const BUCKET_HINT: Record<Bucket, string> = {
  open: "Klopt de opdrachtgever? ✓ Naar Kansen: daar zoek je de hiring manager. Niets voor jou? ✕ en hij is weg.",
  confirmed: "Bevestigd — deze staan op Kansen, waar je de hiring manager zoekt.",
  rejected: "Weggezet: geen opdracht of niet voor jou. Scout leert hiervan. Per ongeluk weggezet? Open de post en zet hem terug.",
};

function hasAiSignal(l: AgencyLead) {
  return Boolean(l.guess || l.aiMiss);
}

function bucketOf(l: AgencyLead): Bucket {
  if (l.status === "confirmed") return "confirmed";
  if (l.status === "rejected") return "rejected";
  return "open";
}

function foldName(s: string) {
  return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

/** De recruiter noemt de opdrachtgever zelf — geen anonieme post, geen gok. */
function namedInPost(l: AgencyLead) {
  const name = l.guess?.name?.trim();
  if (!name || (l.guess?.confidence ?? 0) < 45) return false;
  const why = `${l.guess?.summary || ""} ${(l.guess?.evidence || []).map((e) => e.label).join(" ")}`;
  // Alleen labels die over de NAAM gaan — "deze zin staat letterlijk in de post" telt niet.
  if (/naam staat in de post|naamlek|titel noemt de opdrachtgever|de naam .{2,60} staat letterlijk in de post|vacature noemt de opdrachtgever/i.test(why)) return true;
  const hay = ` ${foldName(`${l.title} ${l.summary}`)} `;
  const core = foldName(name.replace(/\(.*?\)/g, "").replace(/\b(b\.?v\.?|n\.?v\.?|group|groep|nederland|benelux|international)\b/gi, ""));
  return core.length >= 3 && hay.includes(` ${core} `);
}

/** Groepen binnen "Te doen", in de volgorde waarin je ze afwerkt. */
type Group = "named" | "check" | "find" | "unsure";
const GROUPS: { id: Group; title: string; body: string }[] = [
  {
    id: "named",
    title: "Naam staat in de post",
    body: "Geen gok: de recruiter noemt de opdrachtgever zelf. Zet ze in één keer op Kansen.",
  },
  { id: "check", title: "Opdrachtgever gevonden", body: "Klopt de naam? ✓ Naar Kansen, daar zoek je de hiring manager." },
  { id: "find", title: "Opdrachtgever nog onbekend", body: "Laat Scout de post lezen en de opdrachtgever zoeken." },
  { id: "unsure", title: "Scout vond niets zeker", body: "Open de post om zelf een naam in te vullen, of zet hem weg." },
];

function groupOf(l: AgencyLead): Group {
  if (namedInPost(l)) return "named";
  if (l.guess?.name && (l.guess.confidence ?? 0) >= 45) return "check";
  if (!hasAiSignal(l)) return "find";
  return "unsure";
}

function statusShort(status: LeadStatus) {
  if (status === "suggest") return "Sterk";
  if (status === "review") return "Review";
  if (status === "weak") return "Te dun";
  if (status === "confirmed") return "Bevestigd";
  return "Weg";
}

/** Korte hover-uitleg bij Te dun / Weg / Review. */
/** Zelfde tekst als op Hoe het werkt; tijden staan in vercel.json (03:20–05:40 UTC). */
const AUTO_SYNC_NOTE =
  "Scout haalt elke ochtend nieuwe posts op en zoekt bij elke nieuwe post de opdrachtgever. Rond 7:00 staat alles klaar ('s zomers rond 8:00). Zelf syncen hoeft niet.";

type Candidate = { name: string; confidence: number | null; why: string };

/** Als Scout niets zeker vond: namen die het kunnen zijn. De recruiter kiest er één. */
function candidatesOf(lead: AgencyLead): Candidate[] {
  if (lead.status === "confirmed" || lead.status === "rejected") return [];
  if (lead.guess?.name && (lead.guess.confidence ?? 0) >= 45) return [];
  const all: Candidate[] = [];
  if (lead.guess?.name) all.push({ name: lead.guess.name, confidence: lead.guess.confidence, why: "Beste gok van Scout" });
  for (const a of lead.guess?.alternatives || []) all.push({ name: a.name, confidence: a.confidence, why: "Ook mogelijk volgens Scout" });
  for (const c of lead.aiMiss?.candidates || []) all.push(c);
  const out: Candidate[] = [];
  for (const c of all) {
    if (!out.some((o) => o.name.toLowerCase() === c.name.toLowerCase())) out.push(c);
  }
  return out.slice(0, 4);
}

function statusWhy(lead: AgencyLead): string {
  if (lead.status === "rejected") {
    if (lead.aiMiss?.notAssignment) return `Weg: ${lead.aiMiss.detail}`;
    if (lead.aiMiss?.detail) return `Weg: ${lead.aiMiss.detail}`;
    return "Door jou afgewezen — geen opdracht, of niet voor ons.";
  }
  if (lead.status === "weak") {
    return clientExplain(lead).why;
  }
  if (lead.status === "review") {
    return clientExplain(lead).why || STATUS_HINT.review;
  }
  if (lead.aiMiss) return `AI vond geen zekere naam. ${lead.aiMiss.detail}`;
  return STATUS_HINT[lead.status];
}

function clientNameOf(lead: AgencyLead, draft?: string) {
  return (draft || lead.confirmedClient || lead.guess?.name || "").trim();
}

function canBulkConfirm(lead: AgencyLead, draft?: string) {
  if (lead.status === "confirmed" || lead.status === "rejected") return false;
  return clientNameOf(lead, draft).length >= 2 && (lead.guess?.confidence ?? 0) >= 45;
}

function canBulkAi(lead: AgencyLead) {
  if (lead.status === "confirmed" || lead.status === "rejected") return false;
  // Sterke AI-hits overslaan — die horen bij Bevestig, niet opnieuw betalen.
  if (lead.aiGuess && lead.guess && (lead.guess.confidence ?? 0) >= 80) return false;
  return true;
}

function LeadCard({
  lead,
  busy,
  aiBusy,
  aiDepth,
  aiProgress,
  aiQueued,
  aiError,
  clientDraft,
  onClientDraft,
  onReview,
  onAiGuess,
  onHmSearch,
  hmBusy,
  confirming,
  active,
  selected,
  onToggleSelect,
  onOpen,
}: {
  lead: AgencyLead;
  busy: boolean;
  aiBusy: boolean;
  aiDepth?: ResearchDepth | null;
  aiProgress?: ResearchProgress | null;
  aiQueued?: boolean;
  aiError?: string | null;
  hmBusy?: boolean;
  confirming?: boolean;
  clientDraft: string;
  onClientDraft: (v: string) => void;
  onReview: (id: string, action: "confirmed" | "rejected" | "reopen", clientName?: string, opts?: { stay?: boolean }) => void;
  onAiGuess: (id: string, depth?: ResearchDepth) => void;
  onHmSearch?: (id: string) => void;
  active?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  onOpen?: () => void;
}) {
  const guessed = lead.confirmedClient || lead.guess?.name || "";
  const client = (clientDraft || guessed).trim();
  const actionable = lead.status !== "confirmed" && lead.status !== "rejected";
  const conf = lead.guess?.confidence ?? null;

  const quickConfirm = actionable && Boolean(lead.guess?.name) && (lead.guess?.confidence ?? 0) >= 45;
  const quickAi = actionable && !lead.guess && !lead.aiMiss;

  const rowBusy = Boolean(confirming || hmBusy);
  const meta = [lead.agency.name, lead.recruiter.name, ageShort(lead)].filter(Boolean).join(" · ");
  return (
    <article
      className={`lead-row ${active ? "lead-row--on" : ""} ${selected ? "lead-row--picked" : ""} ${rowBusy ? "lead-row--busy" : ""}`}
    >
      <label className="lead-row__check">
        <input
          type="checkbox"
          checked={Boolean(selected)}
          onChange={() => onToggleSelect?.()}
          onClick={(e) => e.stopPropagation()}
          aria-label={`Selecteer ${lead.title}`}
        />
      </label>
      <button type="button" className="lead-row__hit" onClick={onOpen} aria-current={active ? "true" : undefined}>
        <span className="lead-row__title">{lead.title}</span>
        <span className="lead-row__sub">
          <span className={`lead-row__client ${client ? "" : "lead-row__client--none"}`}>
            {client ||
              (candidatesOf(lead).length
                ? `Misschien: ${candidatesOf(lead)
                    .slice(0, 3)
                    .map((c) => c.name)
                    .join(" · ")}`
                : aiError || lead.aiMiss
                  ? "Scout vond niets zeker"
                  : "Opdrachtgever nog onbekend")}
          </span>
          <span className="lead-row__meta">{meta}</span>
        </span>
      </button>
      <div className="lead-row__score">
        {conf != null ? (
          <ScoreChip
            kans={conf}
            percent
            label={lead.status === "confirmed" ? "Bevestigd" : lead.status === "rejected" ? "Weg" : undefined}
            hint={
              lead.status === "rejected" || lead.status === "weak" || lead.status === "review"
                ? statusWhy(lead)
                : undefined
            }
            parts={(lead.guess?.evidence || []).slice(0, 6).map((e) => ({
              label: e.origin ? `${e.label} · ${ORIGIN_NL[e.origin] || e.origin}` : e.label,
            }))}
          />
        ) : actionable ? null : (
          <span
            className={`ws-score shrink-0 ${lead.status === "confirmed" ? "ws-score--hot" : lead.status === "rejected" ? "ws-score--cold" : "ws-score--watch"}`}
            data-tip={statusWhy(lead)}
          >
            <span className="ws-score__band">{statusShort(lead.status)}</span>
          </span>
        )}
      </div>
      <div className="lead-row__act">
        {quickConfirm ? (
          <button
            type="button"
            disabled={busy || aiBusy || client.length < 2}
            onClick={() => onReview(lead.id, "confirmed", client)}
            className={`lead-row__confirm ${confirming ? "is-busy" : ""}`}
            aria-busy={confirming || undefined}
            aria-label={`Bevestig ${client} — naar Kansen om hiring manager te zoeken`}
            title={`Bevestig ${client} → Kansen`}
          >
            {confirming ? (
              <BtnSpinner />
            ) : (
              <span className="lead-row__confirm-check" aria-hidden>
                ✓
              </span>
            )}
            Naar Kansen
          </button>
        ) : quickAi ? (
          <button
            type="button"
            disabled={busy || aiBusy || Boolean(aiQueued)}
            onClick={() => onAiGuess(lead.id, "standard")}
            className="lead-row__ai"
            title={`AI leest de post en zoekt de opdrachtgever · ${eurApprox(SYNC_COST_PER_RUN.actions["ai-research"].eur)}`}
          >
            {aiBusy ? "Zoekt…" : aiQueued ? "Wacht…" : "Zoek opdrachtgever"}
          </button>
        ) : actionable ? (
          <button type="button" onClick={onOpen} className="lead-row__ai" title="Open de post en vul zelf een naam in">
            Bekijk
          </button>
        ) : null}
      </div>
      <div className="lead-row__x">
        {actionable ? (
          <DismissButton
            disabled={busy || aiBusy}
            title="Wegzetten — geen opdracht of niet voor ons"
            onClick={() => onReview(lead.id, "rejected")}
          />
        ) : null}
      </div>
    </article>
  );
}

function VacancyLinks({ lead }: { lead: AgencyLead }) {
  const proof = proofVacancy(lead)?.url || null;
  const post = lead.evidenceUrl;
  const links: { href: string; label: string }[] = [];
  if (proof) links.push({ href: proof, label: "Open de vacature" });
  if (post && post !== proof) {
    links.push({ href: post, label: isLinkedInPost(post) ? "Open de post" : "Post van het bureau" });
  }
  if (!links.length && post) links.push({ href: post, label: "Open de vacature" });
  if (!links.length) return null;
  return (
    <div className="lead-detail__links">
      {links.map((link) => (
        <a key={link.href + link.label} href={link.href} target="_blank" rel="noopener noreferrer" className="lead-detail__link">
          <span>{link.label}</span>
          <span className="lead-detail__link-host">{linkHost(link.href)}</span>
        </a>
      ))}
    </div>
  );
}

/** Stukjes uit de post die de AI als aanwijzing gebruikte — die markeren we in de tekst. */
function postNeedles(lead: AgencyLead) {
  const fromEvidence = (lead.guess?.evidence || [])
    .filter((e) => e.origin === "post" && e.quote)
    .flatMap((e) => e.quote!.split(/…|\.\.\./))
    .map((q) => q.replace(/[“”"]/g, "").replace(/\s+/g, " ").trim())
    .filter((q) => q.length >= 3);
  return [...fromEvidence, ...lead.facts.stack, ...(lead.facts.location ? [lead.facts.location] : [])];
}

function highlight(text: string, needles: string[]) {
  const lower = text.toLowerCase();
  const ranges: [number, number][] = [];
  for (const n of needles) {
    const q = n.toLowerCase();
    let from = 0;
    while (q && from < lower.length) {
      const at = lower.indexOf(q, from);
      if (at < 0) break;
      const before = lower[at - 1] || " ";
      const after = lower[at + q.length] || " ";
      // Hele woorden voor korte termen ("SAP" niet in "ASAP").
      if (q.length > 12 || (!/[a-z0-9]/.test(before) && !/[a-z0-9]/.test(after))) ranges.push([at, at + q.length]);
      from = at + q.length;
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  const out: React.ReactNode[] = [];
  let pos = 0;
  merged.forEach(([a, b], i) => {
    if (a > pos) out.push(text.slice(pos, a));
    out.push(<mark key={i}>{text.slice(a, b)}</mark>);
    pos = b;
  });
  if (pos < text.length) out.push(text.slice(pos));
  return { nodes: out, hits: merged.length };
}

function PostExcerpt({ lead }: { lead: AgencyLead }) {
  const [open, setOpen] = useState(false);
  const text = plainLinkedIn(lead.summary || "").replace(/\s+/g, " ").trim();
  if (text.length < 40) return null;
  const { nodes, hits } = highlight(text, postNeedles(lead));
  const long = text.length > 320;
  return (
    <div className="lead-post">
      <p className="lead-post__label">
        De post
        {hits ? <span className="lead-post__hint">gemarkeerd = aanwijzingen voor de eindklant</span> : null}
      </p>
      <p className={`lead-post__text ${long && !open ? "lead-post__text--clamp" : ""}`}>{nodes}</p>
      {long ? (
        <button type="button" className="lead-post__more" onClick={() => setOpen((v) => !v)}>
          {open ? "Minder tonen" : "Hele post lezen"}
        </button>
      ) : null}
    </div>
  );
}

function LeadDetail({
  lead,
  busy,
  aiBusy,
  aiDepth,
  aiProgress,
  aiQueued,
  aiError,
  clientDraft,
  onClientDraft,
  onReview,
  onAiGuess,
  onHmSearch,
  hmBusy,
  confirming,
  onBack,
  onCompanyHidden,
}: {
  lead: AgencyLead;
  busy: boolean;
  aiBusy: boolean;
  aiDepth?: ResearchDepth | null;
  aiProgress?: ResearchProgress | null;
  aiQueued?: boolean;
  aiError?: string | null;
  hmBusy?: boolean;
  confirming?: boolean;
  clientDraft: string;
  onClientDraft: (v: string) => void;
  onReview: (id: string, action: "confirmed" | "rejected" | "reopen", clientName?: string) => void;
  onAiGuess: (id: string, depth?: ResearchDepth) => void;
  onHmSearch?: (id: string) => void;
  onBack?: () => void;
  onCompanyHidden?: (company: string, kind: HideKind) => void;
}) {
  const guessed = lead.confirmedClient || lead.guess?.name || "";
  const client = (clientDraft || guessed).trim();
  const actionable = lead.status !== "confirmed" && lead.status !== "rejected";
  const researchLock = busy || aiBusy || Boolean(aiQueued);
  const conf = lead.guess?.confidence ?? null;

  return (
    <div className="lead-detail">
      {onBack ? (
        <button type="button" className="mb-3 inline-flex items-center gap-1.5 text-[0.78rem] font-semibold text-[var(--muted)] hover:text-[var(--ink)] lg:hidden" onClick={onBack}>
          <span aria-hidden>←</span> Terug naar lijst
        </button>
      ) : null}
      <p className="lead-detail__meta">
        {postedLabel(lead) ? `${postedLabel(lead)} · ` : ""}
        {lead.agency.name}
        {lead.recruiter.name ? ` · ${lead.recruiter.name}` : ""}
        {factsLine(lead) ? ` · ${factsLine(lead)}` : ""}
      </p>
      <h2 className="lead-detail__title">{lead.title}</h2>
      <VacancyLinks lead={lead} />
      <PostExcerpt key={lead.id} lead={lead} />
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <span className={`font-semibold ${client ? "text-[1.05rem] text-[var(--ink)]" : "text-sm text-[var(--muted)]"}`}>
          {client || "Opdrachtgever onbekend"}
        </span>
        {conf != null ? (
          <ScoreChip
            kans={conf}
            percent
            label={lead.status === "confirmed" ? "Bevestigd" : lead.status === "rejected" ? "Weg" : undefined}
            hint={
              lead.status === "rejected" || lead.status === "weak" || lead.status === "review"
                ? statusWhy(lead)
                : undefined
            }
            parts={(lead.guess?.evidence || []).slice(0, 6).map((e) => ({
              label: e.origin ? `${e.label} · ${ORIGIN_NL[e.origin] || e.origin}` : e.label,
            }))}
          />
        ) : (
          <span className="ws-score ws-score--watch shrink-0" data-tip={statusWhy(lead)}>
            <span className="ws-score__band">{statusShort(lead.status)}</span>
          </span>
        )}
      </div>
      {client && onCompanyHidden ? (
        <div className="mt-2">
          <CompanyHideMenu
            company={client}
            allowNotClient={false}
            onHidden={(kind) => onCompanyHidden(client, kind)}
          />
        </div>
      ) : null}
      <div className="mt-4">
        <WhyBlock lead={lead} />
      </div>
      {actionable && candidatesOf(lead).length ? (
        <div className="lead-cands">
          <p className="lead-cands__q">Kan het een van deze zijn? Klik, check de naam en bevestig.</p>
          <div className="lead-cands__list">
            {candidatesOf(lead).map((c) => (
              <button
                key={c.name}
                type="button"
                className={`lead-cands__btn ${client.toLowerCase() === c.name.toLowerCase() ? "is-on" : ""}`}
                onClick={() => onClientDraft(c.name)}
                title={c.why}
              >
                <span className="lead-cands__name">{c.name}</span>
                <span className="lead-cands__why">{c.why}</span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {actionable ? (
        <div className="lead-row__actions">
          <input
            type="text"
            value={clientDraft || guessed}
            onChange={(e) => onClientDraft(e.target.value)}
            placeholder="Eindklant"
            className="lead-row__input"
            aria-label="Eindklant"
          />
          <button
            type="button"
            disabled={busy || aiBusy || client.length < 2}
            onClick={() => onReview(lead.id, "confirmed", client)}
            className={`btn-ink btn-tool ${confirming ? "is-busy" : ""}`}
            aria-busy={confirming || undefined}
            title={`Bevestig ${client} → naar Kansen, daar kun je de hiring manager zoeken`}
          >
            {confirming ? <BtnSpinner /> : null}
            {confirming ? "Bevestigen" : "✓ Bevestig → naar Kansen"}
          </button>
          <button
            type="button"
            disabled={researchLock}
            onClick={() => onAiGuess(lead.id, "standard")}
            className="btn-ghost btn-tool"
            title={`Kost ca. ${eurRange(SYNC_COST_PER_RUN.actions["ai-research"].eur)} per zoekronde`}
          >
            {aiBusy ? "Zoeken…" : lead.guess ? "Opnieuw zoeken" : "AI zoeken"}
            {aiBusy ? null : (
              <span className="text-[var(--muted)]"> · {eurRange(SYNC_COST_PER_RUN.actions["ai-research"].eur)}</span>
            )}
          </button>
          <DismissButton
            disabled={busy || aiBusy}
            title="Verwijderen — zet post weg"
            onClick={() => onReview(lead.id, "rejected")}
          />
        </div>
      ) : lead.status === "confirmed" ? (
        <div className="lead-row__actions">
          <p className="mr-auto text-[0.78rem] text-[var(--muted)]">
            <strong className="text-[var(--ink)]">{client}</strong>
            {lead.hiringManager ? ` · HM ${lead.hiringManager}` : " · nog geen HM"}
          </p>
          <Link href={kansenHref(`crm_bureau_${lead.id}`)} className="btn-ink btn-tool no-underline">
            Open op Kansen
          </Link>
          <button
            type="button"
            disabled={hmBusy}
            onClick={() => onHmSearch?.(lead.id)}
            className={`btn-ghost btn-tool ${hmBusy ? "is-busy" : ""}`}
            aria-busy={hmBusy || undefined}
          >
            {hmBusy ? <BtnSpinner /> : null}
            {hmBusy ? "Zoeken" : "Zoek manager"}
          </button>
        </div>
      ) : (
        <div className="lead-row__actions">
          <button type="button" disabled={busy} onClick={() => onReview(lead.id, "reopen")} className="btn-ghost btn-tool">
            Terugzetten
          </button>
        </div>
      )}
      {aiQueued ? <p className="mt-2 text-[0.72rem] text-[var(--muted)]">In wachtrij…</p> : null}
      {aiBusy && aiProgress && aiDepth ? <ResearchMeter depth={aiDepth} progress={aiProgress} /> : null}
      {aiError ? <p className="mt-1.5 text-[0.72rem] text-[var(--warn)]">{aiError}</p> : null}
    </div>
  );
}

export default function LeadsDesk({ initial }: { initial?: Payload }) {
  const router = useRouter();
  const [data, setData] = useState<Payload | null>(initial || null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [aiJobs, setAiJobs] = useState<Record<string, AiJob>>({});
  const aiJobsRef = useRef<Record<string, AiJob>>({});
  const runningRef = useRef(new Set<string>());
  const pumpRef = useRef<() => void>(() => undefined);
  const [hmId, setHmId] = useState<string | null>(null);
  const [hmNote, setHmNote] = useState<string | null>(null);
  /** Net bevestigd: blijf in de lijst, met een link naar de kans op Kansen. */
  const [doneNote, setDoneNote] = useState<{ id: string; name: string } | null>(null);
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<"list" | "detail">("list");
  const [bucketPick, setBucketPick] = useState<Bucket | null>(null);
  const [dayFilter, setDayFilter] = useState<DayFilter>(20);
  /** Hover/focus op een bak → hint toont die uitleg; anders de actieve bak. */
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [watchAgency, setWatchAgency] = useState<string | null>(null);
  const [hidden, setHidden] = useState<{ company: string; kind: HideKind } | null>(null);
  const [clientDrafts, setClientDrafts] = useState<Record<string, string>>(() => {
    const drafts: Record<string, string> = {};
    if (initial) {
      for (const l of [...initial.live, ...initial.demo]) {
        const name = l.confirmedClient || l.guess?.name;
        if (name) drafts[l.id] = name;
      }
    }
    return drafts;
  });

  function upsertLead(next: AgencyLead) {
    setData((prev) => {
      if (!prev) return prev;
      const patch = (list: AgencyLead[]) => list.map((l) => (l.id === next.id ? next : l));
      return { ...prev, live: patch(prev.live), demo: patch(prev.demo) };
    });
    if (next.guess?.name) {
      setClientDrafts((d) => ({ ...d, [next.id]: d[next.id] ?? next.guess!.name }));
    }
  }

  const dataRef = useRef<Payload | null>(initial || null);

  function applyPayload(j: Payload) {
    const live = Array.isArray(j?.live) ? j.live : [];
    const prev = dataRef.current;
    if (prev && prev.live.length > 0 && live.length === 0) {
      setError("Vernieuwen lukte niet. De posts die er stonden, staan er nog.");
      return;
    }
    const next = { ...j, live };
    dataRef.current = next;
    setData(next);
    if (live.length === 0) {
      setError(
        j.persistence === "memory"
          ? "De database was even niet bereikbaar. Er is niets gewist."
          : "De posts zijn niet geladen. Er is niets gewist."
      );
    } else {
      setError(null);
    }
    const drafts: Record<string, string> = {};
    for (const l of [...live, ...(j.demo || [])]) {
      const name = l.confirmedClient || l.guess?.name;
      if (name) drafts[l.id] = name;
    }
    setClientDrafts((prevDrafts) => ({ ...drafts, ...prevDrafts }));
  }

  function load(attempt = 0): Promise<void> {
    return import("@/lib/client-cache").then(({ cachedJson, cacheClear, cachePeek, cacheSet, isBlankDesk }) => {
      if (initial && initial.live.length > 0 && !cachePeek("leads")) cacheSet("leads", initial);
      return cachedJson<Payload>("leads", "/api/leads", {
        ttlMs: 45_000,
        staleMs: 5 * 60_000,
        onUpdate: (j) => {
          if (!isBlankDesk("leads", j)) applyPayload(j);
        },
      })
        .then((j) => {
          if (isBlankDesk("leads", j) && attempt < 1) {
            cacheClear("leads");
            return load(attempt + 1);
          }
          applyPayload(j);
        })
        .catch((e: unknown) => {
          const status = (e as { status?: number }).status;
          if (status === 401) window.location.href = "/login?next=/leads";
          else if (!dataRef.current?.live.length) {
            setError("De posts zijn niet geladen. Er is niets gewist.");
          }
        });
    });
  }

  useLayoutEffect(() => {
    const cached = cachePeek<Payload>("leads");
    if (cached?.live?.length) applyPayload(cached);
    setDayFilter(readDayFilter());
  }, []);

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function setDayFilterPersist(next: DayFilter) {
    setDayFilter(next);
    try {
      window.localStorage.setItem(DAY_STORAGE, String(next));
    } catch {
      /* ignore */
    }
  }

  const inWindow = useMemo(
    () => (data?.live || []).filter((l) => withinDayFilter(l, dayFilter)),
    [data, dayFilter]
  );
  const hiddenByDays = (data?.live.length || 0) - inWindow.length;

  const counts = useMemo(() => {
    const c: Record<Bucket, number> = { open: 0, confirmed: 0, rejected: 0 };
    for (const l of inWindow) c[bucketOf(l)] += 1;
    return c;
  }, [inWindow]);
  const bucket: Bucket = bucketPick ?? "open";

  const matches = useMemo(() => {
    return (l: AgencyLead) => {
      if (!withinDayFilter(l, dayFilter)) return false;
      if (bucketOf(l) !== bucket) return false;
      if (watchAgency && l.agency.name.toLowerCase() !== watchAgency.toLowerCase()) return false;
      return true;
    };
  }, [bucket, watchAgency, dayFilter]);

  const filteredLive = useMemo(() => {
    const rows = data ? data.live.filter(matches) : [];
    if (bucket !== "open") return rows;
    const order: Record<Group, number> = { named: 0, check: 1, find: 2, unsure: 3 };
    return rows
      .map((l, i) => ({ l, i }))
      .sort((a, b) => order[groupOf(a.l)] - order[groupOf(b.l)] || a.i - b.i)
      .map((x) => x.l);
  }, [data, matches, bucket]);
  const selected =
    [...(data?.live || [])].find((l) => l.id === pickedId) || filteredLive[0] || null;

  function openLead(id: string) {
    setPickedId(id);
    if (typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches) {
      setMobilePane("detail");
    }
  }
  const feedAt = data?.sync?.lastFeed?.at || data?.sync?.checkedAt || null;
  const feedPending = data?.sync?.pending?.length ?? 0;
  const feedLocked = feedPending === 0 && syncStillLocked(data?.sync?.checkedAt || data?.sync?.lastFeed?.at);
  /** Per recruiter: al opgehaald? + aantal posts — getoond bij Kantoren die je volgt. */
  const rosterByKey = useMemo(() => {
    const pending = new Set((data?.sync?.pending || []).map((p) => recruiterKey(p.agency, p.name)));
    const posts = new Map<string, number>();
    for (const lead of data?.live || []) {
      const name = lead.recruiter.name?.trim();
      if (!name) continue;
      const key = recruiterKey(lead.agency.name, name);
      posts.set(key, (posts.get(key) || 0) + 1);
    }
    const out = new Map<string, { checked: boolean; posts: number }>();
    for (const agency of data?.watchlist || []) {
      for (const r of agency.recruiters) {
        const key = recruiterKey(agency.name, r.name);
        const n = posts.get(key) || 0;
        out.set(key, { checked: n > 0 || !pending.has(key), posts: n });
      }
    }
    return out;
  }, [data]);

  const researchStrip = useMemo(() => {
    const jobs = Object.values(aiJobs);
    const running = jobs.filter((j) => j.status === "running").length;
    const queued = jobs.filter((j) => j.status === "queued").length;
    if (!running && !queued) return null;
    return { running, queued };
  }, [aiJobs]);

  async function postReview(id: string, action: "confirmed" | "rejected" | "reopen", clientName?: string) {
    const res = await fetch("/api/leads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id,
        action,
        ...(action === "confirmed" && clientName ? { clientName } : {}),
      }),
    });
    if (!res.ok) throw new Error("opslaan mislukt");
    const j = (await res.json()) as { lead?: AgencyLead };
    if (j.lead) upsertLead(j.lead);
    else void load();
    const { cacheClear, prefetchJson } = await import("@/lib/client-cache");
    cacheClear("leads");
    cacheClear("crm");
    if (action === "confirmed") prefetchJson("crm", "/api/crm", 90_000);
  }

  async function onReview(
    id: string,
    action: "confirmed" | "rejected" | "reopen",
    clientName?: string,
    opts?: { stay?: boolean }
  ): Promise<void> {
    setConfirmId(id);
    setBusy(true);
    setError(null);
    try {
      await postReview(id, action, clientName);
      if (action === "confirmed" && !opts?.stay) {
        setDoneNote({ id, name: (clientName || "").trim() || "De opdrachtgever" });
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "opslaan mislukt");
    } finally {
      setConfirmId(null);
      setBusy(false);
    }
  }

  function onCompanyHidden(company: string, kind: HideKind) {
    const key = company.trim().toLowerCase();
    setData((prev) => {
      if (!prev) return prev;
      const keep = (l: AgencyLead) =>
        l.status === "confirmed" || clientNameOf(l, clientDrafts[l.id]).toLowerCase() !== key;
      const live = prev.live.filter(keep);
      const next = { ...prev, live, parkedHidden: (prev.parkedHidden || 0) + (prev.live.length - live.length) };
      dataRef.current = next;
      return next;
    });
    setPickedId(null);
    setHidden({ company, kind });
  }

  function togglePick(id: string) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function clearPick() {
    setPicked(new Set());
  }

  function selectVisible() {
    setPicked(new Set(filteredLive.map((l) => l.id)));
  }

  const selectedLeads = useMemo(
    () => filteredLive.filter((l) => picked.has(l.id)),
    [filteredLive, picked]
  );
  const bulkAiIds = useMemo(() => selectedLeads.filter(canBulkAi).map((l) => l.id), [selectedLeads]);
  const bulkConfirmRows = useMemo(
    () => selectedLeads.filter((l) => canBulkConfirm(l, clientDrafts[l.id])),
    [selectedLeads, clientDrafts]
  );
  const bulkRejectIds = useMemo(
    () => selectedLeads.filter((l) => l.status !== "confirmed" && l.status !== "rejected").map((l) => l.id),
    [selectedLeads]
  );
  const aiUnit = SYNC_COST_PER_RUN.actions["ai-research"].eur;
  const bulkAiCost =
    bulkAiIds.length > 0
      ? `ca. €${eurFormat(Math.round(aiUnit.low * bulkAiIds.length * 100) / 100)}–${eurFormat(Math.round(aiUnit.high * bulkAiIds.length * 100) / 100)}`
      : null;

  async function runBulkConfirm(rows: AgencyLead[] = bulkConfirmRows) {
    if (!rows.length || busy) return;
    setBusy(true);
    setError(null);
    let failed = 0;
    for (const l of rows) {
      const name = clientNameOf(l, clientDrafts[l.id]);
      setConfirmId(l.id);
      try {
        await postReview(l.id, "confirmed", name);
      } catch {
        failed += 1;
      }
    }
    setConfirmId(null);
    setBusy(false);
    clearPick();
    if (failed) setError(`${failed} van ${rows.length} niet bevestigd.`);
  }

  async function runBulkReject() {
    if (!bulkRejectIds.length || busy) return;
    setBusy(true);
    setError(null);
    let failed = 0;
    for (const id of bulkRejectIds) {
      setConfirmId(id);
      try {
        await postReview(id, "rejected");
      } catch {
        failed += 1;
      }
    }
    setConfirmId(null);
    setBusy(false);
    clearPick();
    if (failed) setError(`${failed} van ${bulkRejectIds.length} niet weggezet.`);
  }

  function runBulkAi() {
    if (!bulkAiIds.length) return;
    for (const id of bulkAiIds) onAiGuess(id, "standard");
    clearPick();
  }

  // Selectie volgt de zichtbare bak — anders blijven “spoken” id’s hangen.
  useEffect(() => {
    clearPick();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset when filters change
  }, [bucket, watchAgency]);

  function patchJob(id: string, patch: Partial<AiJob> | null) {
    setAiJobs((prev) => {
      const next = { ...prev };
      if (!patch) delete next[id];
      else next[id] = { ...next[id], ...patch } as AiJob;
      aiJobsRef.current = next;
      return next;
    });
  }

  async function runResearchJob(id: string, depth: ResearchDepth) {
    patchJob(id, { status: "running", depth, progress: startingProgress(depth) });
    try {
      const result = await streamResearch<AgencyLead>(id, depth, (p) => {
        patchJob(id, { progress: p, status: "running" });
      });
      if (result.lead) upsertLead(result.lead);
      if (!result.ok) {
        patchJob(id, { status: "error", error: result.error || result.detail || "AI mislukt" });
        return;
      }
      patchJob(id, null);
    } catch (e) {
      patchJob(id, {
        status: "error",
        error: e instanceof Error ? e.message : "AI mislukt",
      });
    } finally {
      runningRef.current.delete(id);
      pumpRef.current();
    }
  }

  function pumpQueue() {
    const queued = Object.entries(aiJobsRef.current).filter(([, j]) => j.status === "queued");
    for (const [id, job] of queued) {
      if (runningRef.current.size >= MAX_PARALLEL_RESEARCH) break;
      runningRef.current.add(id);
      void runResearchJob(id, job.depth);
    }
  }
  useEffect(() => {
    pumpRef.current = pumpQueue;
  });

  function onAiGuess(id: string, depth: ResearchDepth = "standard") {
    const current = aiJobsRef.current[id];
    if (current && (current.status === "running" || current.status === "queued")) return;
    if (runningRef.current.size >= MAX_PARALLEL_RESEARCH) {
      patchJob(id, { depth, progress: startingProgress(depth), status: "queued" });
      return;
    }
    runningRef.current.add(id);
    patchJob(id, { depth, progress: startingProgress(depth), status: "running" });
    void runResearchJob(id, depth);
  }

  async function onHmSearch(id: string) {
    setHmId(id);
    setError(null);
    setHmNote(null);
    try {
      const res = await fetch("/api/leads/hm-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leadId: id }),
      });
      const j = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        empty?: boolean;
        hiringManager?: string | null;
        hiringManagerTitle?: string | null;
        hits?: { name: string; title: string | null }[];
        error?: string;
        detail?: string;
        crmId?: string;
      };
      if (res.status === 503) {
        setError(j.error || "APIFY_TOKEN ontbreekt");
        return;
      }
      if (!res.ok) {
        setError(j.error || "HM-zoeken mislukt");
        return;
      }
      if (j.hiringManager) {
        setHmNote(
          `${j.hiringManager}${j.hiringManagerTitle ? ` · ${j.hiringManagerTitle}` : ""}${
            j.hits && j.hits.length > 1 ? ` (+${j.hits.length - 1} alternatieven)` : ""
          }`
        );
        setData((prev) => {
          if (!prev) return prev;
          const patch = (list: AgencyLead[]) =>
            list.map((l) =>
              l.id === id
                ? { ...l, hiringManager: j.hiringManager, hiringManagerTitle: j.hiringManagerTitle || null }
                : l
            );
          return { ...prev, live: patch(prev.live), demo: patch(prev.demo) };
        });
        router.push(kansenHref(j.crmId || `crm_bureau_${id}`));
      } else {
        setHmNote(hmSearchMessage(j.detail));
      }
    } finally {
      setHmId(null);
    }
  }

  return (
    <AppShell current="leads" title={DESK.bureau.title} subtitle={DESK.bureau.subtitle} fill>
      <div className="ws-shell flex min-h-0 flex-1 flex-col gap-3">
        <main className="flex min-h-0 flex-1 flex-col gap-3">
          <RememberedFold
            storageKey="leads-what"
            className={`ws-fold shrink-0 ${mobilePane === "detail" ? "max-lg:hidden" : ""}`}
            summary={
              <summary>
                <span>{DESK.bureau.foldTitle}</span>
                <span className="ws-fold__meta">{DESK.bureau.foldMeta}</span>
              </summary>
            }
          >
            <div className="ws-fold__body">
              <p className="m-0 text-[0.8rem] leading-relaxed text-[var(--muted)]">
                Vacatures uit LinkedIn-feeds van kantoren die je volgt. Jij bevestigt de eindklant — daarna zoek je de
                hiring manager. De andere bron is{" "}
                <a href={DESK.direct.href} className="underline underline-offset-2 text-[var(--ink)]">
                  {DESK.direct.nav}
                </a>
                .
              </p>
              <ol className="ws-fold__steps">
                <li>
                  <span className="ws-fold__n">1</span>
                  <span>
                    Opdrachtgever — Scout leest de post en zoekt online wie erachter zit. Klopt de naam, dan bevestig je; niets voor jou, dan zet je hem weg (✕).
                  </span>
                </li>
                <li>
                  <span className="ws-fold__n">2</span>
                  <span>
                    Bevestigd — de kans staat meteen op{" "}
                    <a href="/kansen" className="underline underline-offset-2 text-[var(--ink)]">
                      Kansen
                    </a>
                    , bij stap 2: manager zoeken.
                  </span>
                </li>
                <li>
                  <span className="ws-fold__n">3</span>
                  <span>Manager, contact en bericht doe je op Kansen. Hier alleen: wie is de opdrachtgever?</span>
                </li>
              </ol>
            </div>
          </RememberedFold>

          <div className={`lead-toolbar ${mobilePane === "detail" ? "max-lg:hidden" : ""}`}>
            <div className="lead-toolbar__row">
              {bucket === "rejected" ? (
                <button type="button" className="lead-back" onClick={() => setBucketPick("open")}>
                  ← Terug naar de lijst
                </button>
              ) : null}
              <div className="lead-toolbar__right">
                <label className="lead-period">
                  <span className="lead-period__label">Geplaatst</span>
                  <select
                    value={String(dayFilter)}
                    onChange={(e) =>
                      setDayFilterPersist(e.target.value === "all" ? "all" : (Number(e.target.value) as DayFilter))
                    }
                    aria-label="Toon posts geplaatst in"
                  >
                    {DAY_OPTIONS.map((opt) => (
                      <option key={String(opt.id)} value={String(opt.id)}>
                        {opt.id === "all" ? "Altijd" : `Laatste ${opt.id} dagen`}
                      </option>
                    ))}
                  </select>
                </label>
                <a
                  href="/sync"
                  className="lead-feedstat"
                  title={
                    data?.sync?.autoSync
                      ? `${AUTO_SYNC_NOTE}${feedAt ? ` Laatst opgehaald ${timeAgoShort(feedAt)}.` : ""}`
                      : feedPending > 0
                        ? `${feedPending} recruiters nog niet opgehaald · ophalen op Sync`
                        : "Ophalen en kosten staan op Sync"
                  }
                >
                  <span className={`lead-feedstat__dot ${feedLocked ? "lead-feedstat__dot--fresh" : ""}`} aria-hidden />
                  {data?.sync?.autoSync
                    ? `Elke ochtend vers${feedAt ? ` · ${timeAgoShort(feedAt)}` : ""}`
                    : feedAt
                      ? `Feeds ${timeAgoShort(feedAt)}`
                      : "Nog geen sync"}
                  {!data?.sync?.autoSync && feedPending > 0 ? (
                    <span className="lead-feedstat__new">{feedPending} nieuw</span>
                  ) : null}
                </a>
              </div>
            </div>
            <div className="lead-toolbar__hint" aria-live="polite">
              <p className="lead-buckets__hint">{BUCKET_HINT[bucket]}</p>
              {data?.sync?.autoSync && bucket === "open" ? (
                <p className="lead-auto" title={AUTO_SYNC_NOTE}>
                  Elke ochtend komen nieuwe posts vanzelf binnen, rond 7:00 staat alles klaar.
                </p>
              ) : null}
              {hiddenByDays > 0 && dayFilter !== "all" ? (
                <button type="button" className="lead-toolbar__more" onClick={() => setDayFilterPersist("all")}>
                  +{hiddenByDays} ouder
                </button>
              ) : null}
              {data?.parkedHidden ? (
                <a
                  href="/instellingen#jobboards"
                  className="lead-toolbar__more"
                  title="Posts van bedrijven die je als niet interessant hebt gemarkeerd"
                >
                  {data.parkedHidden} niet interessant
                </a>
              ) : null}
            </div>
          </div>
          {hidden ? (
            <HiddenNote
              key={`${hidden.company}:${hidden.kind}`}
              company={hidden.company}
              kind={hidden.kind}
              onUndo={() => {
                setHidden(null);
                void load();
              }}
              onClose={() => setHidden(null)}
            />
          ) : null}
          {picked.size > 0 ? (
            <div className={`lead-bulkbar ${mobilePane === "detail" ? "max-lg:hidden" : ""}`} role="region" aria-label="Selectie">
              <span className="lead-bulkbar__n">{picked.size} geselecteerd</span>
              <button
                type="button"
                className="btn-ghost btn-tool"
                onClick={() => {
                  const allOn =
                    filteredLive.length > 0 && filteredLive.every((l) => picked.has(l.id));
                  if (allOn) clearPick();
                  else selectVisible();
                }}
              >
                {filteredLive.length > 0 && filteredLive.every((l) => picked.has(l.id))
                  ? "Niets selecteren"
                  : "Alles selecteren"}
              </button>
              <div className="lead-bulkbar__actions">
                {bulkAiIds.length ? (
                  <button
                    type="button"
                    className="btn-ink btn-tool"
                    onClick={runBulkAi}
                    title={`AI op ${bulkAiIds.length} posts · schatting ${bulkAiCost} · ~${eurApprox(aiUnit)}/st`}
                  >
                    AI · {bulkAiIds.length}
                    {bulkAiCost ? <span className="font-normal opacity-70"> · {bulkAiCost}</span> : null}
                  </button>
                ) : null}
                {bulkConfirmRows.length ? (
                  <button
                    type="button"
                    className="btn-ghost btn-tool"
                    disabled={busy}
                    onClick={() => void runBulkConfirm()}
                    title="Zet de geselecteerde opdrachtgevers op Kansen; jij blijft in de lijst"
                  >
                    ✓ {bulkConfirmRows.length} naar Kansen
                  </button>
                ) : null}
                {bulkRejectIds.length ? (
                  <DismissButton
                    disabled={busy}
                    title={`Verwijder ${bulkRejectIds.length} posts`}
                    onClick={() => void runBulkReject()}
                  >
                    {bulkRejectIds.length}
                  </DismissButton>
                ) : null}
              </div>
            </div>
          ) : null}
          {watchAgency ? (
            <p className="mb-3 text-[0.78rem] text-[var(--muted)]">
              Alleen <strong className="text-[var(--ink)]">{watchAgency}</strong> ·{" "}
              <button type="button" className="underline underline-offset-2" onClick={() => setWatchAgency(null)}>
                filter weg
              </button>
            </p>
          ) : null}

          {researchStrip ? (
            <p className="mb-3 text-[0.78rem] text-[var(--ink)]">
              <span className="font-semibold">{researchStrip.running} research bezig</span>
              {researchStrip.queued ? ` · ${researchStrip.queued} in wachtrij` : ""}
              <span className="text-[var(--muted)]"> — meters per kaart</span>
            </p>
          ) : null}

          {error ? <p className="mb-3 text-sm text-[var(--warn)]">{error}</p> : null}
          {hmNote ? <p className="mb-3 text-sm text-[var(--accent)]">{hmNote}</p> : null}
          {doneNote ? (
            <p className="lead-done" role="status">
              <span>
                ✓ <strong>{doneNote.name}</strong> staat op Kansen.
              </span>
              <Link href={kansenHref(`crm_bureau_${doneNote.id}`, { hm: true })} className="lead-done__go">
                Hiring manager zoeken →
              </Link>
              <button type="button" className="lead-done__x" aria-label="Sluiten" onClick={() => setDoneNote(null)}>
                ×
              </button>
            </p>
          ) : null}

          {!data ? (
            <p className="text-sm text-[var(--muted)]">Laden…</p>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-3 lg:grid lg:grid-cols-[minmax(0,1.15fr)_minmax(280px,0.85fr)] lg:gap-6">
              <section className={`radar-scroll-pane min-h-0 flex-1 ${mobilePane === "detail" ? "max-lg:hidden" : ""}`} aria-label="Posts">
                <div className="radar-scroll-pane__head">
                  <div className="min-w-0">
                    <p className="ws-label">{BUCKET_NL[bucket]}</p>
                    <p className="text-sm font-semibold text-[var(--ink)]">
                      {filteredLive.length}
                      <span className="font-normal text-[var(--muted)]"> posts</span>
                    </p>
                  </div>
                  {filteredLive.length ? (
                    <label className="flex items-center gap-1.5 text-[0.72rem] text-[var(--muted)]">
                      <input
                        type="checkbox"
                        checked={filteredLive.length > 0 && filteredLive.every((l) => picked.has(l.id))}
                        onChange={(e) => (e.target.checked ? selectVisible() : clearPick())}
                        aria-label="Selecteer alle zichtbare posts"
                      />
                      Alles
                    </label>
                  ) : null}
                </div>
                <div className="radar-scroll-pane__body">
                {filteredLive.length ? (
                  <div>
                    {filteredLive.map((l, i) => {
                      const g = bucket === "open" ? groupOf(l) : null;
                      const head =
                        g && (i === 0 || groupOf(filteredLive[i - 1]) !== g) ? GROUPS.find((x) => x.id === g) : null;
                      const n = head ? filteredLive.filter((x) => groupOf(x) === g).length : 0;
                      return (
                      <div key={l.id}>
                      {head ? (
                        <div className={`lead-group ${i === 0 ? "lead-group--first" : ""}`}>
                          <div className="min-w-0">
                            <p className="lead-group__title">
                              {head.title} <span className="lead-group__n">{n}</span>
                            </p>
                            <p className="lead-group__body">{head.body}</p>
                          </div>
                          {g === "named" && n > 1 ? (
                            <button
                              type="button"
                              className="lead-row__confirm lead-group__act"
                              disabled={busy}
                              onClick={() => void runBulkConfirm(filteredLive.filter((x) => groupOf(x) === "named"))}
                              title="Bevestig alle posts waarin de recruiter de opdrachtgever zelf noemt"
                            >
                              ✓ Alle {n} naar Kansen
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                      <LeadCard
                        key={l.id}
                        lead={l}
                        active={selected?.id === l.id}
                        selected={picked.has(l.id)}
                        onToggleSelect={() => togglePick(l.id)}
                        onOpen={() => openLead(l.id)}
                        busy={busy}
                        aiBusy={aiJobs[l.id]?.status === "running"}
                        aiQueued={aiJobs[l.id]?.status === "queued"}
                        aiDepth={aiJobs[l.id]?.depth ?? null}
                        aiProgress={aiJobs[l.id]?.progress ?? null}
                        aiError={aiJobs[l.id]?.error ?? null}
                        hmBusy={hmId === l.id}
                        confirming={confirmId === l.id}
                        clientDraft={clientDrafts[l.id] || ""}
                        onClientDraft={(v) => setClientDrafts((d) => ({ ...d, [l.id]: v }))}
                        onReview={onReview}
                        onAiGuess={onAiGuess}
                        onHmSearch={onHmSearch}
                      />
                      </div>
                      );
                    })}
                    {bucket === "open" && counts.rejected > 0 ? (
                      <button type="button" className="lead-rejected-link" onClick={() => setBucketPick("rejected")}>
                        {counts.rejected} weggezet · bekijken
                      </button>
                    ) : null}
                  </div>
                ) : data.live.length ? (
                  <p className="ws-empty">
                    {bucket === "open" ? "Alles is afgewerkt" : `Niets ${BUCKET_NL[bucket].toLowerCase()}`}
                    {watchAgency ? " met dit filter" : ""}.
                    {bucket === "open" && counts.rejected > 0 ? (
                      <button type="button" className="lead-rejected-link" onClick={() => setBucketPick("rejected")}>
                        {counts.rejected} weggezet · bekijken
                      </button>
                    ) : null}
                  </p>
                ) : error ? (
                  <div className="ws-empty">
                    <p className="m-0">{error}</p>
                    <button
                      type="button"
                      className="btn-ink btn-tool mt-3"
                      onClick={() => {
                        setError(null);
                        void import("@/lib/client-cache").then(({ cacheClear }) => {
                          cacheClear("leads");
                          void load();
                        });
                      }}
                    >
                      Opnieuw laden
                    </button>
                  </div>
                ) : (
                  <p className="ws-empty">
                    Nog geen live hits. Zet in Instellingen een LinkedIn-URL bij de recruiter en sync de feeds (max 1× per dag).
                  </p>
                )}
                </div>
              </section>
              <aside className={`ws-panel ws-panel--soft ws-panel--scroll min-h-0 flex-1 px-4 py-4 lg:px-5 ${mobilePane === "list" ? "max-lg:hidden" : ""}`}>
                {selected ? (
                  <LeadDetail
                    lead={selected}
                    busy={busy}
                    aiBusy={aiJobs[selected.id]?.status === "running"}
                    aiQueued={aiJobs[selected.id]?.status === "queued"}
                    aiDepth={aiJobs[selected.id]?.depth ?? null}
                    aiProgress={aiJobs[selected.id]?.progress ?? null}
                    aiError={aiJobs[selected.id]?.error ?? null}
                    hmBusy={hmId === selected.id}
                    confirming={confirmId === selected.id}
                    clientDraft={clientDrafts[selected.id] || ""}
                    onClientDraft={(v) => setClientDrafts((d) => ({ ...d, [selected.id]: v }))}
                    onReview={onReview}
                    onAiGuess={onAiGuess}
                    onHmSearch={onHmSearch}
                    onBack={() => setMobilePane("list")}
                    onCompanyHidden={onCompanyHidden}
                  />
                ) : (
                  <p className="text-sm text-[var(--muted)]">Kies een post in de lijst.</p>
                )}
              </aside>
            </div>
          )}

          <div className={`shrink-0 space-y-2 ${mobilePane === "detail" ? "max-lg:hidden" : ""}`}>
          <details className="ws-fold">
            <summary>
              <span>Kantoren die je volgt</span>
              <span className="ws-fold__meta">
                {data
                  ? `${data.watchlist.length} kantoren · ${data.watchlist.reduce((n, a) => n + a.recruiters.length, 0)} recruiters`
                  : "Laden…"}
                {watchAgency ? ` · filter ${watchAgency}` : ""}
              </span>
            </summary>
            <div className="ws-fold__body !p-0">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--line)] px-3.5 py-2">
                <p className="text-[0.72rem] text-[var(--muted)]">Filter op kantoor · klik naam om te filteren</p>
                <Link
                  href="/instellingen#volgen"
                  className="text-[0.72rem] font-semibold text-[var(--ink)] underline decoration-[var(--signal)] underline-offset-2"
                >
                  Bewerken
                </Link>
              </div>
              {!data ? (
                <p className="px-3.5 py-3 text-[0.78rem] text-[var(--muted)] sm:px-4">Laden…</p>
              ) : data.watchlist.length === 0 ? (
                <p className="px-3.5 py-3 text-[0.78rem] text-[var(--muted)] sm:px-4">
                  Nog geen kantoren.{" "}
                  <Link href="/instellingen#volgen" className="font-semibold text-[var(--ink)] no-underline hover:underline">
                    Stel in →
                  </Link>
                </p>
              ) : (
                <ul className="divide-y divide-[var(--line)]">
                  <li>
                    <button
                      type="button"
                      onClick={() => setWatchAgency(null)}
                      className={`flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-sm transition hover:bg-[var(--surface-2)] sm:px-4 ${
                        !watchAgency ? "bg-[var(--accent-soft)] font-semibold text-[var(--ink)]" : "text-[var(--ink)]"
                      }`}
                    >
                      <span>Alle kantoren</span>
                      <span className="tabular-nums text-[0.7rem] text-[var(--muted)]" style={{ fontFamily: "var(--mono)" }}>
                        {data.live.length} hits
                      </span>
                    </button>
                  </li>
                  {data.watchlist.map((a) => {
                    const on = watchAgency?.toLowerCase() === a.name.toLowerCase();
                    const leadCount = data.live.filter((l) => l.agency.name.toLowerCase() === a.name.toLowerCase()).length;
                    return (
                      <li key={a.id} className={on ? "bg-[var(--accent-soft)]/40" : ""}>
                        <details className="group">
                          <summary className="flex cursor-pointer list-none items-center gap-2 px-3.5 py-2.5 hover:bg-[var(--surface-2)] sm:px-4 [&::-webkit-details-marker]:hidden">
                            <CompanyMark
                              name={a.name}
                              logoUrls={agencyLogoUrls({
                                name: a.name,
                                id: a.id,
                                linkedinSlug: a.linkedinSlug,
                              })}
                              size="sm"
                            />
                            <span
                              role="button"
                              tabIndex={0}
                              className={`min-w-0 flex-1 truncate text-left text-sm ${
                                on ? "font-semibold text-[var(--ink)]" : "font-medium text-[var(--ink)]"
                              }`}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setWatchAgency(on ? null : a.name);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" || e.key === " ") {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setWatchAgency(on ? null : a.name);
                                }
                              }}
                            >
                              {a.name}
                            </span>
                            <span className="shrink-0 tabular-nums text-[0.7rem] text-[var(--muted)]" style={{ fontFamily: "var(--mono)" }}>
                              {leadCount} hits · {a.recruiters.length}
                            </span>
                            <span className="shrink-0 text-[0.65rem] text-[var(--muted)] transition group-open:rotate-180" aria-hidden>
                              ▾
                            </span>
                          </summary>
                          <div className="border-t border-[var(--line)]/70 bg-[var(--surface-2)]/50 px-3.5 py-2.5 sm:px-4">
                            {a.note ? <p className="mb-2 text-[0.72rem] text-[var(--muted)]">{a.note}</p> : null}
                            <ul className="space-y-1.5">
                              {a.recruiters.map((r) => {
                                const roster = rosterByKey.get(recruiterKey(a.name, r.name));
                                const checked = roster?.checked ?? false;
                                return (
                                  <li key={r.name} className="flex items-center gap-2 text-[0.78rem]">
                                    <span
                                      className={`feed-sync__tick${checked ? " feed-sync__tick--on" : ""}`}
                                      title={checked ? "Opgehaald" : "Nog niet opgehaald"}
                                      aria-label={checked ? "Opgehaald" : "Nog niet opgehaald"}
                                    >
                                      {checked ? (
                                        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" aria-hidden>
                                          <path
                                            d="M2 5.2 4 7.2 8 2.8"
                                            stroke="currentColor"
                                            strokeWidth="1.4"
                                            strokeLinecap="round"
                                            strokeLinejoin="round"
                                          />
                                        </svg>
                                      ) : null}
                                    </span>
                                    {r.linkedinUrl ? (
                                      <a
                                        href={r.linkedinUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="min-w-0 truncate font-medium text-[var(--ink)] no-underline hover:underline"
                                      >
                                        {r.name}
                                      </a>
                                    ) : (
                                      <span className="min-w-0 truncate font-medium text-[var(--ink)]">{r.name}</span>
                                    )}
                                    {r.brand ? <span className="truncate text-[var(--muted)]">{r.brand}</span> : null}
                                    <span
                                      className="ml-auto shrink-0 tabular-nums text-[0.68rem] text-[var(--muted)]"
                                      style={{ fontFamily: "var(--mono)" }}
                                    >
                                      {roster?.posts ? `${roster.posts} posts` : checked ? "geen posts" : "nieuw"}
                                    </span>
                                  </li>
                                );
                              })}
                            </ul>
                          </div>
                        </details>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </details>
          </div>
        </main>
      </div>
    </AppShell>
  );
}
