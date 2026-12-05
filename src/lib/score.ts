import { createHash } from "crypto";
import type { Signal } from "@/lib/db/schema";
import { isExternalRole } from "@/lib/niche";
import { fallbackRoleLabel } from "@/lib/desk-niche";

export type ScoreFactor = { label: string; points: number; source?: string };

export function fingerprintOf(parts: {
  source: string;
  company: string;
  title: string;
  evidenceUrl?: string | null;
}): string {
  const base = [
    parts.source,
    parts.company.trim().toLowerCase(),
    parts.title.trim().toLowerCase(),
    (parts.evidenceUrl || "").split("?")[0],
  ].join("|");
  return createHash("sha256").update(base).digest("hex").slice(0, 24);
}

function rawOf(s: Signal): Record<string, unknown> {
  return s.raw && typeof s.raw === "object" ? (s.raw as Record<string, unknown>) : {};
}

function parsePostedAt(raw: Record<string, unknown>): Date | null {
  const v = raw.postedAt;
  if (!v) return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? null : d;
}

function applicantsOf(raw: Record<string, unknown>): number | null {
  const v = raw.applicants;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string") {
    const m = v.match(/(\d+)/);
    if (m) return Number(m[1]);
  }
  return null;
}

/**
 * Hard bewijs dat dit een externe plaatsing is. Niet elke jobboard-vacature:
 * een vacature met "vast contract" in de titel is geen contracting-kans.
 */
function signalIsExternalPlacement(s: Signal): boolean {
  const raw = rawOf(s);
  const emp = typeof raw.employmentType === "string" ? raw.employmentType : "";
  const desc = typeof raw.description === "string" ? raw.description : "";
  // employmentHint is door onze eigen ingest gezet ("contract") en dus geen bewijs.
  return isExternalRole({ text: `${s.title} ${s.summary} ${desc}`, employmentType: emp });
}

export type ScoreOptions = {
  /** Andere unieke openingen bij hetzelfde bedrijf (na dedup). */
  siblingOpenings?: number;
  /** Prefer this title/role when scoring one opening. */
  primary?: Signal | null;
  /** Posted by the organisation itself, not by a bureau. */
  directClient?: boolean;
  /** Recruiter-feed posts whose client resolved to this company. */
  feedMatches?: FeedClientMatch[];
  /** Desk plaatst ook vast (Instellingen: vaste banen niet uitsluiten). Een open vacature telt dan zelf als kans. */
  permanentOk?: boolean;
};

export type FeedClientMatch = { agency: string; roleLabel: string; confirmed: boolean };

/** Loose company key so "ING Bank N.V." and "ING" meet. */
export function companyKey(name: string) {
  return name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(b\.?v\.?|n\.?v\.?|nederland|netherlands|group|groep|holding|the)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function scoreSignals(
  companySignals: Signal[],
  opts: ScoreOptions = {}
): {
  kans: number;
  status: "hot" | "warm" | "watch" | "cold";
  factors: ScoreFactor[];
  sources: string[];
  roleLabel: string;
  angle: string;
} {
  const factors: ScoreFactor[] = [];
  const sources = [...new Set(companySignals.map((s) => s.source))];
  const roleLabel =
    opts.primary?.roleLabel ||
    companySignals.map((s) => s.roleLabel).find(Boolean) ||
    companySignals[0]?.roleLabel ||
    fallbackRoleLabel();

  const hasContract = companySignals.some(signalIsExternalPlacement);
  if (hasContract) {
    factors.push({
      label: "Vacature/signaal noemt contract · interim · ZZP",
      points: 35,
      source: "job-type",
    });
  }

  const tenders = companySignals.filter((s) => s.source === "tender");
  if (tenders.length) {
    factors.push({
      label: `Aanbesteding / award (${tenders.length})`,
      points: Math.min(40, 25 + tenders.length * 5),
      source: "tender",
    });
  }

  const pulses = companySignals.filter((s) => s.source === "pulse");
  if (pulses.length) {
    factors.push({
      label: `${pulses.length}× team-melding (gesprek / ZZP besproken)`,
      points: Math.min(35, 18 + pulses.length * 10),
      source: "pulse",
    });
  }

  // Combo: hard vacancy evidence + candidate intel
  if (hasContract && pulses.length) {
    factors.push({
      label: "Combo: contract-vacature + team-melding",
      points: 12,
      source: "pulse",
    });
  }

  const stale = companySignals.filter((s) => s.source === "stale-job");
  if (stale.length) {
    factors.push({
      label: "Vacature blijft hangen → interim-pitch kans",
      points: 12,
      source: "stale-job",
    });
  }

  const agency = companySignals.filter((s) => s.source === "agency-swarm");
  if (agency.length >= 1) {
    factors.push({
      label: "Meerdere bureaus / posts op dezelfde rol",
      points: 10,
      source: "agency-swarm",
    });
  }

  // Desk die ook vast plaatst (bv. finance): een open vacature in je functie is zelf de kans,
  // ook zonder contracttaal. Iets lager dan interim, zodat interim voorgaat.
  const openJob = !hasContract && opts.permanentOk && companySignals.some((s) => s.source === "job-type");
  if (openJob) {
    factors.push({
      label: "Open vacature in jouw functie",
      points: 30,
      source: "job-type",
    });
  }

  if (opts.directClient && (hasContract || openJob)) {
    factors.push({
      label: hasContract ? "Externe contract-rol op jobboard (geen bureau)" : "Werkgever zoekt zelf (geen bureau ertussen)",
      points: 10,
      source: "job-type",
    });
  }

  const feed = opts.feedMatches || [];
  const sameRoleFeed = feed.filter((f) => f.roleLabel === roleLabel);
  if (sameRoleFeed.length) {
    const agencies = [...new Set(sameRoleFeed.map((f) => f.agency))];
    factors.push({
      label: `Ook via recruiter-feed: ${agencies.slice(0, 2).join(", ")} zoekt dezelfde rol voor dit bedrijf`,
      points: 14,
      source: "agency-swarm",
    });
  } else if (feed.length) {
    const agencies = [...new Set(feed.map((f) => f.agency))];
    factors.push({
      label: `${agencies.slice(0, 2).join(", ")} werft ook voor dit bedrijf (andere rol)`,
      points: 6,
      source: "agency-swarm",
    });
  }

  const extracts = companySignals
    .map((s) => {
      const raw = rawOf(s);
      const v = raw.vacancyExtract;
      return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
    })
    .filter(Boolean) as Record<string, unknown>[];

  if (
    extracts.some(
      (e) => e.employment === "contract" || e.employment === "interim" || e.employment === "zzp"
    ) &&
    !hasContract
  ) {
    factors.push({
      label: "AI-extract: contracting/interim/ZZP",
      points: 12,
      source: "ai-extract",
    });
  }
  const stackDepth = Math.max(
    0,
    ...extracts.map((e) => (Array.isArray(e.stack) ? e.stack.length : 0)),
    0
  );
  if (stackDepth >= 3) {
    factors.push({
      label: `AI-extract: stack (${stackDepth} items)`,
      points: Math.min(10, 4 + stackDepth),
      source: "ai-extract",
    });
  }
  if (extracts.some((e) => typeof e.start === "string" && e.start)) {
    factors.push({
      label: "AI-extract: startdatum bekend",
      points: 5,
      source: "ai-extract",
    });
  }

  // Channels / volume — meerdere bronnen = sterker signaal
  const channels = new Set(
    companySignals
      .map((s) => {
        const ch = rawOf(s).channel;
        return typeof ch === "string" ? ch : null;
      })
      .filter(Boolean)
  );
  if (channels.size >= 2) {
    factors.push({
      label: `Op ${channels.size} bronnen tegelijk`,
      points: 14,
      source: "job-type",
    });
  }

  const jobSignals = companySignals.filter((s) => s.source === "job-type");
  const siblings = opts.siblingOpenings ?? 0;
  if (siblings >= 1) {
    factors.push({
      label:
        siblings === 1
          ? "Nog 1 andere open rol bij dit bedrijf"
          : `Nog ${siblings} andere open rollen bij dit bedrijf`,
      points: Math.min(12, 6 + (siblings - 1) * 3),
      source: "job-type",
    });
  } else if (jobSignals.length >= 2 && opts.siblingOpenings === undefined) {
    // Legacy company-bundel: meerdere job-signalen zonder opening-split
    factors.push({
      label: `${jobSignals.length} contract-vacatures bij dit bedrijf`,
      points: Math.min(12, 6 + (jobSignals.length - 2) * 3),
      source: "job-type",
    });
  }

  // Recency must come from FIRST discovery, not the last scrape. seenAt is
  // refreshed on every sync, so scoring on it makes a stale job look brand new.
  const discovered = Math.max(
    ...companySignals.map((s) => {
      const posted = parsePostedAt(rawOf(s));
      const first = s.firstSeenAt?.getTime() ?? s.seenAt.getTime();
      // A board's own posting date beats our discovery date when it is older.
      return posted ? Math.min(posted.getTime(), first) : first;
    })
  );
  const days = (Date.now() - discovered) / (1000 * 60 * 60 * 24);
  if (days <= 1) factors.push({ label: "Net gezien (≤24u)", points: 14 });
  else if (days <= 3) factors.push({ label: "Vers signaal (≤3 dagen)", points: 10 });
  else if (days <= 10) factors.push({ label: "Recent (≤10 dagen)", points: 7 });
  else if (days >= 60) factors.push({ label: "Al >60 dagen open — waarschijnlijk moeizaam", points: -6 });

  // Still being re-posted weeks after discovery = the client has not filled it.
  const lastSeen = Math.max(...companySignals.map((s) => s.seenAt.getTime()));
  const openDays = (lastSeen - discovered) / (1000 * 60 * 60 * 24);
  const seenRecently = (Date.now() - lastSeen) / (1000 * 60 * 60 * 24) <= 4;
  if (days > 10 && days <= 21 && seenRecently) {
    factors.push({ label: "Nog live op de board (≤3 weken)", points: 4 });
  }
  if (openDays >= 21 && seenRecently) {
    factors.push({
      label: `Staat al ${Math.round(openDays)} dagen open en is nog live — klant komt er niet door`,
      points: 10,
    });
  }

  // Posting age + applicants from board raw metadata
  let bestFreshPost = false;
  let bestStaleLowApps = false;
  for (const s of companySignals) {
    const raw = rawOf(s);
    const posted = parsePostedAt(raw);
    const apps = applicantsOf(raw);
    if (posted) {
      const ageDays = (Date.now() - posted.getTime()) / (1000 * 60 * 60 * 24);
      if (ageDays <= 2) bestFreshPost = true;
      if (ageDays >= 14 && (apps === null || apps <= 8)) bestStaleLowApps = true;
    } else if (apps !== null && apps <= 5 && days >= 7) {
      bestStaleLowApps = true;
    }
  }
  if (bestFreshPost) {
    factors.push({
      label: "Net gepost (≤2 dagen op de board)",
      points: 12,
      source: "job-type",
    });
  }
  if (bestStaleLowApps && !stale.length) {
    factors.push({
      label: "Lang open / weinig aanmeldingen → pitch-kans",
      points: 12,
      source: "stale-job",
    });
  }

  let kans = factors.reduce((a, f) => a + f.points, 0);
  kans = Math.max(5, Math.min(SCORE_MAX, kans));

  const status: "hot" | "warm" | "watch" | "cold" =
    kans >= 75 ? "hot" : kans >= 55 ? "warm" : kans >= 35 ? "watch" : "cold";

  const angle = hasContract
    ? bestStaleLowApps
      ? "Contract-rol die blijft hangen — goed moment om te pitchen."
      : bestFreshPost
        ? "Verse contract-vacature — snel reageren."
        : "Staat al als interim/ZZP/contract in de markt — snelle pitch."
    : tenders.length
      ? "Award/project binnen — capaciteit vullen met SM/agile delivery."
      : openJob
        ? "Werkgever zoekt zelf: bied een kandidaat aan of pitch interim zolang de plek openstaat."
        : "Nog geen hard contract-bewijs in de tekst — check de vacature of wacht op een sterker signaal.";

  return { kans, status, factors, sources, roleLabel, angle };
}

/** Score is opgetelde factoren, afgekapt op 100 en getoond als %, net als de zekerheid op Recruiter feed. */
export const SCORE_MAX = 100;
export const SCORE_THRESHOLDS = {
  hot: 75,
  warm: 55,
  watch: 35,
} as const;

/**
 * Uitleg voor /methode en UI — score is geen vaste “inschatting één keer”,
 * maar een herschatting bij elke sync uit actuele signalen.
 */
export const SCORE_METHOD = {
  intro:
    "De kans-score is de som van bewijsfactoren (0–100%). Bij elke sync of refresh herberekenen we die uit de signalen die er nu zijn. Versheidspunten kunnen dus dalen als een vacature ouder wordt; nieuwe vacatures, team-meldingen of extra bronnen kunnen de score verhogen.",
  bands: [
    {
      id: "hot",
      label: "Sterke kans",
      min: SCORE_THRESHOLDS.hot,
      meaning: "Genoeg bewijs om nu te benaderen.",
    },
    {
      id: "warm",
      label: "Warme kans",
      min: SCORE_THRESHOLDS.warm,
      meaning:
        "Scoreband ≥55 — niet dat de score ‘groeit in de tijd’, maar dat er al serieuze signalen zijn. Nog 1–2 sterke factoren en het is hot.",
    },
    {
      id: "watch",
      label: "Volgen",
      min: SCORE_THRESHOLDS.watch,
      meaning: "Gesignaleerd, nog te weinig bewijs voor actie.",
    },
    {
      id: "cold",
      label: "Zwak",
      min: 0,
      meaning: "Lage prioriteit.",
    },
  ],
  factors: [
    { when: "Vacature noemt contract / interim / ZZP", points: "+35" },
    { when: "Externe contract-rol op jobboard (geen bureau)", points: "+10" },
    { when: "Recruiter-feed zoekt dezelfde rol voor dit bedrijf (andere rol: +6)", points: "+14" },
    { when: "Aanbesteding / award", points: "+25–40" },
    { when: "Team-melding (pulse)", points: "+18–35" },
    { when: "Combo contract-vacature + team-melding", points: "+12" },
    { when: "Vacature blijft hangen / weinig aanmeldingen", points: "+12" },
    { when: "Meerdere bureaus op dezelfde rol", points: "+10" },
    { when: "Zelfde kans op ≥2 bronnen", points: "+14" },
    { when: "Andere openingen bij hetzelfde bedrijf", points: "+6–12" },
    { when: "Net gezien (≤24u / ≤3d / ≤10d / nog live ≤3 weken)", points: "+14 / +10 / +7 / +4" },
    { when: "Net gepost op de board (≤2 dagen)", points: "+12" },
    { when: "AI-extract: contracting + stack/start", points: "+5–12" },
  ],
} as const;
