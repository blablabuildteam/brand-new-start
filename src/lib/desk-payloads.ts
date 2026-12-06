import { getSession, type SessionUser } from "@/lib/auth";
import { hasDatabase } from "@/lib/db/client";
import { isDemoUser } from "@/lib/demo-mode";
import { demoScopeOf, getDemoLeadsPayload, getDemoRadarPayload, hydrateDemo } from "@/lib/demo-workspace";
import { loadDeskMeta } from "@/lib/desk-meta";
import { loadHuntSettings } from "@/lib/hunt";
import { listAgencyLeads } from "@/lib/opportunity";
import { enabledPlatforms } from "@/lib/platforms";
import {
  countPermanentJobs,
  listAgencySuggestions,
  listRadar,
  listSignals,
  stats,
} from "@/lib/store";
import { pendingFeedRecruiters } from "@/lib/ingest/recruiter-feeds";
import { channelLabel, lastSyncByChannel, lastSyncOverall, listSyncRuns } from "@/lib/sync-log";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;

function parseFeedPerson(line: string): {
  name: string;
  agency?: string;
  window?: "week" | "year";
  posts?: number;
} {
  const parts = line.split(" · ").map((s) => s.trim()).filter(Boolean);
  let posts: number | undefined;
  let window: "week" | "year" | undefined;
  if (parts.length >= 2 && /^\d+$/.test(parts[parts.length - 1] || "")) {
    const mark = parts[parts.length - 2];
    if (mark === "week" || mark === "year") {
      posts = Number(parts.pop());
      window = parts.pop() as "week" | "year";
    }
  }
  return {
    name: parts[0] || line,
    agency: parts.slice(1).join(" · ") || undefined,
    window,
    posts,
  };
}

export function deskCacheHeaders() {
  return NO_STORE;
}

/** Same JSON the browser gets from GET /api/leads. Dates become strings. */
export async function readLeadsPayload(session?: SessionUser | null) {
  const user = session === undefined ? await getSession() : session;
  if (isDemoUser(user)) {
    const scope = demoScopeOf(user);
    await hydrateDemo(scope);
    return getDemoLeadsPayload(scope);
  }

  await loadHuntSettings();
  const [data, runs, meta] = await Promise.all([listAgencyLeads(), listSyncRuns(40), loadDeskMeta()]);
  const feed = runs.find((r) => r.channel === "recruiter-feed") || null;
  const last = runs[0] || null;
  const checkedAt =
    Object.values(meta.feedChecks)
      .map((c) => c.at)
      .sort()
      .at(-1) || null;
  return {
    ...data,
    // Bureau-vacatures van jobboards horen op Jobboards, niet tussen de posts.
    live: data.live.filter((l) => l.source !== "jobboard"),
    persistence: hasDatabase() ? ("postgres" as const) : ("memory" as const),
    sync: {
      lastFeed: feed
        ? { at: feed.at, kept: feed.kept, fetched: feed.fetched, mode: feed.mode }
        : null,
      last: last ? { at: last.at, channel: last.channel, label: last.label } : null,
      checkedAt,
      /** Ochtendronde aan (AUTO_SYNC=1): de klant hoeft niet zelf te syncen. */
      autoSync: process.env.AUTO_SYNC?.trim() === "1",
      pending: pendingFeedRecruiters(meta.feedChecks),
      log: runs
        .filter((r) => r.channel === "recruiter-feed")
        .slice(0, 8)
        .map((r) => ({
          at: r.at,
          kept: r.kept,
          fetched: r.fetched,
          mode: r.mode,
          detail: r.detail,
          people: r.mode === "fresh" ? [] : (r.searched || []).map(parseFeedPerson),
          posts: (r.hits || [])
            .filter((h) => h.kept && h.title)
            .slice(0, 4)
            .map((h) => h.title),
        })),
    },
  };
}

export async function readRadarPayload(session: SessionUser) {
  if (isDemoUser(session)) return getDemoRadarPayload(session);

  const hunt = await loadHuntSettings();
  // Alles hieronder is onafhankelijk: tegelijk ophalen scheelt een rij round-trips.
  const [radarRows, feedRows, recent, byChannel, permanentFiltered, agencySuggestions, leadData] =
    await Promise.all([
      listRadar(),
      listSignals(24),
      listSyncRuns(12),
      lastSyncByChannel(),
      countPermanentJobs(),
      listAgencySuggestions().then((s) => s.length),
      listAgencyLeads(),
    ]);
  function withChannel<T extends { source: string; raw?: unknown }>(s: T) {
    const raw = s.raw && typeof s.raw === "object" ? (s.raw as Record<string, unknown>) : null;
    const channel =
      (raw && typeof raw.channel === "string" && raw.channel) ||
      (s.source === "tender" ? "tenderned" : s.source === "pulse" ? "pulse" : "seed");
    const slim = raw && "description" in raw ? { ...raw, description: undefined } : raw;
    return { ...s, raw: slim, channel, channelLabel: channelLabel(String(channel)) };
  }
  const radar = radarRows.map((r) => ({
    ...r,
    signals: r.signals.map(withChannel),
    openings: (r.openings || []).map((o) => ({
      ...o,
      signals: o.signals.map(withChannel),
    })),
  }));
  const feed = feedRows.map(withChannel);
  const last = recent[0] || (await lastSyncOverall());
  /**
   * Contract-vacatures van bureaus: geen eindklant in de tekst, maar wel het
   * bewijs dat er ergens budget is. Hier kun je de eindklant laten uitzoeken.
   */
  const agencyOpenings = leadData.live
    .filter((l) => l.source === "jobboard" && l.status !== "rejected")
    .map((l) => ({
      id: l.id,
      title: l.title,
      roleLabel: l.roleLabel,
      agency: l.agency.name,
      evidenceUrl: l.evidenceUrl,
      guess: l.guess,
      aiGuess: l.aiGuess,
      status: l.status,
      confirmedClient: l.confirmedClient,
      aiMiss: l.aiMiss || null,
      facts: l.facts,
    }));
  const radarStats = await stats(radarRows);
  return {
    user: { email: session.email, role: session.role },
    stats: radarStats,
    radar,
    agencyOpenings,
    feed,
    workspace: hunt,
    sync: {
      last,
      autoSync: process.env.AUTO_SYNC?.trim() === "1",
      byChannel,
      recent,
      permanentFiltered,
      agencySuggestions,
      huntQueries: hunt.roles,
      boardQueries: hunt.roles,
      platformsEnabled: enabledPlatforms().length,
    },
  };
}

export async function readSessionRadarPayload() {
  const session = await getSession();
  if (!session) return null;
  return readRadarPayload(session);
}
