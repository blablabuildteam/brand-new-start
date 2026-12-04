/**
 * Klant-omgeving: één bureau per deploy, met een eigen database.
 *
 * Alles hier komt uit env-variabelen (de repo is publiek, dus geen klantnamen of
 * mailadressen in code):
 *   CLIENT_EMAIL / CLIENT_PASSWORD   login van de klant (rol: recruiter)
 *   CLIENT_NAME                      naam in de sidebar, bijv. "Financials.nl"
 *   SCOUT_SCOPE=opdrachtgevers        alleen het vinden van opdrachtgevers (geen Kandidaten, geen Kosten)
 *   CLIENT_DAILY_EUR_MAX=5            hard plafond op betaalde acties van de klant per dag
 *   CLIENT_SYNC_DAILY_MAX=2           max. syncs per dag door de klant
 *
 * Admin valt nooit onder de limieten.
 */

import { neon } from "@neondatabase/serverless";
import { databaseUrl } from "@/lib/db/client";
import { amsterdamDay, loadSpendLedger } from "@/lib/spend-ledger";
import type { SessionUser } from "@/lib/auth";

const USD_TO_EUR = 0.93;
/** Apify meten we niet per minuut; per sync rekenen we ruim. */
const APIFY_EUR_PER_SYNC = 0.1;

export function clientEmail() {
  return process.env.CLIENT_EMAIL?.trim().toLowerCase() || "";
}

export function clientName() {
  return process.env.CLIENT_NAME?.trim() || "";
}

export function opdrachtgeversOnly() {
  return process.env.SCOUT_SCOPE?.trim().toLowerCase() === "opdrachtgevers";
}

function num(v: string | undefined) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function clientDailyEurMax() {
  return num(process.env.CLIENT_DAILY_EUR_MAX);
}

export function clientSyncDailyMax() {
  return num(process.env.CLIENT_SYNC_DAILY_MAX);
}

/** Paden die geld kosten (AI, Apify, Lusha, Firecrawl). */
export const PAID_API = [
  "/api/ingest",
  "/api/leads/ai-guess",
  "/api/leads/hm-search",
  "/api/leads/hm-contact",
  "/api/lusha",
  "/api/hm-search",
  "/api/settings/recruiters-search",
  "/api/extract",
  "/api/kandidaten",
  "/api/research/eval",
];

export function isPaidApi(pathname: string) {
  return PAID_API.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/** Geschatte uitgaven vandaag (Europe/Amsterdam), in euro. */
export async function spentTodayEur() {
  const ledger = await loadSpendLedger();
  const day = ledger.days[amsterdamDay()] || {};
  const aiUsd = (day.aiUsd || 0) + (day.webSearches || 0) * 0.01;
  const fcUsd = ((day.fcSearches || 0) + (day.fcScrapes || 0)) * 0.002;
  const syncs = await syncsToday();
  return {
    eur: Math.round(((aiUsd + fcUsd) * USD_TO_EUR + syncs * APIFY_EUR_PER_SYNC) * 100) / 100,
    syncs,
  };
}

async function syncsToday() {
  const url = databaseUrl();
  if (!url) return 0;
  try {
    const rows = await neon(url)`
      SELECT count(*)::int AS n FROM sync_runs
      WHERE mode <> 'error'
        AND at >= (date_trunc('day', now() AT TIME ZONE 'Europe/Amsterdam') AT TIME ZONE 'Europe/Amsterdam')
        AND channel IN ('recruiter-feed', 'linkedin-jobs', 'indeed', 'freelance-nl')
    `;
    return Number(rows[0]?.n || 0);
  } catch {
    return 0;
  }
}

/**
 * Mag deze gebruiker nu een betaalde actie starten? Alleen actief als er een
 * plafond in de env staat; admin valt er nooit onder.
 */
export async function clientBudgetBlock(
  session: SessionUser,
  opts: { pathname: string; method: string }
): Promise<string | null> {
  if (session.role === "admin") return null;
  const eurMax = clientDailyEurMax();
  const syncMax = clientSyncDailyMax();
  if (!eurMax && !syncMax) return null;

  const { eur, syncs } = await spentTodayEur();
  if (eurMax && eur >= eurMax) {
    const fmt = (n: number) => n.toFixed(2).replace(".", ",");
    return `Het dagbudget van €${fmt(eurMax)} is op (vandaag ca. €${fmt(eur)}). Morgen kan het weer; wat er al gevonden is blijft gewoon staan.`;
  }
  if (syncMax && opts.pathname === "/api/ingest" && opts.method === "POST" && syncs >= syncMax) {
    return `Vandaag is er al ${syncs}× gesynct (max. ${syncMax} per dag). Nieuwe posts komen morgen weer binnen.`;
  }
  return null;
}
