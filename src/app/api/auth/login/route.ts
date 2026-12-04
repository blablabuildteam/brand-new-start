import { NextResponse } from "next/server";
import { authenticate, authReady, COOKIE, signSession } from "@/lib/auth";
import { logActivity } from "@/lib/activity-log";
import { neon } from "@neondatabase/serverless";
import { databaseUrl } from "@/lib/db/client";

/** Brute force afremmen: max. 8 mislukte pogingen per mailadres per 15 minuten. */
async function tooManyFailures(email: string) {
  const url = databaseUrl();
  if (!url || !email) return false;
  try {
    const rows = await neon(url)`
      SELECT count(*)::int AS n FROM activity_events
      WHERE kind = 'auth.login_failed' AND lower(actor_email) = ${email.toLowerCase()} AND at > now() - interval '15 minutes'
    `;
    return Number(rows[0]?.n || 0) >= 8;
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  if (!authReady()) {
    return NextResponse.json(
      { error: "Inloggen staat tijdelijk uit: de server mist AUTH_SECRET." },
      { status: 503 }
    );
  }
  const body = (await req.json().catch(() => ({}))) as { email?: string; password?: string };
  const email = (body.email || "").trim();
  const password = body.password || "";

  if (await tooManyFailures(email)) {
    return NextResponse.json(
      { error: "Te veel mislukte pogingen. Probeer het over een kwartier opnieuw." },
      { status: 429 }
    );
  }

  const user = authenticate(email, password);
  if (!user) {
    logActivity({
      actorEmail: email || null,
      level: "warn",
      kind: "auth.login_failed",
      summary: `Login mislukt · ${(email || "?").slice(0, 80)}`,
      path: "/api/auth/login",
      status: 401,
    });
    return NextResponse.json(
      { error: "Onjuiste e-mail of wachtwoord" },
      { status: 401 }
    );
  }

  const token = await signSession(user);
  logActivity({
    actorEmail: user.email,
    actorRole: user.role,
    kind: "auth.login",
    summary: `Ingelogd · ${user.email}`,
    path: "/api/auth/login",
    status: 200,
  });
  const res = NextResponse.json({ ok: true, email: user.email, role: user.role });
  res.cookies.set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 30 * 24 * 60 * 60,
  });
  return res;
}

export async function DELETE() {
  const res = NextResponse.json({ ok: true });
  res.cookies.set(COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
  return res;
}
