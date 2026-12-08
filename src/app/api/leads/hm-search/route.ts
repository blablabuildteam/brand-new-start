import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { logFromSession } from "@/lib/activity-log";
import { hasApifyToken } from "@/lib/apify";
import { searchHiringManagers } from "@/lib/ingest/people-search";
import { listAgencyLeads } from "@/lib/opportunity";
import { listCrmOpportunities } from "@/lib/crm";
import { loadDeskMeta, pushAlert, saveDeskMeta, withPreservedContacts } from "@/lib/desk-meta";
import { listSignals, patchSignalRaw } from "@/lib/store";
import { companyLinkedinFromSignals } from "@/lib/approach";
import { sameEmployer } from "@/lib/hm-hunt";
import { recordSync } from "@/lib/sync-log";
import { kansenHref } from "@/lib/desk-links";
import { loadHuntSettings } from "@/lib/hunt";
import { namedManagerFromVacancy } from "@/lib/org-context";
import { isDemoUser } from "@/lib/demo-mode";
import { demoHmSearch, demoScopeOf, hydrateDemo, persistDemo } from "@/lib/demo-workspace";

export const maxDuration = 120;
export const runtime = "nodejs";

/**
 * Bureau-lane HM hunt — does not require a Radar opening.
 * Uses the confirmed eindklant + vacancy role from the lead/CRM row.
 */
const Body = z.object({
  /** CRM id: crm_bureau_<leadId> or crm_direct_<openingId> */
  crmId: z.string().min(1).optional(),
  /** Agency lead id (when calling from Bureaus before CRM open) */
  leadId: z.string().min(1).optional(),
  force: z.boolean().optional(),
});

export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  if (isDemoUser(session)) {
    const parsedDemo = Body.safeParse(await req.json().catch(() => ({})));
    const id = parsedDemo.success ? parsedDemo.data.crmId : undefined;
    if (!id) return NextResponse.json({ error: "Open een kans om de manager te zoeken." }, { status: 400 });
    await new Promise((r) => setTimeout(r, 1200));
    const scope = demoScopeOf(session);
    await hydrateDemo(scope);
    const item = demoHmSearch(id, scope);
    if (item) await persistDemo(scope);
    if (!item) return NextResponse.json({ error: "kans niet gevonden" }, { status: 404 });
    return NextResponse.json({
      ok: true,
      demoMode: true,
      hiringManager: item.hiringManager,
      hiringManagerTitle: item.hiringManagerTitle,
      hiringManagerUrl: item.hiringManagerUrl,
      hits: item.hmHits,
    });
  }

  // A cold instance would otherwise gate roles/agencies on DEFAULT_HUNT.
  await loadHuntSettings();

  if (!hasApifyToken()) {
    logFromSession(session, {
      level: "error",
      kind: "api.error",
      summary: "HM-zoek · APIFY_TOKEN ontbreekt",
      path: "/api/leads/hm-search",
      status: 503,
      detail: { detail: "no-apify-token" },
    });
    return NextResponse.json(
      { error: "APIFY_TOKEN ontbreekt — LinkedIn people-search niet beschikbaar", detail: "no-apify-token" },
      { status: 503 }
    );
  }

  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "ongeldig" }, { status: 400 });

  const force = Boolean(parsed.data.force);
  let crmId = parsed.data.crmId || "";
  let company = "";
  let roleLabel = "";
  let openingTitle = "";
  let signalId: string | null = null;
  let sector: string | null = null;
  let vacancyText = "";

  if (parsed.data.leadId) {
    const leads = await listAgencyLeads();
    const lead = [...leads.live, ...leads.demo].find((l) => l.id === parsed.data.leadId);
    if (!lead) return NextResponse.json({ error: "lead niet gevonden" }, { status: 404 });
    if (lead.status !== "confirmed") {
      return NextResponse.json({ error: "eerst eindklant bevestigen" }, { status: 400 });
    }
    if (lead.demo) {
      return NextResponse.json(
        { error: "Dit is een voorbeeld-lead — sync eerst echte bureaus.", detail: "demo" },
        { status: 400 }
      );
    }
    company = lead.confirmedClient || lead.guess?.name || "";
    if (!company) return NextResponse.json({ error: "geen eindklant" }, { status: 400 });
    roleLabel = lead.roleLabel;
    openingTitle = lead.title;
    vacancyText = lead.summary || lead.title;
    signalId = lead.signalId || null;
    crmId = `crm_bureau_${lead.id}`;
  } else if (crmId) {
    const items = await listCrmOpportunities();
    const item = items.find((i) => i.id === crmId);
    if (!item) return NextResponse.json({ error: "kans niet gevonden" }, { status: 404 });
    if (item.demo) {
      return NextResponse.json(
        { error: "Dit is een voorbeeld-kans — sync eerst echte bureaus.", detail: "demo" },
        { status: 400 }
      );
    }
    company = item.endClient;
    roleLabel = item.roleLabel;
    openingTitle = item.title;
    vacancyText = item.extractSummary || item.title;
    sector = item.sector || null;
    if (item.lane === "bureau" && crmId.startsWith("crm_bureau_")) {
      const leadId = crmId.replace("crm_bureau_", "");
      const leads = await listAgencyLeads();
      const lead = [...leads.live, ...leads.demo].find((l) => l.id === leadId);
      signalId = lead?.signalId || null;
      if (lead?.summary) vacancyText = lead.summary;
    }
  } else {
    return NextResponse.json({ error: "crmId of leadId verplicht" }, { status: 400 });
  }

  const meta = await loadDeskMeta();
  const cached = meta.hmGuesses[crmId];
  if (!force && cached?.hits?.length) {
    logFromSession(session, {
      level: "info",
      kind: "hm.search",
      summary: `HM cache · ${company.slice(0, 60)}`,
      path: "/api/leads/hm-search",
      status: 200,
      detail: { crmId, company, cached: true, hits: cached.hits.length },
    });
    return NextResponse.json({
      ok: true,
      cached: true,
      crmId,
      company,
      hiringManager: cached.hiringManager,
      hiringManagerTitle: cached.hiringManagerTitle,
      hits: cached.hits,
      planKeywords: cached.planKeywords,
      detail: cached.detail,
    });
  }

  try {
    const namedPerson = namedManagerFromVacancy({ text: vacancyText });
    // LinkedIn-bedrijfspagina uit de vacature zelf (jobboards geven die mee); de gok op
    // naam ("linkedin.com/company/itho") vond bij Itho Daalderop niemand.
    const companyLinkedinUrl = await listSignals(2000)
      .then((rows) => companyLinkedinFromSignals(rows.filter((r) => sameEmployer(r.company?.name, company))))
      .catch(() => null);
    const result = await searchHiringManagers({
      company,
      roleLabel,
      openingTitle,
      sector,
      namedPerson,
      vacancyText,
      companyLinkedinUrl,
    });

    await recordSync({
      channel: "hm-search",
      label: "Hiring manager (bureau)",
      mode: result.detail.startsWith("no-apify") ? "skipped" : "apify",
      detail: result.detail,
      fetched: result.fetched,
      kept: result.people.length,
      searched: [result.plan.keywords],
      hits: result.people.map((p) => ({
        company,
        title: `${p.name} · ${p.title || result.plan.hint}`,
        url: p.url || undefined,
        kept: true,
        isNew: true,
      })),
    });

    const top = result.namedMatch
      ? result.people.find(
          (p) =>
            namedPerson &&
            (p.name.toLowerCase() === namedPerson.toLowerCase() ||
              p.name.toLowerCase().startsWith(namedPerson.toLowerCase()))
        ) || result.people[0] || null
      : result.pick?.confident
        ? result.people.find((p) => p.name === result.pick!.name) || null
        : null;
    const row = withPreservedContacts(cached, {
      hiringManager: top?.name || null,
      hiringManagerTitle: top?.title || null,
      hiringManagerUrl: top?.url || null,
      hits: result.people.slice(0, 5).map((p) => ({
        name: p.name,
        title: p.title,
        url: p.url,
        score: p.score,
        why: p.why?.length ? p.why.join(" · ") : undefined,
      })),
      planKeywords: result.plan.keywords,
      detail: result.detail,
      at: new Date().toISOString(),
    });

    await saveDeskMeta({
      hmGuesses: { [crmId]: row },
      ...(top ? { crmStages: { [crmId]: "hm" as const } } : {}),
    });

    if (signalId) {
      await patchSignalRaw(signalId, {
        bureauHm: row,
        ...(top ? { crmStage: "hm" } : {}),
      });
    }

    if (top) {
      await pushAlert({
        id: `hm_${crmId}`,
        kind: "hm",
        title: `HM: ${top.name}`,
        body: `${top.title || "Hiring manager"} bij ${company} · ${roleLabel}`,
        href: kansenHref(crmId),
      });
    }

    logFromSession(session, {
      level: result.people.length ? "info" : "warn",
      kind: "hm.search",
      summary: top
        ? `HM gevonden · ${top.name} · ${company.slice(0, 40)}`
        : `HM zoek · ${result.people.length} hits · ${company.slice(0, 40)}`,
      path: "/api/leads/hm-search",
      status: 200,
      detail: {
        crmId,
        company,
        hits: result.people.length,
        namedMatch: result.namedMatch,
        detail: result.detail?.slice(0, 200),
      },
    });
    return NextResponse.json({
      ok: true,
      cached: false,
      crmId,
      company,
      empty: !result.people.length,
      namedMatch: result.namedMatch,
      needsPick: Boolean(result.people.length && !top),
      hiringManager: row.hiringManager,
      hiringManagerTitle: row.hiringManagerTitle,
      hits: row.hits,
      planKeywords: row.planKeywords,
      detail: row.detail || result.detail,
      planHint: result.plan.hint,
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message.slice(0, 220) : "HM-zoekfout";
    logFromSession(session, {
      level: "error",
      kind: "hm.search",
      summary: `HM zoek mislukt · ${msg.slice(0, 120)}`,
      path: "/api/leads/hm-search",
      status: 502,
      detail: { crmId, company, error: msg },
    });
    return NextResponse.json({ error: msg }, { status: 502 });
  }
}
