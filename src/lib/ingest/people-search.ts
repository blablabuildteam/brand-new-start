import { hasApifyToken, runApifyActor } from "@/lib/apify";
import { hmSearchPlan, rankHmCandidates, sameEmployer, type HmCandidate, type HmSearchPlan } from "@/lib/hm-hunt";
import { linkedinCompanySlug, linkedinCompanyUrls } from "@/lib/approach";
import { INGEST_POLICY } from "@/lib/costs";
import { hasAiKey, aiJsonCompletion } from "@/lib/ai-client";
import { deskNiche, hasCustomNiche } from "@/lib/desk-niche";
import { financeManagerTitles } from "@/lib/hm-hunt";

const PEOPLE_ACTOR =
  process.env.APIFY_PEOPLE_ACTOR || "harvestapi/linkedin-profile-search";

export type PeopleSearchInput = {
  company: string;
  roleLabel: string;
  openingTitle?: string;
  department?: string | null;
  sector?: string | null;
  companyLinkedinUrl?: string | null;
  namedPerson?: string | null;
  vacancyText?: string | null;
};

function str(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s.length >= 2 ? s : null;
}

function personName(item: Record<string, unknown>): string | null {
  const full = typeof item.fullName === "string" ? item.fullName : typeof item.name === "string" ? item.name : "";
  if (full.trim().includes(" ")) return full.replace(/,.*/, "").trim();
  const first = typeof item.firstName === "string" ? item.firstName.trim() : "";
  const last = typeof item.lastName === "string" ? String(item.lastName).replace(/,.*/, "").trim() : "";
  if (first && last) return `${first} ${last}`;
  return null;
}

function titleFromUnknown(v: unknown): string | null {
  if (typeof v === "string" && v.trim()) return v.trim().slice(0, 120);
  if (Array.isArray(v) && v[0]) return titleFromUnknown(v[0]);
  if (v && typeof v === "object") {
    const t = (v as { title?: unknown }).title;
    if (typeof t === "string" && t.trim()) return t.trim().slice(0, 120);
  }
  return null;
}

function personTitle(item: Record<string, unknown>): string | null {
  return (
    titleFromUnknown(item.currentPositions) ||
    titleFromUnknown(item.currentPosition) ||
    titleFromUnknown(item.jobTitle) ||
    titleFromUnknown(item.headline) ||
    titleFromUnknown(item.experience)
  );
}

function personUrl(item: Record<string, unknown>): string | null {
  if (typeof item.linkedinUrl === "string" && item.linkedinUrl.includes("linkedin.com/in/")) {
    return item.linkedinUrl.split("?")[0];
  }
  if (typeof item.url === "string" && item.url.includes("linkedin.com/in/")) {
    return item.url.split("?")[0];
  }
  const id = typeof item.publicIdentifier === "string" ? item.publicIdentifier.trim() : "";
  if (id) return `https://www.linkedin.com/in/${encodeURIComponent(id)}`;
  return null;
}

function companyFromObject(v: unknown): string | null {
  if (!v) return null;
  if (typeof v === "string") return str(v);
  if (Array.isArray(v)) return companyFromObject(v[0]);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return (
      str(o.companyName) ||
      str(o.company) ||
      (typeof o.company === "object" && o.company ? str((o.company as { name?: unknown }).name) : null)
    );
  }
  return null;
}

function personCurrentCompany(item: Record<string, unknown>, headline: string | null): string | null {
  const fromPos =
    companyFromObject(item.currentPositions) ||
    companyFromObject(item.currentPosition) ||
    companyFromObject(item.currentCompany);
  if (fromPos) return fromPos;
  const exp = item.experience;
  if (Array.isArray(exp)) {
    for (const row of exp) {
      if (!row || typeof row !== "object") continue;
      const o = row as Record<string, unknown>;
      const end = `${o.endDate || o.end || ""}`;
      if (/present|huidig|now|current/i.test(end) || !end) {
        const name = companyFromObject(o);
        if (name) return name;
      }
    }
  }
  if (headline) {
    const m = headline.match(/\s+(?:at|bij|@)\s+([^|•·\n]{2,80})$/i);
    if (m?.[1]) return m[1].trim();
  }
  return null;
}

async function suggestHmTitles(opts: {
  company: string;
  roleLabel: string;
  openingTitle?: string;
  vacancyText?: string | null;
  overheid?: boolean;
}): Promise<string[] | null> {
  if (!hasAiKey()) return null;
  const blob = `${opts.openingTitle || ""}\n${(opts.vacancyText || "").slice(0, 1200)}`.trim();
  if (blob.length < 12) return null;
  const finance = hasCustomNiche();
  const out = await aiJsonCompletion({
    system: finance
      ? `Je bepaalt bij wie een recruiter in ${deskNiche()} moet zijn voor deze vacature: de hiring manager is de leidinggevende aan wie de functie rapporteert. Geen collega met dezelfde functie, geen HR of recruitment.
Lees eerst de vacature: staat er "rapporteert aan", "je valt onder", "reports to", "rechterhand van"? Gebruik dat.
Anders de gewone finance-lijn:
- controller, FP&A, accounting, finance business partner, teamlead finance → Finance Director, Financieel Directeur, CFO, Head of Finance of Finance Manager
- plant controller → Finance Director, Finance Manager of Plant Manager
- finance manager, head of finance, hoofd financiën, manager finance & control → CFO, Financieel Directeur, Finance Director, Algemeen Directeur
- CFO, financieel directeur, finance director → CEO, Algemeen Directeur, Managing Director, Directeur-eigenaar
Bij een middelgroot of klein bedrijf zonder CFO is het vaak de Algemeen Directeur.
Geef 2 tot 4 LinkedIn-zoektitels (NL of EN, zoals dat bedrijf ze zou gebruiken). Nooit de functie van de vacature zelf.`
      : `Je kiest LinkedIn-zoektitels voor de hiring manager van een NL IT-contract/ZZP-opdracht.
Geen persoonsnamen. Alleen functietitels die bij de EINDklant inhuur tekenen.
Geen recruiter/TA. Geen kaal "manager" of kaal "lead".
2 tot 4 titels, NL of EN zoals in NL IT gebruikelijk.`,
    user: `Bedrijf: ${opts.company}
Rol: ${opts.roleLabel}
${opts.overheid ? "Context: overheid/publiek.\n" : ""}Vacature:
${blob}

JSON: {"reports_to":string|null,"titles":["..."]}`,
    temperature: 0,
    maxTokens: 300,
  });
  if (!out.json || typeof out.json !== "object") {
    return finance ? financeManagerTitles(`${opts.openingTitle || ""} ${opts.roleLabel}`) : null;
  }
  const titles = (out.json as { titles?: unknown }).titles;
  if (!Array.isArray(titles)) return null;
  const clean = titles
    .filter((t): t is string => typeof t === "string")
    .map((t) => t.replace(/^["']|["']$/g, "").trim())
    .filter((t) => t.length >= 4 && t.length <= 40)
    .filter((t) => !/^(manager|lead|head)$/i.test(t));
  return clean.length ? clean.slice(0, 4) : null;
}

/**
 * Claude kiest uit de gevonden mensen wie de vacature waarschijnlijk aanneemt. De regels
 * scoren op titelwoorden; Claude ziet dat een Commercial Director niet over een controller gaat.
 */
async function aiPickManager(opts: {
  company: string;
  roleLabel: string;
  vacancyText?: string | null;
  people: HmCandidate[];
}): Promise<{ name: string; why: string; confident: boolean } | null> {
  if (!hasAiKey() || !opts.people.length) return null;
  const list = opts.people.map((p, i) => `${i + 1}. ${p.name} — ${p.title || "titel onbekend"}`).join("\n");
  const out = await aiJsonCompletion({
    system: `Je bent recruiter in ${deskNiche()}. Kies uit de lijst de persoon die deze vacature waarschijnlijk aanneemt: de leidinggevende van de functie. Een collega met dezelfde functie, iemand uit een ander vakgebied (sales, kwaliteit, inkoop, IT) of HR is het niet.
Is niemand een logische leidinggevende, kies dan null. confident=true alleen als de titel duidelijk de leidinggevende is (bv. Finance Director voor een controller).
JSON: {"pick":number|null,"confident":boolean,"why":string}. why = één korte zin in het Nederlands.`,
    user: `Bedrijf: ${opts.company}
Vacature: ${opts.roleLabel}
${(opts.vacancyText || "").slice(0, 900)}

Gevonden bij ${opts.company}:
${list}`,
    temperature: 0,
    maxTokens: 200,
  });
  const j = out.json as { pick?: unknown; confident?: unknown; why?: unknown } | null;
  const n = typeof j?.pick === "number" ? j.pick : null;
  const p = n && n >= 1 ? opts.people[n - 1] : null;
  if (!p) return null;
  return {
    name: p.name,
    why: typeof j?.why === "string" ? j.why.slice(0, 160) : "Meest logische leidinggevende",
    confident: j?.confident === true,
  };
}

export async function searchHiringManagers(input: PeopleSearchInput): Promise<{
  people: HmCandidate[];
  plan: HmSearchPlan;
  fetched: number;
  detail: string;
  /** Alleen gezet als de vacature een naam noemde en die persoon bij het bedrijf staat. */
  namedMatch: boolean;
  /** Claude's keuze uit de gevonden mensen; confident = mag direct als hiring manager. */
  pick: { name: string; why: string; confident: boolean } | null;
}> {
  const named = (input.namedPerson || "").replace(/\s+/g, " ").trim() || null;
  const extraTitles = named
    ? null
    : await suggestHmTitles({
        company: input.company,
        roleLabel: input.roleLabel,
        openingTitle: input.openingTitle,
        vacancyText: input.vacancyText,
      });

  const primary = hmSearchPlan({
    ...input,
    namedPerson: named,
    extraTitles,
  });
  const titlesPlan = hmSearchPlan({
    ...input,
    namedPerson: null,
    extraTitles,
    department: named ? input.department : input.department,
    openingTitle: named ? undefined : input.openingTitle,
  });

  if (!hasApifyToken()) {
    return { people: [], plan: primary, fetched: 0, detail: "no-apify-token", namedMatch: false, pick: null };
  }

  let companyUrls = linkedinCompanyUrls(input.company, input.companyLinkedinUrl);
  if (!companyUrls.length) {
    return { people: [], plan: primary, fetched: 0, detail: "no-company-linkedin", namedMatch: false, pick: null };
  }

  async function runQuery(keywords: string, maxItems: number = INGEST_POLICY.hmSearchMax, urls: string[] = companyUrls) {
    const actorInput: Record<string, unknown> = {
      profileScraperMode: "Short",
      searchQuery: keywords,
      maxItems,
      takePages: 1,
      locations: ["Netherlands"],
      currentCompanies: urls,
    };
    return runApifyActor<Record<string, unknown>>(PEOPLE_ACTOR, actorInput, {
      waitSecs: 90,
    });
  }

  function parseItems(items: Record<string, unknown>[]) {
    return items
      .map((item) => {
        const headline =
          typeof item.headline === "string"
            ? item.headline
            : typeof item.summary === "string"
              ? item.summary.slice(0, 240)
              : null;
        const company = personCurrentCompany(item, headline);
        const alumni = Boolean(
          headline && /\b(ex-|former|voorheen|previously|alumni)\b/i.test(headline)
        );
        const atCompany = Boolean(company && sameEmployer(company, input.company) && !alumni);
        return {
          name: personName(item) || "",
          title: personTitle(item),
          url: personUrl(item),
          headline,
          company,
          atCompany,
        };
      })
      .filter((p) => p.name);
  }

  const queries: { plan: HmSearchPlan; keywords: string; broad?: boolean }[] = [
    { plan: primary, keywords: primary.keywords },
  ];
  if (primary.mode === "person") {
    queries.push({ plan: titlesPlan, keywords: titlesPlan.keywords });
  } else if (primary.mode === "department") {
    const fallback = hmSearchPlan({
      company: input.company,
      roleLabel: input.roleLabel,
      openingTitle: undefined,
      department: null,
      sector: input.sector,
      extraTitles,
    });
    if (fallback.keywords !== primary.keywords) {
      queries.push({ plan: fallback, keywords: fallback.keywords });
    }
  }

  // Finance: kleinere bedrijven hebben vaak niemand met precies "Finance Director";
  // dan vindt LinkedIn niets. Daarna breder: iedereen in finance, en de directie (MKB).
  if (hasCustomNiche() && primary.mode !== "person") {
    for (const keywords of ["finance OR financial OR financieel OR CFO", "directeur OR director OR CEO"]) {
      queries.push({ plan: { ...primary, keywords, mode: "titles" }, keywords, broad: true });
    }
  }

  const merged: ReturnType<typeof parseItems> = [];
  let fetched = 0;
  let usedPlan = primary;

  // Geen bekende bedrijfspagina: we gokken meerdere. Eén niet-bestaande pagina in de lijst
  // en LinkedIn geeft niemand terug (Itho Daalderop). Probeer ze dus los, specifiekste eerst,
  // en zoek verder op de eerste die mensen oplevert.
  if (hasCustomNiche() && primary.mode !== "person" && companyUrls.length > 1 && !linkedinCompanySlug(input.companyLinkedinUrl)) {
    const probe = queries.find((q) => q.broad);
    if (probe) {
      for (const url of [...companyUrls].sort((a, b) => b.length - a.length)) {
        const { items } = await runQuery(probe.keywords, 20, [url]);
        fetched += items.length;
        if (!items.length) continue;
        companyUrls = [url];
        merged.push(...parseItems(items));
        queries.splice(queries.indexOf(probe), 1);
        break;
      }
    }
  }

  for (const q of queries) {
    // Brede finance-zoek: meer mensen per pagina, anders valt de CFO buiten de eerste 8.
    const { items } = await runQuery(q.keywords, q.broad ? 20 : INGEST_POLICY.hmSearchMax);
    fetched += items.length;
    const parsed = parseItems(items);
    merged.push(...parsed);
    if (!merged.length) usedPlan = q.plan;
    const rankedSoFar = rankHmCandidates(merged, primary.mode === "person" ? primary : q.plan, input.company, {
      roleLabel: input.roleLabel,
    });
    // Finance: stoppen zodra er een echte leidinggevende tussen zit; anders bij 3 namen.
    const enough = hasCustomNiche()
      ? rankedSoFar.some((p) => p.score >= 25)
      : rankedSoFar.length >= 3;
    if (primary.mode !== "person" && enough) {
      usedPlan = q.plan;
      break;
    }
  }

  let people = rankHmCandidates(merged, primary, input.company, { roleLabel: input.roleLabel, limit: 8 });
  // Finance zonder genoemde naam: Claude kiest de leidinggevende uit de gevonden mensen.
  const pick =
    !named && hasCustomNiche() && people.length
      ? await aiPickManager({ company: input.company, roleLabel: input.roleLabel, vacancyText: input.vacancyText, people }).catch(
          () => null
        )
      : null;
  if (pick) {
    people = [
      ...people
        .filter((p) => p.name === pick.name)
        .map((p) => ({ ...p, score: Math.max(p.score, 60), why: [`Scout kiest: ${pick.why}`, ...p.why] })),
      ...people.filter((p) => p.name !== pick.name),
    ];
  }
  people = people.slice(0, 5);
  const matched =
    named &&
    people.find(
      (p) =>
        p.name.toLowerCase() === named.toLowerCase() ||
        p.name.toLowerCase().startsWith(`${named.toLowerCase()} `) ||
        named.toLowerCase().startsWith(p.name.toLowerCase())
    );
  const namedMatch = Boolean(matched);

  return {
    people,
    plan: usedPlan,
    fetched,
    detail: `actor=${PEOPLE_ACTOR} q=${queries.map((q) => q.keywords).join(" | ")} companies=${companyUrls.join(",")}${
      pick ? ` · keuze: ${pick.name}${pick.confident ? " (zeker)" : ""}` : ""
    }`,
    namedMatch,
    pick,
  };
}

const RECRUITER_QUERY =
  'recruiter OR "talent acquisition" OR "account manager" OR consultant OR intercedent OR "delivery manager"';

/** Zoek recruiters / consultants bij een bureau (Instellingen). */
export async function searchAgencyRecruiters(input: {
  company: string;
  companyLinkedinUrl?: string | null;
}): Promise<{
  people: { name: string; title: string | null; url: string | null }[];
  fetched: number;
  detail: string;
}> {
  if (!hasApifyToken()) {
    return { people: [], fetched: 0, detail: "no-apify-token" };
  }

  const companyUrls = linkedinCompanyUrls(input.company, input.companyLinkedinUrl);
  if (!companyUrls.length) {
    return { people: [], fetched: 0, detail: "no-company-linkedin" };
  }

  const actorInput: Record<string, unknown> = {
    profileScraperMode: "Short",
    searchQuery: RECRUITER_QUERY,
    maxItems: Math.min(12, INGEST_POLICY.hmSearchMax + 4),
    takePages: 1,
    locations: ["Netherlands"],
    currentCompanies: companyUrls,
  };

  const { items } = await runApifyActor<Record<string, unknown>>(PEOPLE_ACTOR, actorInput, {
    waitSecs: 90,
  });

  const people = items
    .map((item) => {
      const headline =
        typeof item.headline === "string"
          ? item.headline
          : typeof item.summary === "string"
            ? item.summary.slice(0, 240)
            : null;
      const company = personCurrentCompany(item, headline);
      const alumni = Boolean(
        headline && /\b(ex-|former|voorheen|previously|alumni)\b/i.test(headline)
      );
      const atCompany = Boolean(company && sameEmployer(company, input.company) && !alumni);
      return {
        name: personName(item) || "",
        title: personTitle(item) || headline,
        url: personUrl(item),
        atCompany,
      };
    })
    .filter((p) => p.name && p.atCompany)
    .slice(0, 12)
    .map(({ name, title, url }) => ({ name, title, url }));

  return {
    people,
    fetched: items.length,
    detail: `agency-recruiters actor=${PEOPLE_ACTOR} companies=${companyUrls.join(",")}`,
  };
}
