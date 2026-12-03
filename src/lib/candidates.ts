/**
 * Kandidaten zoeken, scoren en (met de hand) benaderen.
 *
 * Bronnen:
 *  - Lusha Prospecting (zoeken op functie, plaats, werkgever, skills). Geen scraping.
 *  - Een profiel dat de recruiter zelf uit LinkedIn (Recruiter) kopieert en plakt.
 *
 * AVG-afspraken die hier in code zitten:
 *  - Elk bericht noemt de bron en hoe je je afmeldt.
 *  - Afgemeld = nooit meer opnieuw toevoegen (opt-out-lijst), persoonsgegevens weg.
 *  - Niet benaderd of afgewezen na 30 dagen: weg. Benaderd zonder vervolg na 90 dagen: weg.
 *  - Maximaal DAILY_CONTACT_LIMIT keer "benaderd" per dag.
 */

import { neon } from "@neondatabase/serverless";
import { databaseUrl } from "@/lib/db/client";
import { aiJsonCompletion } from "@/lib/ai-client";
import { normalizeLinkedinProfile } from "@/lib/lusha";

export const DAILY_CONTACT_LIMIT = 25;
const KEEP_NEW_DAYS = 30;
const KEEP_CONTACTED_DAYS = 90;

export type CandidateSource = "lusha" | "profiel";
export type CandidateStatus = "nieuw" | "goedgekeurd" | "benaderd" | "afgewezen";

export type SearchCriteria = {
  /** Vrije naam van de zoektocht, bijv. "Java Amsterdam". */
  label: string;
  titles: string[];
  city: string;
  minYears: number | null;
  /** Bonus als iemand hier werkt of werkte. */
  companies: string[];
  /** Alleen mensen die eerder bij `companies` werkten (Lusha-filter). */
  onlyFormerAtCompanies: boolean;
  skills: string[];
  freelanceOnly: boolean;
  /** Korte omschrijving van de opdracht voor het bericht. */
  assignment: string;
  signature: string;
};

export type ScoreFactor = { label: string; points: number; max: number; note: string };

export type Candidate = {
  id: string;
  batch: string;
  source: CandidateSource;
  fullName: string;
  title: string;
  company: string;
  city: string;
  linkedinUrl: string | null;
  previousCompanies: string[];
  skills: string[];
  yearsInRole: number | null;
  yearsTotal: number | null;
  freelance: boolean;
  score: number;
  factors: ScoreFactor[];
  criteria: SearchCriteria;
  message: string;
  status: CandidateStatus;
  email: string | null;
  phone: string | null;
  enriched: boolean;
  createdAt: string;
  contactedAt: string | null;
};

type Profile = Pick<
  Candidate,
  | "fullName"
  | "title"
  | "company"
  | "city"
  | "linkedinUrl"
  | "previousCompanies"
  | "skills"
  | "yearsInRole"
  | "yearsTotal"
  | "freelance"
>;

/* ------------------------------------------------------------------ */
/* Opslag                                                               */
/* ------------------------------------------------------------------ */

function sql() {
  const url = databaseUrl();
  if (!url) throw new Error("DATABASE_URL ontbreekt");
  return neon(url);
}

let ready: Promise<void> | null = null;

async function ensureTables() {
  if (!ready) {
    ready = (async () => {
      const q = sql();
      await q`
        CREATE TABLE IF NOT EXISTS candidates (
          id TEXT PRIMARY KEY,
          owner_email TEXT NOT NULL,
          batch TEXT NOT NULL,
          source TEXT NOT NULL,
          source_key TEXT NOT NULL,
          full_name TEXT NOT NULL,
          title TEXT NOT NULL DEFAULT '',
          company TEXT NOT NULL DEFAULT '',
          city TEXT NOT NULL DEFAULT '',
          linkedin_url TEXT,
          previous_companies JSONB NOT NULL DEFAULT '[]'::jsonb,
          skills JSONB NOT NULL DEFAULT '[]'::jsonb,
          years_in_role REAL,
          years_total REAL,
          freelance BOOLEAN NOT NULL DEFAULT false,
          score INTEGER NOT NULL DEFAULT 0,
          factors JSONB NOT NULL DEFAULT '[]'::jsonb,
          criteria JSONB NOT NULL DEFAULT '{}'::jsonb,
          message TEXT NOT NULL DEFAULT '',
          status TEXT NOT NULL DEFAULT 'nieuw',
          email TEXT,
          phone TEXT,
          enriched BOOLEAN NOT NULL DEFAULT false,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          contacted_at TIMESTAMPTZ
        )
      `;
      await q`CREATE UNIQUE INDEX IF NOT EXISTS candidates_owner_key_idx ON candidates (owner_email, source_key)`;
      await q`
        CREATE TABLE IF NOT EXISTS candidate_optouts (
          key TEXT PRIMARY KEY,
          created_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `;
    })().catch((err) => {
      ready = null;
      throw err;
    });
  }
  return ready;
}

/** Bewaartermijnen afdwingen. Draait bij elke lijst-opvraag. */
async function purgeExpired() {
  const q = sql();
  await q`
    DELETE FROM candidates
    WHERE (status IN ('nieuw', 'afgewezen', 'goedgekeurd') AND created_at < now() - make_interval(days => ${KEEP_NEW_DAYS}))
       OR (status = 'benaderd' AND contacted_at < now() - make_interval(days => ${KEEP_CONTACTED_DAYS}))
  `;
}

function optoutKeys(p: { linkedinUrl?: string | null; sourceKey?: string; email?: string | null }) {
  const keys: string[] = [];
  if (p.sourceKey) keys.push(p.sourceKey);
  const li = normalizeLinkedinProfile(p.linkedinUrl);
  if (li) keys.push(`li:${li.toLowerCase()}`);
  if (p.email) keys.push(`mail:${p.email.trim().toLowerCase()}`);
  return keys;
}

async function isOptedOut(keys: string[]) {
  if (!keys.length) return false;
  const rows = await sql()`SELECT 1 FROM candidate_optouts WHERE key = ANY(${keys}) LIMIT 1`;
  return rows.length > 0;
}

type Row = Record<string, unknown>;

function toCandidate(r: Row): Candidate {
  const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
  return {
    id: String(r.id),
    batch: String(r.batch),
    source: r.source as CandidateSource,
    fullName: String(r.full_name),
    title: String(r.title || ""),
    company: String(r.company || ""),
    city: String(r.city || ""),
    linkedinUrl: (r.linkedin_url as string) || null,
    previousCompanies: (r.previous_companies as string[]) || [],
    skills: (r.skills as string[]) || [],
    yearsInRole: r.years_in_role == null ? null : Number(r.years_in_role),
    yearsTotal: r.years_total == null ? null : Number(r.years_total),
    freelance: Boolean(r.freelance),
    score: Number(r.score || 0),
    factors: (r.factors as ScoreFactor[]) || [],
    criteria: r.criteria as SearchCriteria,
    message: String(r.message || ""),
    status: r.status as CandidateStatus,
    email: (r.email as string) || null,
    phone: (r.phone as string) || null,
    enriched: Boolean(r.enriched),
    createdAt: iso(r.created_at) || new Date().toISOString(),
    contactedAt: iso(r.contacted_at),
  };
}

export async function listCandidates(owner: string) {
  await ensureTables();
  await purgeExpired();
  const q = sql();
  const rows = await q`
    SELECT * FROM candidates WHERE owner_email = ${owner}
    ORDER BY (status = 'afgewezen'), score DESC, created_at DESC
    LIMIT 500
  `;
  const today = await q`
    SELECT count(*)::int AS n FROM candidates
    WHERE owner_email = ${owner} AND contacted_at >= date_trunc('day', now() AT TIME ZONE 'Europe/Amsterdam') AT TIME ZONE 'Europe/Amsterdam'
  `;
  return {
    candidates: rows.map(toCandidate),
    contactedToday: Number(today[0]?.n || 0),
    dailyLimit: DAILY_CONTACT_LIMIT,
  };
}

async function upsertCandidate(owner: string, sourceKey: string, source: CandidateSource, profile: Profile, criteria: SearchCriteria) {
  if (await isOptedOut(optoutKeys({ sourceKey, linkedinUrl: profile.linkedinUrl }))) return { skipped: "afgemeld" as const };
  const { score, factors } = scoreCandidate(profile, criteria);
  const message = draftMessage(profile, criteria, source);
  const id = crypto.randomUUID();
  const rows = await sql()`
    INSERT INTO candidates (
      id, owner_email, batch, source, source_key, full_name, title, company, city, linkedin_url,
      previous_companies, skills, years_in_role, years_total, freelance, score, factors, criteria, message
    ) VALUES (
      ${id}, ${owner}, ${criteria.label}, ${source}, ${sourceKey}, ${profile.fullName}, ${profile.title}, ${profile.company},
      ${profile.city}, ${profile.linkedinUrl}, ${JSON.stringify(profile.previousCompanies)}::jsonb,
      ${JSON.stringify(profile.skills)}::jsonb, ${profile.yearsInRole}, ${profile.yearsTotal}, ${profile.freelance},
      ${score}, ${JSON.stringify(factors)}::jsonb, ${JSON.stringify(criteria)}::jsonb, ${message}
    )
    ON CONFLICT (owner_email, source_key) DO NOTHING
    RETURNING id
  `;
  return rows.length ? { added: id } : { skipped: "al-in-lijst" as const };
}

export async function setStatus(owner: string, ids: string[], status: CandidateStatus) {
  await ensureTables();
  if (!ids.length) return { updated: 0 };
  const q = sql();
  if (status === "benaderd") {
    const { contactedToday } = await listCandidates(owner);
    const room = Math.max(0, DAILY_CONTACT_LIMIT - contactedToday);
    if (room < ids.length) {
      throw new Error(
        `Daglimiet: nog ${room} van ${DAILY_CONTACT_LIMIT} benaderingen over vandaag. Selecteer er minder of ga morgen verder.`
      );
    }
    const rows = await q`
      UPDATE candidates SET status = 'benaderd', contacted_at = now(), updated_at = now()
      WHERE owner_email = ${owner} AND id = ANY(${ids}) AND status <> 'benaderd'
      RETURNING id
    `;
    return { updated: rows.length };
  }
  const rows = await q`
    UPDATE candidates SET status = ${status}, updated_at = now()
    WHERE owner_email = ${owner} AND id = ANY(${ids})
    RETURNING id
  `;
  return { updated: rows.length };
}

export async function updateMessage(owner: string, id: string, message: string) {
  await ensureTables();
  await sql()`UPDATE candidates SET message = ${message.slice(0, 4000)}, updated_at = now() WHERE owner_email = ${owner} AND id = ${id}`;
}

/** Kandidaat wil niet meer benaderd worden: op de opt-out-lijst en alle gegevens weg. */
export async function optOut(owner: string, id: string) {
  await ensureTables();
  const q = sql();
  const rows = await q`SELECT source_key, linkedin_url, email FROM candidates WHERE owner_email = ${owner} AND id = ${id}`;
  const r = rows[0];
  if (!r) return { ok: false };
  for (const key of optoutKeys({
    sourceKey: r.source_key as string,
    linkedinUrl: r.linkedin_url as string | null,
    email: r.email as string | null,
  })) {
    await q`INSERT INTO candidate_optouts (key) VALUES (${key}) ON CONFLICT DO NOTHING`;
  }
  await q`DELETE FROM candidates WHERE id = ${id}`;
  return { ok: true };
}

export async function removeCandidate(owner: string, id: string) {
  await ensureTables();
  await sql()`DELETE FROM candidates WHERE owner_email = ${owner} AND id = ${id}`;
}

/* ------------------------------------------------------------------ */
/* Score                                                                */
/* ------------------------------------------------------------------ */

const NL_CITIES: Record<string, [number, number]> = {
  amsterdam: [52.37, 4.9],
  rotterdam: [51.92, 4.48],
  "den haag": [52.08, 4.3],
  "'s-gravenhage": [52.08, 4.3],
  "the hague": [52.08, 4.3],
  utrecht: [52.09, 5.12],
  eindhoven: [51.44, 5.48],
  groningen: [53.22, 6.57],
  tilburg: [51.56, 5.09],
  almere: [52.35, 5.26],
  breda: [51.59, 4.78],
  nijmegen: [51.84, 5.86],
  arnhem: [51.98, 5.91],
  haarlem: [52.38, 4.64],
  enschede: [52.22, 6.89],
  amersfoort: [52.16, 5.39],
  apeldoorn: [52.21, 5.97],
  "'s-hertogenbosch": [51.69, 5.3],
  "den bosch": [51.69, 5.3],
  zwolle: [52.52, 6.08],
  leiden: [52.16, 4.49],
  zoetermeer: [52.06, 4.49],
  maastricht: [50.85, 5.69],
  dordrecht: [51.81, 4.67],
  delft: [52.01, 4.36],
  hilversum: [52.22, 5.18],
  amstelveen: [52.3, 4.86],
  hoofddorp: [52.3, 4.69],
  schiphol: [52.31, 4.76],
  diemen: [52.34, 4.96],
  zaandam: [52.44, 4.83],
  leeuwarden: [53.2, 5.8],
  deventer: [52.25, 6.16],
  ede: [52.04, 5.66],
  zeist: [52.09, 5.23],
  nieuwegein: [52.03, 5.08],
  houten: [52.03, 5.17],
  maarssen: [52.14, 5.04],
  veenendaal: [52.03, 5.56],
  helmond: [51.48, 5.66],
  venlo: [51.37, 6.17],
  "alphen aan den rijn": [52.13, 4.66],
  gouda: [52.01, 4.71],
  schiedam: [51.92, 4.4],
  rijswijk: [52.04, 4.32],
  capelle: [51.93, 4.58],
  "capelle aan den ijssel": [51.93, 4.58],
};

function coords(city: string) {
  return NL_CITIES[city.trim().toLowerCase()] || null;
}

function km(a: [number, number], b: [number, number]) {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b[0] - a[0]);
  const dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

const norm = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9+#. ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

const STOP = new Set(["de", "het", "en", "of", "van", "a", "an", "the", "and", "or", "of", "senior", "medior", "junior", "sr", "jr"]);

const FREELANCE_RE = /\b(zzp|zzp'er|freelance|freelancer|zelfstandig|interim|eigenaar|owner|independent|contractor)\b/i;

export function looksFreelance(...parts: string[]) {
  return FREELANCE_RE.test(parts.join(" "));
}

function companyHit(name: string, wanted: string[]) {
  const n = norm(name);
  if (!n) return null;
  return wanted.find((w) => {
    const x = norm(w);
    return x && (n === x || n.includes(x) || x.includes(n));
  });
}

export function scoreCandidate(p: Profile, c: SearchCriteria): { score: number; factors: ScoreFactor[] } {
  const factors: ScoreFactor[] = [];

  // Functie (zwaarst)
  if (c.titles.length) {
    const t = norm(p.title);
    let best = 0;
    let note = "functie wijkt af";
    for (const want of c.titles) {
      const w = norm(want);
      if (!w) continue;
      if (t.includes(w)) {
        best = 40;
        note = `"${want}" in functietitel`;
        break;
      }
      const words = w.split(" ").filter((x) => !STOP.has(x));
      const hits = words.filter((x) => t.split(" ").includes(x)).length;
      if (words.length && hits) {
        const pts = Math.round((hits / words.length) * 30);
        if (pts > best) {
          best = pts;
          note = `${hits} van ${words.length} woorden uit "${want}"`;
        }
      }
    }
    factors.push({ label: "Functie", points: best, max: 40, note });
  }

  // Ervaring
  if (c.minYears != null && c.minYears > 0) {
    const yrs = p.yearsInRole ?? p.yearsTotal;
    if (yrs == null) {
      factors.push({ label: "Ervaring", points: 8, max: 20, note: "onbekend (bron geeft geen jaren)" });
    } else if (yrs >= c.minYears) {
      factors.push({ label: "Ervaring", points: 20, max: 20, note: `${Math.floor(yrs)} jaar (min. ${c.minYears})` });
    } else if (yrs >= c.minYears - 1) {
      factors.push({ label: "Ervaring", points: 10, max: 20, note: `${Math.floor(yrs)} jaar, net onder ${c.minYears}` });
    } else {
      factors.push({ label: "Ervaring", points: 0, max: 20, note: `${Math.floor(yrs)} jaar (min. ${c.minYears})` });
    }
  }

  // Locatie
  if (c.city.trim()) {
    const want = coords(c.city);
    const have = coords(p.city);
    if (norm(p.city) && norm(p.city) === norm(c.city)) {
      factors.push({ label: "Locatie", points: 15, max: 15, note: `woont/werkt in ${p.city}` });
    } else if (want && have) {
      const d = Math.round(km(want, have));
      const pts = d <= 25 ? 12 : d <= 50 ? 8 : d <= 90 ? 4 : 0;
      factors.push({ label: "Locatie", points: pts, max: 15, note: `${p.city}, ca. ${d} km van ${c.city}` });
    } else if (p.city) {
      factors.push({ label: "Locatie", points: 3, max: 15, note: `${p.city} (afstand onbekend)` });
    } else {
      factors.push({ label: "Locatie", points: 5, max: 15, note: "plaats onbekend" });
    }
  }

  // Werkgevers
  if (c.companies.length) {
    const now = companyHit(p.company, c.companies);
    const before = p.previousCompanies.map((x) => companyHit(x, c.companies)).find(Boolean);
    if (before) factors.push({ label: "Werkgevers", points: 15, max: 15, note: `werkte bij ${before}` });
    else if (now) factors.push({ label: "Werkgevers", points: 12, max: 15, note: `werkt nu bij ${now}` });
    else if (c.onlyFormerAtCompanies)
      factors.push({ label: "Werkgevers", points: 10, max: 15, note: "via filter oud-werkgever (Lusha)" });
    else factors.push({ label: "Werkgevers", points: 0, max: 15, note: "geen van de gekozen bedrijven" });
  }

  // Skills
  if (c.skills.length) {
    if (!p.skills.length) {
      factors.push({ label: "Skills", points: 4, max: 10, note: "skills onbekend" });
    } else {
      const have = p.skills.map(norm);
      const hits = c.skills.filter((s) => have.some((h) => h.includes(norm(s)) || norm(s).includes(h)));
      factors.push({
        label: "Skills",
        points: Math.round((hits.length / c.skills.length) * 10),
        max: 10,
        note: hits.length ? hits.join(", ") : "geen gevraagde skills",
      });
    }
  }

  // Freelance
  if (c.freelanceOnly) {
    factors.push(
      p.freelance
        ? { label: "Freelance", points: 10, max: 10, note: "zzp/freelance/interim in profiel" }
        : { label: "Freelance", points: 0, max: 10, note: "geen freelance-signaal" }
    );
  }

  const max = factors.reduce((s, f) => s + f.max, 0);
  const got = factors.reduce((s, f) => s + f.points, 0);
  return { score: max ? Math.round((got / max) * 100) : 0, factors };
}

/* ------------------------------------------------------------------ */
/* Bericht                                                              */
/* ------------------------------------------------------------------ */

function firstName(full: string) {
  return full.trim().split(/\s+/)[0] || "";
}

export function draftMessage(p: Profile, c: SearchCriteria, source: CandidateSource) {
  const ownCompany = /eigen bedrijf|zelfstandig|freelance|zzp|self.?employed/i.test(p.company);
  const role = p.title ? `als ${p.title}${p.company && !ownCompany ? ` bij ${p.company}` : ""}` : "";
  const assignment = c.assignment.trim() || `${c.titles[0] || "freelance"}-opdracht`;
  const where = c.city.trim() ? ` in de regio ${c.city.trim()}` : "";
  const prev = c.companies.length
    ? p.previousCompanies.map((x) => companyHit(x, c.companies)).find(Boolean) || companyHit(p.company, c.companies)
    : null;
  const why = prev ? ` Je ervaring bij ${prev} sluit daar goed op aan.` : "";
  const bron =
    source === "lusha"
      ? "Je gegevens hebben we via Lusha (zakelijke contactdatabase) gevonden."
      : "Je profiel kwam ik tegen op LinkedIn.";
  return [
    `Hoi ${firstName(p.fullName)},`,
    "",
    `Ik zag je profiel${role ? ` ${role}` : ""}. Voor een ${assignment}${where} zoek ik iemand met jouw achtergrond.${why}`,
    "",
    "Sta je open voor een korte kennismaking? Of ken je iemand voor wie dit interessant is?",
    "",
    c.signature.trim() || "Groet,",
    "",
    `${bron} Liever niet meer benaderd worden? Laat het weten, dan verwijderen we je gegevens.`,
  ].join("\n");
}

/* ------------------------------------------------------------------ */
/* Bron 1: Lusha Prospecting                                            */
/* ------------------------------------------------------------------ */

function lushaKey() {
  return process.env.LUSHA_API_KEY?.trim() || "";
}

export function hasLusha() {
  return Boolean(lushaKey());
}

async function lushaFetch(path: string, body: unknown) {
  const res = await fetch(`https://api.lusha.com${path}`, {
    method: "POST",
    headers: { api_key: lushaKey(), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 401) throw new Error("Lusha-sleutel ongeldig.");
  if (res.status === 402) throw new Error("Lusha-credits op.");
  if (res.status === 403) throw new Error("Lusha-account heeft geen toegang tot Prospecting (V3). Check je abonnement.");
  if (res.status === 429) throw new Error("Lusha: te veel verzoeken, probeer het over een minuut opnieuw.");
  return { ok: res.ok, status: res.status, json };
}

type LushaPreview = {
  id?: string;
  firstName?: string;
  lastName?: string;
  jobTitle?: { title?: string };
  company?: { name?: string };
  location?: { city?: string; country?: string };
  socialLinks?: { linkedin?: string };
};

export async function searchLusha(owner: string, c: SearchCriteria, size = 25) {
  if (!hasLusha()) throw new Error("LUSHA_API_KEY ontbreekt in de omgeving.");
  await ensureTables();

  const contacts: Record<string, unknown> = { jobTitles: c.titles };
  if (c.skills.length) contacts.skills = c.skills;
  const companies: Record<string, unknown> = {};
  if (c.onlyFormerAtCompanies && c.companies.length) companies.previousCompanyNames = c.companies;

  const filters = (withCity: boolean) => ({
    contacts: {
      include: {
        ...contacts,
        locations: withCity && c.city.trim() ? [{ city: c.city.trim(), country: "Netherlands" }] : [{ country: "Netherlands" }],
      },
    },
    ...(Object.keys(companies).length ? { companies: { include: companies } } : {}),
  });

  const body = (withCity: boolean) => ({
    pagination: { page: 0, size: Math.min(100, Math.max(10, size)) },
    filters: filters(withCity),
    options: { excludeDnc: true },
  });

  let note = "";
  let r = await lushaFetch("/v3/contacts/prospecting", body(true));
  if (!r.ok && r.status === 400 && c.city.trim()) {
    // Plaatsnaam niet in Lusha's vorm: zoek landelijk en laat de score de afstand wegen.
    r = await lushaFetch("/v3/contacts/prospecting", body(false));
    note = `Lusha kende "${c.city}" niet als plaats; landelijk gezocht, afstand telt in de score.`;
  }
  if (!r.ok) throw new Error(String((r.json as { message?: string }).message || `Lusha ${r.status}`).slice(0, 200));

  const results = ((r.json as { results?: LushaPreview[] }).results || []).filter((x) => x.id);
  const credits = Number((r.json as { billing?: { creditsCharged?: number } }).billing?.creditsCharged || 0);
  const total = Number((r.json as { pagination?: { total?: number } }).pagination?.total || results.length);

  let added = 0;
  let skipped = 0;
  for (const x of results) {
    const fullName = [x.firstName, x.lastName].filter(Boolean).join(" ").trim();
    if (!fullName) continue;
    const title = x.jobTitle?.title || "";
    const profile: Profile = {
      fullName,
      title,
      company: x.company?.name || "",
      city: x.location?.city || "",
      linkedinUrl: normalizeLinkedinProfile(x.socialLinks?.linkedin),
      previousCompanies: [],
      skills: [],
      yearsInRole: null,
      yearsTotal: null,
      freelance: looksFreelance(title, x.company?.name || ""),
    };
    const res = await upsertCandidate(owner, `lusha:${x.id}`, "lusha", profile, c);
    if ("added" in res) added++;
    else skipped++;
  }
  return { found: results.length, total, added, skipped, credits, note };
}

type LushaEnriched = {
  id?: string;
  emails?: { email?: string; type?: string }[];
  phones?: { number?: string; type?: string; doNotCall?: boolean }[];
  jobTitle?: { title?: string; startDate?: string };
  company?: { name?: string };
  location?: { city?: string };
  socialLinks?: { linkedin?: string };
  previousEmployment?: { company?: { name?: string } }[];
  profile?: { skills?: string[] };
};

/** Contactgegevens + werkhistorie ophalen. Kost Lusha-credits per gevonden mail/telefoon. */
export async function enrichLusha(owner: string, ids: string[]) {
  if (!hasLusha()) throw new Error("LUSHA_API_KEY ontbreekt in de omgeving.");
  await ensureTables();
  const q = sql();
  const rows = await q`
    SELECT * FROM candidates WHERE owner_email = ${owner} AND id = ANY(${ids}) AND source = 'lusha' AND enriched = false
  `;
  if (!rows.length) return { enriched: 0, credits: 0 };
  const byLusha = new Map(rows.map((r) => [String(r.source_key).replace(/^lusha:/, ""), r]));
  const r = await lushaFetch("/v3/contacts/enrich", { ids: [...byLusha.keys()].slice(0, 100) });
  if (!r.ok) throw new Error(String((r.json as { message?: string }).message || `Lusha ${r.status}`).slice(0, 200));
  const results = (r.json as { results?: LushaEnriched[] }).results || [];
  const credits = Number((r.json as { billing?: { creditsCharged?: number } }).billing?.creditsCharged || 0);

  let n = 0;
  for (const x of results) {
    const row = x.id ? byLusha.get(x.id) : null;
    if (!row) continue;
    const cand = toCandidate(row);
    const email =
      x.emails?.find((e) => e.type === "work" && e.email)?.email ||
      x.emails?.find((e) => e.type !== "private" && e.email)?.email ||
      null;
    const phone = x.phones?.find((p) => p.number && !p.doNotCall)?.number || null;
    const start = x.jobTitle?.startDate ? new Date(x.jobTitle.startDate) : null;
    const yearsInRole =
      start && !Number.isNaN(start.getTime()) ? Math.max(0, (Date.now() - start.getTime()) / (365.25 * 864e5)) : null;
    const profile: Profile = {
      fullName: cand.fullName,
      title: x.jobTitle?.title || cand.title,
      company: x.company?.name || cand.company,
      city: x.location?.city || cand.city,
      linkedinUrl: normalizeLinkedinProfile(x.socialLinks?.linkedin) || cand.linkedinUrl,
      previousCompanies: (x.previousEmployment || []).map((e) => e.company?.name || "").filter(Boolean),
      skills: x.profile?.skills || [],
      yearsInRole,
      yearsTotal: null,
      freelance: cand.freelance || looksFreelance(x.jobTitle?.title || ""),
    };
    if (await isOptedOut(optoutKeys({ linkedinUrl: profile.linkedinUrl, email }))) {
      await q`DELETE FROM candidates WHERE id = ${cand.id}`;
      continue;
    }
    const { score, factors } = scoreCandidate(profile, cand.criteria);
    await q`
      UPDATE candidates SET
        title = ${profile.title}, company = ${profile.company}, city = ${profile.city}, linkedin_url = ${profile.linkedinUrl},
        previous_companies = ${JSON.stringify(profile.previousCompanies)}::jsonb, skills = ${JSON.stringify(profile.skills)}::jsonb,
        years_in_role = ${profile.yearsInRole}, freelance = ${profile.freelance}, score = ${score},
        factors = ${JSON.stringify(factors)}::jsonb, email = ${email}, phone = ${phone}, enriched = true, updated_at = now()
      WHERE id = ${cand.id}
    `;
    n++;
  }
  return { enriched: n, credits };
}

/* ------------------------------------------------------------------ */
/* Bron 2: profiel geplakt uit LinkedIn (Recruiter)                     */
/* ------------------------------------------------------------------ */

export async function addPastedProfile(owner: string, c: SearchCriteria, text: string, url: string | null) {
  await ensureTables();
  const clean = text.replace(/\s+\n/g, "\n").trim().slice(0, 12000);
  if (clean.length < 40) throw new Error("Plak de tekst van het hele profiel (minimaal een paar regels).");

  const out = await aiJsonCompletion({
    system:
      "Je leest een LinkedIn-profiel dat een recruiter heeft gekopieerd en haalt er feiten uit. Verzin niets: onbekend = null of lege lijst. Reken jaren uit vanaf de datums in het profiel tot vandaag.",
    user: `Vandaag: ${new Date().toISOString().slice(0, 10)}

Geef JSON:
{
  "fullName": string,
  "title": string (huidige functie),
  "company": string (huidige werkgever of eigen bedrijf),
  "city": string (woon- of werkplaats, alleen de plaatsnaam),
  "previousCompanies": string[] (eerdere werkgevers en opdrachtgevers),
  "skills": string[] (max 15),
  "yearsInRole": number | null (jaren in huidige soort functie, ook als dat over meerdere werkgevers loopt),
  "yearsTotal": number | null (totale werkervaring),
  "freelance": boolean (zzp, freelance, interim of eigen bedrijf)
}

Profiel:
"""
${clean}
"""`,
    maxTokens: 900,
  });
  const j = out.json as Partial<Profile> | null;
  if (!j || !j.fullName) throw new Error(`Profiel niet te lezen: ${out.detail}`);

  const linkedinUrl = normalizeLinkedinProfile(url);
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(60, v)) : null);
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 30) : []);
  const profile: Profile = {
    fullName: String(j.fullName).slice(0, 120),
    title: String(j.title || "").slice(0, 160),
    company: String(j.company || "").slice(0, 120),
    city: String(j.city || "").slice(0, 80),
    linkedinUrl,
    previousCompanies: list(j.previousCompanies),
    skills: list(j.skills),
    yearsInRole: num(j.yearsInRole),
    yearsTotal: num(j.yearsTotal),
    freelance: Boolean(j.freelance) || looksFreelance(String(j.title || "")),
  };
  const key = linkedinUrl
    ? `li:${linkedinUrl.toLowerCase()}`
    : `name:${norm(profile.fullName)}|${norm(profile.company)}`;
  const res = await upsertCandidate(owner, key, "profiel", profile, c);
  return { ...res, name: profile.fullName };
}

/* ------------------------------------------------------------------ */
/* Invoer schoonmaken                                                   */
/* ------------------------------------------------------------------ */

export function parseCriteria(raw: unknown): SearchCriteria {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const list = (v: unknown) =>
    (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,\n]/) : [])
      .map((x) => String(x).trim())
      .filter(Boolean)
      .slice(0, 12);
  const titles = list(o.titles);
  if (!titles.length) throw new Error("Vul minstens één functietitel in.");
  const minYears = Number(o.minYears);
  return {
    label: String(o.label || "").trim().slice(0, 80) || `${titles[0]}${o.city ? ` · ${String(o.city).trim()}` : ""}`,
    titles,
    city: String(o.city || "").trim().slice(0, 60),
    minYears: Number.isFinite(minYears) && minYears > 0 ? Math.min(40, minYears) : null,
    companies: list(o.companies),
    onlyFormerAtCompanies: Boolean(o.onlyFormerAtCompanies),
    skills: list(o.skills),
    freelanceOnly: Boolean(o.freelanceOnly),
    assignment: String(o.assignment || "").trim().slice(0, 160),
    signature: String(o.signature || "").trim().slice(0, 300),
  };
}
