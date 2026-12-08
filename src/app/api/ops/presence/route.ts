import { NextResponse } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { pingPresence } from "@/lib/usage-presence";
import { logFromSession } from "@/lib/activity-log";

const PAGE_NAMES: Record<string, string> = {
  "/leads": "Recruiter feed",
  "/radar": "Jobboards",
  "/kansen": "Kansen",
  "/regie": "Bericht",
  "/instellingen": "Instellingen",
  "/methode": "Hoe het werkt",
  "/sync": "Sync",
  "/kosten": "Kosten",
};

export const dynamic = "force-dynamic";

const Body = z.object({
  path: z.string().max(120).optional(),
});

/** Lichte heartbeat: alleen als de tab zichtbaar is. Telt mee voor sessieduur. */
export async function POST(req: Request) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: "ongeldig" }, { status: 400 });

  const sessionRow = await pingPresence({
    email: session.email,
    role: session.role,
    path: parsed.data.path || "/",
  });
  // Eerste keer deze pagina in dit bezoek → één regel in de activiteitenlog (geen elke 2 min).
  const path = parsed.data.path || "/";
  if (sessionRow.paths[path] === 1) {
    const page = PAGE_NAMES[path] || path;
    const fresh = sessionRow.pings === 1;
    logFromSession(session, {
      level: "info",
      kind: fresh ? "visit.start" : "page.view",
      summary: fresh ? `Bezoek gestart · ${page}` : `Opent ${page}`,
      path,
      status: 200,
      detail: { sessionId: sessionRow.id },
    });
  }
  return NextResponse.json({ ok: true, sessionId: sessionRow.id, lastAt: sessionRow.lastAt });
}
