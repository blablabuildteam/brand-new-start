"use client";

import { FormEvent, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { BlablaLogo } from "@/components/blabla-logo";
import { ScoutBrandText, ScoutMark } from "@/components/scout-mark";
import { partnerForEmail } from "@/lib/partner-brand";
import { PRODUCT } from "@/lib/product-brand";
import "../landing.css";
import "./login.css";

export default function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const nextParam = params.get("next");
  const next = nextParam && nextParam !== "/" ? nextParam : "/radar";
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const partner = partnerForEmail(email);
  const toAdminDemos = next.startsWith("/admin/demos");

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    const res = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    setLoading(false);
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error || "Login mislukt");
      return;
    }
    router.replace(next);
    router.refresh();
  }

  return (
    <div className="lp login">
      <header className="lp-nav">
        <Link href="/" className="lp-brand" aria-label={`${PRODUCT.name} home`}>
          <ScoutMark className="h-8 w-8" tone="cobalt" animated={false} />
          <ScoutBrandText />
        </Link>
        <Link href="/" className="login-back">
          ← Home
        </Link>
      </header>

      <main className="login-main">
        <section className="login-copy login-in">
          <p className="login-kicker">{PRODUCT.category}</p>
          <h1 className="login-title">
            Welkom terug
            <em> bij Scout.</em>
          </h1>
          <p className="login-lede">
            {toAdminDemos
              ? "Open Demo-activiteit om te zien wie hot is voor LinkedIn-benadering."
              : partner
                ? `Open de ${partner.name}-workspace: Jobboards, Recruiter feed, Kansen en Bericht.`
                : `Open ${PRODUCT.name}: Jobboards, Recruiter feed, Kansen en Bericht.`}
          </p>
        </section>

        <form onSubmit={onSubmit} className="login-card login-in login-in--2">
          {partner ? (
            <div className="login-partner">
              <img
                src={partner.logoSrc}
                alt={partner.name}
                className="partner-logo h-10 w-auto max-w-[10rem] rounded-md object-contain"
              />
              <p>{partner.tagline}</p>
            </div>
          ) : null}

          <label className="login-field">
            E-mail
            <input
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              type="email"
              autoComplete="username"
              placeholder="jij@bureau.nl"
            />
          </label>

          <label className="login-field">
            Wachtwoord
            <input
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              type="password"
              autoComplete="current-password"
              placeholder="••••••••"
            />
          </label>

          {error ? <p className="login-error">{error}</p> : null}

          <button type="submit" disabled={loading} className="lp-btn lp-btn--primary login-submit">
            {loading ? "Bezig…" : toAdminDemos ? "Naar demo-activiteit" : "Naar de desk"}
          </button>

          <a
            href="https://blablabuild.com"
            target="_blank"
            rel="noopener noreferrer"
            className="login-by"
          >
            <BlablaLogo className="h-4 w-4" />
            gemaakt door blablabuild
          </a>
        </form>
      </main>
    </div>
  );
}
