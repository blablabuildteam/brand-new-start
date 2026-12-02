import { neon } from "@neondatabase/serverless";
import { eq } from "drizzle-orm";
import { databaseUrl, getDb } from "@/lib/db/client";
import { demoAnalytics, type DemoAnalyticsRow } from "@/lib/db/schema";
import { getDemoProspect, listDemoProspects } from "@/lib/demo-prospects";
import { postAlertWebhook } from "@/lib/alert-webhook";

/** Alleen echte bezoeken op productie tellen — lokaal testen en previews niet. */
export function demoAnalyticsEnabled() {
  if (process.env.VERCEL_ENV) return process.env.VERCEL_ENV === "production";
  return process.env.NODE_ENV === "production";
}

async function ensureTable() {
  const url = databaseUrl();
  if (!url) throw new Error("DATABASE_URL ontbreekt");
  const sql = neon(url);
  await sql`
    CREATE TABLE IF NOT EXISTS demo_analytics (
      slug TEXT PRIMARY KEY,
      first_visit_at TIMESTAMPTZ,
      last_visit_at TIMESTAMPTZ,
      visit_count INTEGER NOT NULL DEFAULT 0,
      total_seconds INTEGER NOT NULL DEFAULT 0,
      clicked_ids JSONB NOT NULL DEFAULT '{}'::jsonb,
      notified_at TIMESTAMPTZ
    )
  `;
  await sql`ALTER TABLE demo_analytics ADD COLUMN IF NOT EXISTS human_at TIMESTAMPTZ`;
  await sql`CREATE INDEX IF NOT EXISTS demo_analytics_last_visit_idx ON demo_analytics (last_visit_at DESC)`;
}

function engagementScore(row: DemoAnalyticsRow | null | undefined) {
  if (!row || !row.visitCount || !row.humanAt) return 0;
  const clicks = Object.values(row.clickedIds || {}).reduce((s, n) => s + n, 0);
  const minutes = Math.floor((row.totalSeconds || 0) / 60);
  return row.visitCount * 2 + clicks * 5 + minutes;
}

export type DemoDashboardRow = {
  slug: string;
  agencyName: string;
  contactFirstName: string;
  niche: string;
  city: string;
  /** Door een mens geopend (interactie gezien). */
  opened: boolean;
  /** Link wel opgevraagd, maar nooit interactie: vrijwel zeker een mail-linkscanner. */
  scannerOnly: boolean;
  humanAt: string | null;
  firstVisitAt: string | null;
  lastVisitAt: string | null;
  visitCount: number;
  totalSeconds: number;
  clickCount: number;
  clickedIds: Record<string, number>;
  engagement: number;
  engagementLabel: "geen" | "scanner" | "kort" | "actief" | "diep";
};

function labelFor(score: number, opened: boolean, scannerOnly: boolean): DemoDashboardRow["engagementLabel"] {
  if (scannerOnly) return "scanner";
  if (!opened) return "geen";
  if (score >= 20) return "diep";
  if (score >= 8) return "actief";
  return "kort";
}

export async function recordDemoVisit(slug: string): Promise<{ first: boolean }> {
  await ensureTable();
  const db = getDb();
  const now = new Date();
  const existing = await db.select().from(demoAnalytics).where(eq(demoAnalytics.slug, slug)).limit(1);
  const row = existing[0];

  if (!row) {
    await db.insert(demoAnalytics).values({
      slug,
      firstVisitAt: now,
      lastVisitAt: now,
      visitCount: 1,
      totalSeconds: 0,
      clickedIds: {},
      notifiedAt: null,
    });
    return { first: true };
  }

  await db
    .update(demoAnalytics)
    .set({
      lastVisitAt: now,
      visitCount: (row.visitCount || 0) + 1,
    })
    .where(eq(demoAnalytics.slug, slug));
  return { first: false };
}

export async function notifyFirstDemoVisit(slug: string) {
  const prospect = getDemoProspect(slug);
  if (!prospect) return;

  await ensureTable();
  const db = getDb();
  const existing = await db.select().from(demoAnalytics).where(eq(demoAnalytics.slug, slug)).limit(1);
  const row = existing[0];
  if (row?.notifiedAt) return;

  await postAlertWebhook({
    title: "Demo geopend",
    body: `${[prospect.contactFirstName.trim(), prospect.agencyName].filter(Boolean).join(" · ")} (${slug})\n${[prospect.niche.trim(), prospect.city.trim()].filter(Boolean).join(" · ")}`,
    href: `/admin/demos`,
  });

  await db
    .update(demoAnalytics)
    .set({ notifiedAt: new Date() })
    .where(eq(demoAnalytics.slug, slug));
}

/**
 * Eerste interactie in de browser (muis, scroll, toets, tik). Pas dan tellen we
 * de demo als echt geopend; geeft true terug bij de allereerste keer.
 */
export async function markDemoHuman(slug: string): Promise<{ first: boolean }> {
  if (!slug) return { first: false };
  await ensureTable();
  const db = getDb();
  const existing = await db.select().from(demoAnalytics).where(eq(demoAnalytics.slug, slug)).limit(1);
  const row = existing[0];
  const now = new Date();
  if (!row) {
    await db.insert(demoAnalytics).values({
      slug,
      firstVisitAt: now,
      lastVisitAt: now,
      visitCount: 1,
      totalSeconds: 0,
      clickedIds: {},
      notifiedAt: null,
      humanAt: now,
    });
    return { first: true };
  }
  if (row.humanAt) return { first: false };
  await db.update(demoAnalytics).set({ humanAt: now, lastVisitAt: now }).where(eq(demoAnalytics.slug, slug));
  return { first: true };
}

export async function addDemoSeconds(slug: string, seconds: number) {
  if (!slug || seconds <= 0 || seconds > 120) return;
  await ensureTable();
  const db = getDb();
  const existing = await db.select().from(demoAnalytics).where(eq(demoAnalytics.slug, slug)).limit(1);
  const row = existing[0];
  if (!row) return;
  await db
    .update(demoAnalytics)
    .set({
      totalSeconds: (row.totalSeconds || 0) + seconds,
      lastVisitAt: new Date(),
    })
    .where(eq(demoAnalytics.slug, slug));
}

export async function trackDemoClick(slug: string, kansId: string) {
  if (!slug || !kansId) return;
  await ensureTable();
  const db = getDb();
  const existing = await db.select().from(demoAnalytics).where(eq(demoAnalytics.slug, slug)).limit(1);
  const row = existing[0];
  const clicks = { ...(row?.clickedIds || {}) };
  clicks[kansId] = (clicks[kansId] || 0) + 1;

  if (!row) {
    await db.insert(demoAnalytics).values({
      slug,
      firstVisitAt: new Date(),
      lastVisitAt: new Date(),
      visitCount: 1,
      totalSeconds: 0,
      clickedIds: clicks,
      notifiedAt: null,
      humanAt: new Date(),
    });
    return;
  }

  await db
    .update(demoAnalytics)
    .set({ clickedIds: clicks, lastVisitAt: new Date(), humanAt: row.humanAt ?? new Date() })
    .where(eq(demoAnalytics.slug, slug));
}

export async function listDemoDashboard(): Promise<DemoDashboardRow[]> {
  await ensureTable();
  const db = getDb();
  const rows = await db.select().from(demoAnalytics);
  const bySlug = new Map(rows.map((r) => [r.slug, r]));

  return listDemoProspects()
    .map((p) => {
      const row = bySlug.get(p.slug) || null;
      const clickCount = Object.values(row?.clickedIds || {}).reduce((s, n) => s + n, 0);
      const opened = Boolean(row?.visitCount && row?.humanAt);
      const scannerOnly = Boolean(row?.visitCount && !row?.humanAt);
      const engagement = engagementScore(row);
      return {
        slug: p.slug,
        agencyName: p.agencyName,
        contactFirstName: p.contactFirstName,
        niche: p.niche,
        city: p.city,
        opened,
        scannerOnly,
        humanAt: row?.humanAt?.toISOString() || null,
        firstVisitAt: row?.firstVisitAt?.toISOString() || null,
        lastVisitAt: row?.lastVisitAt?.toISOString() || null,
        visitCount: row?.visitCount || 0,
        totalSeconds: row?.totalSeconds || 0,
        clickCount,
        clickedIds: row?.clickedIds || {},
        engagement,
        engagementLabel: labelFor(engagement, opened, scannerOnly),
      };
    })
    .sort((a, b) => {
      const rank = (r: DemoDashboardRow) => (r.opened ? 0 : r.scannerOnly ? 1 : 2);
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      return (b.lastVisitAt || "").localeCompare(a.lastVisitAt || "");
    });
}
