import { createHash } from "crypto";
import { eq } from "drizzle-orm";
import type { Company, RadarEntry, Signal } from "@/lib/db/schema";
import { companies, radarEntries, signals } from "@/lib/db/schema";
import { getDb, hasDatabase } from "@/lib/db/client";
import { companyKey, fingerprintOf, scoreSignals, type FeedClientMatch } from "@/lib/score";
import {
  detectRoleLabel,
  isExternalRole,
  looksLikePermanent,
  matchesContract,
  matchesRole,
  matchesTender,
} from "@/lib/niche";
import { orgContextFromSignals } from "@/lib/org-context";
import { buildApproach, companyLinkedinFromSignals } from "@/lib/approach";
import { borrowHiringManager } from "@/lib/hm-hunt";
import { huntSettings } from "@/lib/hunt";
import { hasCustomNiche } from "@/lib/desk-niche";
import {
  isAgencyName,
  looksLikeIntermediary,
  setLearnedIntermediaries,
  watchedAgencies,
} from "@/lib/agency";
import { loadDeskMeta } from "@/lib/desk-meta";
import { isParkedCompany } from "@/lib/parked";

function slugify(name: string) {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}

/** Dedup-key voor “dezelfde opening” — titel eerst (URL’s verschillen vaak per board). */
export function openingKeyOf(signal: Signal): string {
  const title = signal.title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\(freelancer\)|\(freelance\)|freelancer|freelance|zzp/gi, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  if (title.length >= 10) return `title:${title}`;
  const url = (signal.evidenceUrl || "").split("?")[0].trim().toLowerCase();
  if (url.length > 12) return `url:${url}`;
  return `fp:${signal.fingerprint}`;
}

/** Short stable hash of an opening key, safe to use inside an element id. */
function openingIdHash(key: string): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

/** Board-placeholders / UI-rommel — geen echte opdrachtgevers. */
const ROLE_WORDS =
  /(engineer|developer|analist|analyst|architect|scrum master|consultant|specialist|tester)/;

export function isPlaceholderCompany(name: string): boolean {
  const n = name.trim().toLowerCase();
  if (
    n === "freelance.nl" ||
    n === "freelance.nl opdrachtgever" ||
    n.startsWith("freelance.nl ") ||
    n === "via freelance.nl" ||
    n === "indeed" ||
    n === "linkedin" ||
    // Scrape-restje van een logo-alt in plaats van de bedrijfsnaam.
    n === "afdelingslogo" ||
    n === "bedrijfslogo" ||
    n === "company logo"
  ) {
    return true;
  }
  // Sommige boards zetten de vacaturetitel in het bedrijfsveld ("MLOps Engineer - Netherlands").
  return ROLE_WORDS.test(n) && /( - | \| |\(m\/v|\(m\/f)/.test(n);
}

/**
 * Merge fresh scrape data over what we already know without wiping it.
 * Ingest helpers emit every org field on every run, including `null`, so a
 * plain spread erased hiring managers and contact details found via HM search.
 */
function mergeRaw(
  prev: Record<string, unknown>,
  incoming: Record<string, unknown>
): Record<string, unknown> {
  const next = { ...prev };
  for (const [k, v] of Object.entries(incoming)) {
    if (v === null || v === undefined) continue;
    if (typeof v === "string" && !v.trim()) continue;
    if (Array.isArray(v) && !v.length && Array.isArray(prev[k]) && (prev[k] as unknown[]).length) {
      continue;
    }
    next[k] = v;
  }
  return next;
}

const JUNK_COMPANY =
  /^(indeed|linkedin|glassdoor|facebook|google|youtube|instagram|monster|stepstone|jobbird|nationale vacaturebank|werkzoeken|untitled|n\/a|unknown|confidential|confidential company|vertrouwelijk|onbekend)$/i;

/** Board placeholder or "Confidential" poster — never a real client. */
export function isJunkCompanyName(name: string | null | undefined): boolean {
  const n = (name || "").trim();
  return !n || JUNK_COMPANY.test(n) || isPlaceholderCompany(n);
}

export function isJunkJobTitle(title: string): boolean {
  const t = title.trim();
  if (t.length < 8 || t.length > 160) return true;
  return /sorteer|relevantie|filter|cookie|inloggen|registreer|bekijk alle|pagina \d|nieuwste opdrachten|oudste opdrachten|\\\\/.test(
    t
  );
}

type OpeningBundle = {
  key: string;
  primary: Signal;
  signals: Signal[];
  siblingOpenings: number;
};

/**
 * Vaste banen die onder lossere filters binnenkwamen blijven in de database
 * staan. Hier vallen ze alsnog van de radar, zonder nieuwe (betaalde) sync.
 */
function isPermanentJob(s: Signal): boolean {
  if (s.source !== "job-type") return false;
  // Desk die ook vast plaatst: niets wegfilteren.
  if (!huntSettings().requireContract) return false;
  const raw = s.raw && typeof s.raw === "object" ? (s.raw as Record<string, unknown>) : {};
  if (raw.permanentWatch === true) return true;
  const emp = typeof raw.employmentType === "string" ? raw.employmentType : "";
  const desc = typeof raw.description === "string" ? raw.description : "";
  return !isExternalRole({ text: `${s.title} ${s.summary} ${desc}`, employmentType: emp });
}

/**
 * Eén bundle per unieke vacature-opening bij een bedrijf.
 * Company-brede signalen (pulse/tender/…) hangen aan elke opening mee.
 */
export function buildOpeningBundles(companySignals: Signal[]): OpeningBundle[] {
  const usable = companySignals.filter(
    (s) => s.source !== "hm-post" && !isJunkJobTitle(s.title) && !isPermanentJob(s)
  );
  const jobs = usable.filter((s) => s.source === "job-type");
  const shared = usable.filter((s) => s.source !== "job-type");

  if (!jobs.length) {
    if (!usable.length) return [];
    const sorted = [...usable].sort((a, b) => b.seenAt.getTime() - a.seenAt.getTime());
    return [
      {
        key: "company",
        primary: sorted[0]!,
        signals: sorted,
        siblingOpenings: 0,
      },
    ];
  }

  const byKey = new Map<string, Signal[]>();
  for (const j of jobs) {
    const key = openingKeyOf(j);
    const list = byKey.get(key) || [];
    list.push(j);
    byKey.set(key, list);
  }

  const openings = [...byKey.entries()].map(([key, list]) => {
    const sorted = [...list].sort((a, b) => b.seenAt.getTime() - a.seenAt.getTime());
    return { key, primary: sorted[0]!, jobSignals: sorted };
  });
  openings.sort((a, b) => b.primary.seenAt.getTime() - a.primary.seenAt.getTime());

  const siblingOpenings = Math.max(0, openings.length - 1);

  return openings.map((o) => ({
    key: o.key,
    primary: o.primary,
    signals: [...o.jobSignals, ...shared].sort((a, b) => b.seenAt.getTime() - a.seenAt.getTime()),
    siblingOpenings,
  }));
}

type MemoryDb = {
  companies: Map<string, Company>;
  signals: Map<string, Signal>;
  radar: Map<string, RadarEntry>;
};

const globalForStore = globalThis as unknown as { __bnsStore?: MemoryDb };

function mem(): MemoryDb {
  if (!globalForStore.__bnsStore) {
    globalForStore.__bnsStore = {
      companies: new Map(),
      signals: new Map(),
      radar: new Map(),
    };
  }
  return globalForStore.__bnsStore;
}

function companyIdFor(name: string) {
  return `co_${slugify(name)}`;
}

export type IngestInput = {
  source: string;
  company: string;
  title: string;
  summary: string;
  evidenceUrl?: string | null;
  employmentHint?: string | null;
  sector?: string;
  seenAt?: Date;
  raw?: Record<string, unknown>;
};

/** Infer provenance channel — never silently call live market hits "seed". */
export function resolveChannel(
  input: Pick<IngestInput, "source" | "evidenceUrl" | "raw">,
  existingChannel?: string | null
): string {
  const fromRaw = input.raw?.channel;
  if (typeof fromRaw === "string" && fromRaw) return fromRaw;

  const url = (input.evidenceUrl || "").toLowerCase();
  if (url.includes("linkedin.com/jobs") || url.includes("linkedin.com/jobs/view")) {
    return "linkedin-jobs";
  }
  if (url.includes("indeed.") || url.includes("nl.indeed.")) return "indeed";
  if (url.includes("freelance.nl")) return "freelance-nl";
  if (url.includes("tenderned.nl")) return "tenderned";
  if (input.source === "agency-swarm" || input.raw?.recruiterFeed) return "recruiter-feed";

  if (existingChannel && existingChannel !== "seed") return existingChannel;

  if (input.source === "tender") return "tenderned";
  if (input.source === "pulse") return "pulse";
  if (input.raw?.market) return "linkedin-jobs";
  if (input.raw?.firecrawl) return "firecrawl-careers";
  if (input.raw?.seed || input.raw?.demo) return "seed";

  if (existingChannel === "seed") return "seed";
  return existingChannel || "seed";
}

function nicheOk(input: IngestInput) {
  const blob = `${input.title} ${input.summary}`;
  const isTender = input.source === "tender";
  const isPulse = input.source === "pulse";

  if (isTender && !matchesTender(blob) && !matchesRole(blob)) {
    return { ok: false as const, reason: "outside-niche" };
  }
  const isAgencyFeed =
    input.source === "agency-swarm" ||
    (typeof input.raw?.channel === "string" && input.raw.channel === "recruiter-feed");
  // Bureau-feeds: vacaturefilter gebeurt upstream; rollen mogen breder dan Instellingen-hunt.
  // Eigen vakgebied (bv. finance): dan alleen posts in je eigen functies.
  if (!isTender && !isPulse && (!isAgencyFeed || hasCustomNiche()) && !matchesRole(blob)) {
    return { ok: false as const, reason: "outside-niche" };
  }

  // Contract/ZZP/interim is verplicht voor market-hits (pulse/tender/bureau-feeds uitgezonderd).
  // permanentWatch: vaste rol die we stil bewaren voor lucky shots — nooit op de radar.
  if (
    !isTender &&
    !isPulse &&
    !isAgencyFeed &&
    input.raw?.permanentWatch !== true &&
    huntSettings().requireContract &&
    !isContractish(input, blob)
  ) {
    return { ok: false as const, reason: "no-contract-zzp" };
  }

  return { ok: true as const, blob };
}

/** Hard gate: alleen externe plaatsing (ZZP/interim/contract) — geen vast dienstverband. */
export function isContractish(
  input: Pick<IngestInput, "employmentHint" | "raw">,
  blob: string
): boolean {
  const emp =
    typeof input.raw?.employmentType === "string" ? String(input.raw.employmentType) : "";
  if (isExternalRole({ text: blob, employmentType: emp })) return true;

  // Alleen een expliciete hint van de bron zelf telt nog mee; de generieke
  // hint "contract" wordt door onze eigen ingest gezet en is dus geen bewijs.
  const hint = (input.employmentHint || "").toLowerCase();
  return /interim|zzp|freelance|detach/.test(hint) && !looksLikePermanent(blob);
}

async function ensureCompanyPg(name: string, sector?: string): Promise<Company> {
  const db = getDb();
  const id = companyIdFor(name);
  const existing = await db.query.companies.findFirst({ where: eq(companies.id, id) });
  if (existing) return existing;
  const row: Company = {
    id,
    name,
    slug: slugify(name),
    sector: sector || null,
    createdAt: new Date(),
  };
  await db.insert(companies).values(row).onConflictDoNothing();
  return (await db.query.companies.findFirst({ where: eq(companies.id, id) })) || row;
}

function ensureCompanyMem(store: MemoryDb, name: string, sector?: string): Company {
  const id = companyIdFor(name);
  const existing = store.companies.get(id);
  if (existing) return existing;
  const row: Company = {
    id,
    name,
    slug: slugify(name),
    sector: sector || null,
    createdAt: new Date(),
  };
  store.companies.set(id, row);
  return row;
}

/**
 * Eén rotte scrape-waarde liet de hele run klappen. Een post afkappen op 1200
 * tekens knipt een emoji doormidden; die losse surrogate sloopt de JSON naar
 * Postgres. Idem voor \u0000 en een onparsebare postdatum.
 */
function sanitizeInput(input: IngestInput): IngestInput {
  const clean = (v: string | null | undefined) =>
    typeof v === "string" ? v.replace(/\p{Surrogate}/gu, "").replace(/\0/g, "") : v;
  const deepClean = (value: unknown): unknown => {
    if (typeof value === "string") return clean(value);
    if (Array.isArray(value)) return value.map(deepClean);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, deepClean(v)])
      );
    }
    return value;
  };
  const raw = input.raw ? (deepClean(input.raw) as typeof input.raw) : input.raw;
  const seenAt =
    input.seenAt && !Number.isNaN(input.seenAt.getTime()) ? input.seenAt : undefined;
  return {
    ...input,
    company: clean(input.company) as string,
    title: clean(input.title) as string,
    summary: clean(input.summary) as string,
    evidenceUrl: clean(input.evidenceUrl),
    seenAt,
    raw,
  };
}

// NOTE: there used to be a radar_entries cache rebuilt on every ingested
// signal (one DELETE + N INSERTs per signal). `listRadar` always recomputes
// from signals + companies and never read it back, so the writes were pure
// overhead during sync and two concurrent ingests for the same company could
// collide on the primary key and abort the run. The table is kept for
// migration compatibility but is no longer written per signal.

export async function ingestSignal(rawInput: IngestInput): Promise<{
  ok: boolean;
  reason?: string;
  signal?: Signal;
  created?: boolean;
}> {
  const input = sanitizeInput(rawInput);
  const gate = nicheOk(input);
  if (!gate.ok) return { ok: false, reason: gate.reason };
  const blob = gate.blob;

  if (hasDatabase()) {
    const db = getDb();
    const company = await ensureCompanyPg(input.company, input.sector);
    const seenAt = input.seenAt || new Date();
    const fp = fingerprintOf({
      source: input.source,
      company: input.company,
      title: input.title,
      evidenceUrl: input.evidenceUrl,
    });

    const existing = await db.query.signals.findFirst({
      where: eq(signals.fingerprint, fp),
    });

    if (existing) {
      const prevRaw = (existing.raw && typeof existing.raw === "object" ? existing.raw : {}) as Record<
        string,
        unknown
      >;
      const channel = resolveChannel(
        { ...input, evidenceUrl: input.evidenceUrl ?? existing.evidenceUrl },
        typeof prevRaw.channel === "string" ? prevRaw.channel : null
      );
      const updated: Signal = {
        ...existing,
        seenAt,
        summary: input.summary || existing.summary,
        evidenceUrl: input.evidenceUrl ?? existing.evidenceUrl,
        employmentHint: input.employmentHint ?? existing.employmentHint,
        raw: { ...mergeRaw(prevRaw, input.raw || {}), channel },
      };
      await db
        .update(signals)
        .set({
          seenAt: updated.seenAt,
          summary: updated.summary,
          evidenceUrl: updated.evidenceUrl,
          employmentHint: updated.employmentHint,
          raw: updated.raw,
        })
        .where(eq(signals.id, existing.id));
      return { ok: true, signal: updated, created: false };
    }

    const employment = input.employmentHint || (matchesContract(blob) ? "contract" : "unknown");
    const channel = resolveChannel(input, null);
    const signal: Signal = {
      id: `sig_${fp}`,
      companyId: company.id,
      source: input.source,
      title: input.title,
      roleLabel: detectRoleLabel(blob),
      summary: input.summary,
      evidenceUrl: input.evidenceUrl || null,
      employmentHint: employment,
      raw: { ...(input.raw || {}), channel },
      seenAt,
      firstSeenAt: seenAt,
      fingerprint: fp,
    };
    await db.insert(signals).values(signal);
    return { ok: true, signal, created: true };
  }

  const store = mem();
  const company = ensureCompanyMem(store, input.company, input.sector);
  const seenAt = input.seenAt || new Date();
  const fp = fingerprintOf({
    source: input.source,
    company: input.company,
    title: input.title,
    evidenceUrl: input.evidenceUrl,
  });

  const existing = [...store.signals.values()].find((s) => s.fingerprint === fp);
  if (existing) {
    const prevRaw = (existing.raw && typeof existing.raw === "object" ? existing.raw : {}) as Record<
      string,
      unknown
    >;
    const channel = resolveChannel(
      { ...input, evidenceUrl: input.evidenceUrl ?? existing.evidenceUrl },
      typeof prevRaw.channel === "string" ? prevRaw.channel : null
    );
    const updated: Signal = {
      ...existing,
      seenAt,
      summary: input.summary || existing.summary,
      evidenceUrl: input.evidenceUrl ?? existing.evidenceUrl,
      employmentHint: input.employmentHint ?? existing.employmentHint,
      raw: { ...mergeRaw(prevRaw, input.raw || {}), channel },
    };
    store.signals.set(existing.id, updated);
    return { ok: true, signal: updated, created: false };
  }

  const employment = input.employmentHint || (matchesContract(blob) ? "contract" : "unknown");
  const channel = resolveChannel(input, null);
  const signal: Signal = {
    id: `sig_${fp}`,
    companyId: company.id,
    source: input.source,
    title: input.title,
    roleLabel: detectRoleLabel(blob),
    summary: input.summary,
    evidenceUrl: input.evidenceUrl || null,
    employmentHint: employment,
    raw: { ...(input.raw || {}), channel },
    seenAt,
    firstSeenAt: seenAt,
    fingerprint: fp,
  };
  store.signals.set(signal.id, signal);
  return { ok: true, signal, created: true };
}

/**
 * Bouw radar uit signalen + score in-memory.
 * Eén rij per bedrijf; openingen (met eigen score) als nested array.
 */
/** Feed posts whose client we know (bevestigd, of AI ≥80%), keyed by company. */
function feedClientIndex(all: Signal[], coMap: Map<string, Company>) {
  const index = new Map<string, FeedClientMatch[]>();
  for (const s of all) {
    const raw = (s.raw && typeof s.raw === "object" ? s.raw : {}) as Record<string, unknown>;
    if (s.source !== "agency-swarm" && !raw.recruiterFeed) continue;
    const review = raw.leadReview as { status?: string; clientName?: string } | undefined;
    const ai = raw.aiClientGuess as { guess?: { name?: string; confidence?: number } } | undefined;
    if (review?.status === "rejected") continue;
    const confirmed = review?.status === "confirmed" && Boolean(review.clientName);
    const name = confirmed
      ? review!.clientName!
      : ai?.guess?.name && (ai.guess.confidence ?? 0) >= 80
        ? ai.guess.name
        : null;
    if (!name) continue;
    const key = companyKey(name);
    if (key.length < 2) continue;
    const agency =
      (typeof raw.agencyName === "string" && raw.agencyName) || coMap.get(s.companyId)?.name || "Bureau";
    const list = index.get(key) || [];
    list.push({ agency, roleLabel: s.roleLabel, confirmed });
    index.set(key, list);
  }
  return index;
}

/**
 * Vacatures die we als vast dienstverband buiten de radar houden. Zichtbaar
 * maken telt: zonder dat getal lijkt het alsof er simpelweg weinig in de markt is.
 */
export type AgencySuggestion = {
  id: string;
  name: string;
  /** Aantal contract-vacatures van dit bureau op jouw rollen. */
  openings: number;
  roles: string[];
  linkedinUrl: string | null;
  lastSeen: Date;
};

/**
 * Bureaus die we van Jobboards wegfilteren, maar die wél op jouw rollen
 * sourcen — dus concurrenten op dezelfde opdracht. Hun recruiters zijn de
 * beste kandidaten voor de feed: via hun posts zie je de eindklant.
 */
function buildAgencySuggestions(
  all: Signal[],
  coMap: Map<string, Company>
): AgencySuggestion[] {
  const watched = new Set(watchedAgencies().map((a) => companyKey(a.name)));
  const byCompany = new Map<string, AgencySuggestion & { roleSet: Set<string> }>();

  for (const s of all) {
    if (s.source !== "job-type") continue;
    const co = coMap.get(s.companyId);
    if (!co || isPlaceholderCompany(co.name)) continue;
    if (!isAgencyName(co.name) && !looksLikeIntermediary(co.name)) continue;
    if (watched.has(companyKey(co.name))) continue;
    if (isPermanentJob(s)) continue;

    const raw = s.raw && typeof s.raw === "object" ? (s.raw as Record<string, unknown>) : {};
    const entry =
      byCompany.get(co.id) ||
      {
        id: co.id,
        name: co.name,
        openings: 0,
        roles: [] as string[],
        roleSet: new Set<string>(),
        linkedinUrl: null as string | null,
        lastSeen: s.seenAt,
      };
    entry.openings += 1;
    const role = detectRoleLabel(`${s.title} ${s.summary}`) || s.roleLabel;
    if (role) entry.roleSet.add(role);
    if (!entry.linkedinUrl && typeof raw.companyLinkedinUrl === "string") {
      entry.linkedinUrl = cleanLinkedInCompanyUrl(raw.companyLinkedinUrl);
    }
    if (s.seenAt > entry.lastSeen) entry.lastSeen = s.seenAt;
    byCompany.set(co.id, entry);
  }

  return [...byCompany.values()]
    .map(({ roleSet, ...rest }) => ({ ...rest, roles: dedupeRoles([...roleSet]) }))
    .sort((a, b) => b.openings - a.openings || b.lastSeen.getTime() - a.lastSeen.getTime());
}

/** "Business Analyst" en "Business Analist" zijn dezelfde rol. */
function dedupeRoles(roles: string[]): string[] {
  const seen = new Map<string, string>();
  for (const r of roles) {
    const key = r.toLowerCase().replace(/analist/g, "analyst").replace(/[^a-z]/g, "");
    if (!seen.has(key)) seen.set(key, r);
  }
  return [...seen.values()].slice(0, 3);
}

/** LinkedIn geeft landprefixen en trk-parameters mee; die willen we niet opslaan. */
function cleanLinkedInCompanyUrl(raw: string): string | null {
  const m = raw.match(/linkedin\.com\/company\/([^/?#\s]+)/i);
  if (!m) return null;
  return `https://www.linkedin.com/company/${m[1].replace(/\/+$/, "")}`;
}

export async function listAgencySuggestions(): Promise<AgencySuggestion[]> {
  if (hasDatabase()) {
    const db = getDb();
    const [all, cos] = await Promise.all([
      db.query.signals.findMany(),
      db.query.companies.findMany(),
    ]);
    return buildAgencySuggestions(all, new Map(cos.map((c) => [c.id, c])));
  }
  const store = mem();
  return buildAgencySuggestions([...store.signals.values()], store.companies);
}

export async function countPermanentJobs(): Promise<number> {
  if (hasDatabase()) {
    const all = await getDb().query.signals.findMany();
    return all.filter(isPermanentJob).length;
  }
  return [...mem().signals.values()].filter(isPermanentJob).length;
}

/**
 * Lucky shot: een vaste (interne) rol die al maanden openstaat. Na ~3 maanden
 * staat een bedrijf vaak open voor een interim-oplossing. LinkedIn toont alleen
 * vacatures van de laatste 30 dagen, dus "lang open" zien we via reposts:
 * dezelfde titel bij hetzelfde bedrijf telt als één rol.
 */
export const LUCKY_SHOT = { luckyDays: 90, watchDays: 45, activeDays: 21 } as const;

export type LuckyShot = {
  key: string;
  company: string;
  companyId: string;
  title: string;
  url: string | null;
  firstSeen: string;
  lastSeen: string;
  ageDays: number;
  posts: number;
  status: "lucky" | "watch";
};

function luckyTitleKey(title: string) {
  return title
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/\b(m\/v\/x|m\/v|v\/m|h\/v|m\/f\/d|nl|en)\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function buildLuckyShots(all: Signal[], coMap: Map<string, Company>, rejected: Set<string>, now = Date.now()) {
  const DAY = 86_400_000;
  type Group = Omit<LuckyShot, "ageDays" | "status" | "firstSeen" | "lastSeen"> & { first: number; last: number };
  const groups = new Map<string, Group>();
  let oldest = now;

  for (const s of all) {
    if (s.source !== "job-type" || !isPermanentJob(s) || isJunkJobTitle(s.title)) continue;
    const co = coMap.get(s.companyId);
    if (!co || isPlaceholderCompany(co.name) || isAgencyName(co.name) || looksLikeIntermediary(co.name)) continue;
    if (rejected.has(co.id) || isParkedCompany(co.name)) continue;

    const raw = s.raw && typeof s.raw === "object" ? (s.raw as Record<string, unknown>) : {};
    const posted = typeof raw.postedAt === "string" ? new Date(raw.postedAt).getTime() : NaN;
    const first = Math.min(s.firstSeenAt.getTime(), Number.isNaN(posted) ? Infinity : posted);
    const last = s.seenAt.getTime();
    oldest = Math.min(oldest, s.firstSeenAt.getTime());

    const key = `${companyKey(co.name)}|${luckyTitleKey(s.title)}`;
    const g = groups.get(key);
    if (!g) {
      groups.set(key, { key, company: co.name, companyId: co.id, title: s.title, url: s.evidenceUrl, posts: 1, first, last });
      continue;
    }
    g.posts += 1;
    g.first = Math.min(g.first, first);
    if (last > g.last) {
      g.last = last;
      g.url = s.evidenceUrl || g.url;
      g.title = s.title;
    }
  }

  const shots: LuckyShot[] = [];
  for (const g of groups.values()) {
    if (now - g.last > LUCKY_SHOT.activeDays * DAY) continue;
    const ageDays = Math.floor((now - g.first) / DAY);
    if (ageDays < LUCKY_SHOT.watchDays && g.posts < 2) continue;
    const { first, last, ...rest } = g;
    shots.push({
      ...rest,
      firstSeen: new Date(first).toISOString(),
      lastSeen: new Date(last).toISOString(),
      ageDays,
      status: ageDays >= LUCKY_SHOT.luckyDays ? "lucky" : "watch",
    });
  }
  shots.sort((a, b) => (a.status === b.status ? b.ageDays - a.ageDays : a.status === "lucky" ? -1 : 1));
  return {
    shots,
    tracked: groups.size,
    trackingSince: groups.size ? new Date(oldest).toISOString() : null,
  };
}

export async function listLuckyShots() {
  const meta = await loadDeskMeta();
  const rejected = new Set(Object.keys(meta.rejectedCompanies || {}));
  if (hasDatabase()) {
    const db = getDb();
    const [all, cos] = await Promise.all([
      db.query.signals.findMany({ where: eq(signals.source, "job-type") }),
      db.query.companies.findMany(),
    ]);
    return buildLuckyShots(all, new Map(cos.map((c) => [c.id, c])), rejected);
  }
  const store = mem();
  return buildLuckyShots([...store.signals.values()], store.companies, rejected);
}

export async function listRadar() {
  const meta = await loadDeskMeta();
  const rejected = meta.rejectedCompanies || {};
  setLearnedIntermediaries(Object.values(rejected).map((r) => r.name));

  function buildCompanyRows(
    byCompany: Map<string, Signal[]>,
    coMap: Map<string, Company>,
    feedIndex: Map<string, FeedClientMatch[]>
  ) {
    const rows = [];
    for (const [companyId, companySignals] of byCompany) {
      const company = coMap.get(companyId);
      if (!company || !companySignals.length) continue;
      if (isPlaceholderCompany(company.name)) continue;
      // Bureau/recruiter-feeds horen op Bureaus, niet als directe Radar-eindklant
      if (isAgencyName(company.name) || looksLikeIntermediary(company.name)) continue;
      if (rejected[companyKey(company.name)]) continue;
      if (isParkedCompany(company.name)) continue;
      const onlyAgencyFeed = companySignals.every(
        (s) =>
          s.source === "agency-swarm" ||
          (s.raw && typeof s.raw === "object" && (s.raw as { recruiterFeed?: boolean }).recruiterFeed)
      );
      if (onlyAgencyFeed) continue;

      const bundles = buildOpeningBundles(companySignals);
      if (!bundles.length) continue;

      const feedMatches = feedIndex.get(companyKey(company.name)) || [];
      const openings = bundles.map((bundle) => {
        const scored = scoreSignals(bundle.signals, {
          primary: bundle.primary,
          siblingOpenings: bundle.siblingOpenings,
          directClient: true,
          feedMatches,
          permanentOk: !huntSettings().requireContract,
        });
        const org = orgContextFromSignals(bundle.signals);
        const approach = buildApproach({
          company: company.name,
          roleLabel: scored.roleLabel,
          openingTitle: bundle.primary.title,
          org,
          companyLinkedinUrl: companyLinkedinFromSignals(bundle.signals),
          sector: company.sector,
        });
        // Stable across re-posts: keyed on the opening, not on the newest
        // signal's fingerprint (which changes when the vacancy URL changes and
        // would orphan the CRM stage + hiring manager stored under the old id).
        const id =
          bundle.key === "company"
            ? `rad_${companyId}_${slugify(scored.roleLabel)}`
            : `rad_${companyId}_${openingIdHash(bundle.key)}`;
        return {
          id,
          roleLabel: scored.roleLabel,
          openingTitle: bundle.primary.title,
          status: scored.status,
          kans: scored.kans,
          angle: scored.angle,
          sources: scored.sources,
          factors: scored.factors,
          signals: bundle.signals,
          org,
          approach,
          hiringManager: org.hiringManager,
          updatedAt: bundle.signals[0]?.seenAt || new Date(),
        };
      });
      openings.sort((a, b) => b.kans - a.kans);
      const dismissed = meta.dismissedOpenings || {};
      const visibleOpenings = openings.filter((o) => !dismissed[o.id]);
      if (!visibleOpenings.length) continue;
      const withHm = borrowHiringManager(visibleOpenings).map((o) => ({
        ...o,
        hiringManager: o.org.hiringManager,
        approach: buildApproach({
          company: company.name,
          roleLabel: o.roleLabel,
          openingTitle: o.openingTitle,
          org: o.org,
          companyLinkedinUrl: companyLinkedinFromSignals(o.signals),
          sector: company.sector,
        }),
      }));

      const best = withHm[0]!;
      const roleLabels = [...new Set(withHm.map((o) => o.roleLabel))];
      rows.push({
        id: `rad_${companyId}`,
        companyId,
        roleLabel:
          withHm.length === 1
            ? best.roleLabel
            : roleLabels.length <= 2
              ? roleLabels.join(" · ")
              : `${withHm.length} rollen`,
        openingTitle:
          withHm.length === 1
            ? best.openingTitle
            : withHm.map((o) => o.openingTitle).join(" · "),
        openingsAtCompany: withHm.length,
        openings: withHm,
        status: best.status,
        kans: best.kans,
        hiringManager: null as string | null,
        angle:
          withHm.length === 1
            ? best.angle
            : `${withHm.length} open rollen bij dit bedrijf — score per opening.`,
        sources: [...new Set(withHm.flatMap((o) => o.sources))],
        factors: best.factors,
        updatedAt: withHm.reduce(
          (max, o) => (o.updatedAt > max ? o.updatedAt : max),
          withHm[0]!.updatedAt
        ),
        company,
        signals: withHm.flatMap((o) => o.signals),
      });
    }
    return rows.sort(
      (a, b) => b.kans - a.kans || a.company.name.localeCompare(b.company.name, "nl")
    );
  }

  if (hasDatabase()) {
    const db = getDb();
    const [allSignals, cos] = await Promise.all([
      db.query.signals.findMany(),
      db.query.companies.findMany(),
    ]);
    const coMap = new Map(cos.map((c) => [c.id, c]));
    const byCompany = new Map<string, typeof allSignals>();
    for (const s of allSignals) {
      if (s.source === "hm-post") continue;
      const list = byCompany.get(s.companyId) || [];
      list.push(s);
      byCompany.set(s.companyId, list);
    }
    return buildCompanyRows(byCompany, coMap, feedClientIndex(allSignals, coMap));
  }

  const store = mem();
  const coMap = store.companies;
  const byCompany = new Map<string, Signal[]>();
  for (const s of store.signals.values()) {
    if (s.source === "hm-post") continue;
    const list = byCompany.get(s.companyId) || [];
    list.push(s);
    byCompany.set(s.companyId, list);
  }
  return buildCompanyRows(byCompany, coMap, feedClientIndex([...store.signals.values()], coMap));
}

export async function getRadarDetail(id: string) {
  const rows = await listRadar();
  return rows.find((r) => r.id === id) || null;
}

export async function patchSignalRaw(signalId: string, patch: Record<string, unknown>) {
  if (hasDatabase()) {
    const db = getDb();
    const row = await db.query.signals.findFirst({ where: eq(signals.id, signalId) });
    if (!row) return null;
    const prev = (row.raw && typeof row.raw === "object" ? row.raw : {}) as Record<string, unknown>;
    const raw = { ...prev, ...patch };
    await db.update(signals).set({ raw }).where(eq(signals.id, signalId));
    return { ...row, raw };
  }
  const store = mem();
  const row = store.signals.get(signalId);
  if (!row) return null;
  const prev = (row.raw && typeof row.raw === "object" ? row.raw : {}) as Record<string, unknown>;
  const updated = { ...row, raw: { ...prev, ...patch } };
  store.signals.set(signalId, updated);
  return updated;
}

/**
 * Signals that can become a bureau lead (recruiter feeds + agency-posted jobs).
 * Deliberately not capped: a global recency cap silently dropped confirmed
 * leads out of Bureaus and Kansen once the store grew past the limit.
 */
export async function listAgencySignals() {
  const isAgencyFeed = (s: Signal & { company?: Company }) => {
    if (s.source === "agency-swarm") return true;
    if ((s.raw as { recruiterFeed?: boolean } | null)?.recruiterFeed) return true;
    const name = s.company?.name ?? "";
    if (isAgencyName(name)) return true;
    // Contract-vacature van een bemiddelaar: hoort niet op Jobboards als
    // eindklant, maar de eindklant is er wél uit terug te zoeken.
    return s.source === "job-type" && looksLikeIntermediary(name) && !isPermanentJob(s);
  };

  if (hasDatabase()) {
    const db = getDb();
    const [rows, cos] = await Promise.all([
      db.query.signals.findMany(),
      db.query.companies.findMany(),
    ]);
    const coMap = new Map(cos.map((c) => [c.id, c]));
    return rows
      .filter((s) => s.source !== "hm-post")
      .map((s) => ({ ...s, company: coMap.get(s.companyId)! }))
      .filter((s) => s.company && isAgencyFeed(s))
      .sort((a, b) => b.seenAt.getTime() - a.seenAt.getTime());
  }

  const store = mem();
  return [...store.signals.values()]
    .filter((s) => s.source !== "hm-post")
    .map((s) => ({ ...s, company: store.companies.get(s.companyId)! }))
    .filter((s) => s.company && isAgencyFeed(s))
    .sort((a, b) => b.seenAt.getTime() - a.seenAt.getTime());
}

export async function listSignals(limit = 40) {
  if (hasDatabase()) {
    const db = getDb();
    const rows = await db.query.signals.findMany();
    const cos = await db.query.companies.findMany();
    const coMap = new Map(cos.map((c) => [c.id, c]));
    return rows
      .filter((s) => s.source !== "hm-post")
      .sort((a, b) => b.seenAt.getTime() - a.seenAt.getTime())
      .slice(0, limit)
      .map((s) => ({ ...s, company: coMap.get(s.companyId)! }));
  }

  const store = mem();
  return [...store.signals.values()]
    .filter((s) => s.source !== "hm-post")
    .sort((a, b) => b.seenAt.getTime() - a.seenAt.getTime())
    .slice(0, limit)
    .map((s) => ({
      ...s,
      company: store.companies.get(s.companyId)!,
    }));
}

export async function stats(radarRows?: Awaited<ReturnType<typeof listRadar>>) {
  const radar = radarRows ?? (await listRadar());
  let signalCount = 0;
  if (hasDatabase()) {
    const db = getDb();
    const rows = await db.query.signals.findMany({
      columns: { id: true, source: true },
    });
    signalCount = rows.filter((s) => s.source !== "hm-post").length;
  } else {
    signalCount = [...mem().signals.values()].filter((s) => s.source !== "hm-post").length;
  }
  return {
    companies: radar.length,
    openings: radar.reduce((a, r) => a + (r.openingsAtCompany || r.openings?.length || 1), 0),
    hot: radar.filter((r) => r.status === "hot").length,
    warm: radar.filter((r) => r.status === "warm").length,
    signals: signalCount,
    niche: "Markt · contracting-ruimte volgens Instellingen",
    persistence: hasDatabase() ? "postgres" : "memory",
  };
}

export async function resetStore() {
  if (hasDatabase()) {
    const db = getDb();
    await db.delete(radarEntries);
    await db.delete(signals);
    await db.delete(companies);
    return stats();
  }
  globalForStore.__bnsStore = {
    companies: new Map(),
    signals: new Map(),
    radar: new Map(),
  };
  return stats();
}
