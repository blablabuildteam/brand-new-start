import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { isDemoUser } from "@/lib/demo-mode";
import { hasAiKey } from "@/lib/ai-client";
import {
  addPastedProfile,
  enrichLusha,
  hasLusha,
  listCandidates,
  optOut,
  parseCriteria,
  removeCandidate,
  searchLusha,
  setStatus,
  updateMessage,
  type CandidateStatus,
} from "@/lib/candidates";

export const runtime = "nodejs";
export const maxDuration = 60;

async function owner() {
  const session = await getSession();
  if (!session || isDemoUser(session)) return null;
  return session.email;
}

export async function GET() {
  const me = await owner();
  if (!me) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  try {
    const data = await listCandidates(me);
    return NextResponse.json({ ...data, lusha: hasLusha(), ai: hasAiKey() });
  } catch (err) {
    console.error("kandidaten list", err);
    return NextResponse.json({ error: "Kandidaten niet geladen." }, { status: 500 });
  }
}

const STATUSES = new Set<CandidateStatus>(["nieuw", "goedgekeurd", "benaderd", "afgewezen"]);

export async function POST(req: Request) {
  const me = await owner();
  if (!me) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const ids = Array.isArray(body.ids) ? body.ids.map(String).slice(0, 100) : [];

  try {
    switch (body.action) {
      case "search": {
        const criteria = parseCriteria(body.criteria);
        const size = Number(body.size) || 25;
        return NextResponse.json({ ok: true, ...(await searchLusha(me, criteria, size)) });
      }
      case "paste": {
        const criteria = parseCriteria(body.criteria);
        const res = await addPastedProfile(
          me,
          criteria,
          String(body.text || ""),
          typeof body.url === "string" ? body.url : null
        );
        return NextResponse.json({ ok: true, ...res });
      }
      case "status": {
        const status = String(body.status) as CandidateStatus;
        if (!STATUSES.has(status)) throw new Error("Onbekende status.");
        return NextResponse.json({ ok: true, ...(await setStatus(me, ids, status)) });
      }
      case "enrich":
        return NextResponse.json({ ok: true, ...(await enrichLusha(me, ids)) });
      case "message":
        await updateMessage(me, String(body.id || ""), String(body.message || ""));
        return NextResponse.json({ ok: true });
      case "optout":
        return NextResponse.json(await optOut(me, String(body.id || "")));
      case "remove":
        await removeCandidate(me, String(body.id || ""));
        return NextResponse.json({ ok: true });
      default:
        return NextResponse.json({ error: "Onbekende actie." }, { status: 400 });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Er ging iets mis.";
    console.error("kandidaten", body.action, err);
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
