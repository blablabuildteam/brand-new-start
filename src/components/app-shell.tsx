"use client";

import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ScoutMark, ScoutWordmark } from "@/components/scout-mark";
import { AlertsBell } from "@/components/alerts-bell";
import { CommandPalette } from "@/components/command-palette";
import { cacheClear, cacheGet, cachedJson, prefetchJson } from "@/lib/client-cache";
import { DEMO_BANNER, isDemoEmail } from "@/lib/demo-mode";
import { partnerForEmail } from "@/lib/partner-brand";
import { ClientErrorReporter } from "@/components/client-error-reporter";
import { UsageBeacon } from "@/components/usage-beacon";
import {
  DemoProspectChrome,
  type DemoProspectInfo,
} from "@/components/demo-prospect-chrome";

export type AppNavId =
  | "radar"
  | "leads"
  | "kansen"
  | "contact"
  | "instellingen"
  | "sync"
  | "alerts"
  | "kosten"
  | "ops"
  | "demos"
  | "kandidaten";

const PRIMARY: { href: string; id: AppNavId; label: string; icon: "radar" | "bureaus" | "kansen" | "contact" }[] = [
  { href: "/radar", id: "radar", label: "Jobboards", icon: "radar" },
  { href: "/leads", id: "leads", label: "Recruiter feed", icon: "bureaus" },
  { href: "/kansen", id: "kansen", label: "Kansen", icon: "kansen" },
  { href: "/regie", id: "contact", label: "Bericht", icon: "contact" },
];

type ShellUser = { email: string; role?: string; demoSlug?: string | null };

/** Één set: 16×16, stroke 1.5, round caps — zelfde gewicht als Scout-mark. */
function SideIcon({
  kind,
  on,
}: {
  kind:
    | "radar"
    | "bureaus"
    | "kansen"
    | "contact"
    | "settings"
    | "help"
    | "sync"
    | "alerts"
    | "ops"
    | "kosten"
    | "logout"
    | "kandidaten";
  on: boolean;
}) {
  const stroke = on ? "var(--ink)" : "currentColor";
  const common = {
    width: 16,
    height: 16,
    viewBox: "0 0 16 16",
    fill: "none" as const,
    "aria-hidden": true as const,
    className: "rail-icon shrink-0",
  };
  const s = {
    stroke,
    strokeWidth: 1.5,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };

  if (kind === "radar") {
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="5.25" {...s} />
        <circle cx="8" cy="8" r="2.25" {...s} />
        <path d="M8 8 L12.5 4.2" {...s} />
      </svg>
    );
  }
  if (kind === "bureaus") {
    // Recruiter feed: twee postkaarten, zelfde gewicht als de rest.
    return (
      <svg {...common}>
        <rect x="3.5" y="2.75" width="9" height="4" rx="1" {...s} />
        <rect x="3.5" y="8.25" width="9" height="5" rx="1" {...s} />
        <path d="M5.5 4.75h5M5.5 10.25h3.5" {...s} />
      </svg>
    );
  }
  if (kind === "kansen") {
    return (
      <svg {...common}>
        <path d="M8 2.5 L13.5 5.5 V10.5 L8 13.5 L2.5 10.5 V5.5 Z" {...s} />
        <path d="M8 5.5 V13.5" {...s} />
      </svg>
    );
  }
  if (kind === "contact") {
    return (
      <svg {...common}>
        <path
          d="M3 4.25h10a1 1 0 0 1 1 1v5.25a1 1 0 0 1-1 1H7.25L4.5 13.5V11.5H3a1 1 0 0 1-1-1V5.25a1 1 0 0 1 1-1Z"
          {...s}
        />
      </svg>
    );
  }
  if (kind === "alerts") {
    return (
      <svg {...common}>
        <path d="M8 2.75a3.25 3.25 0 0 0-3.25 3.25v2.1L3.5 10.75h9L11.25 8.1V6A3.25 3.25 0 0 0 8 2.75Z" {...s} />
        <path d="M6.75 12.5a1.25 1.25 0 0 0 2.5 0" {...s} />
      </svg>
    );
  }
  if (kind === "kandidaten") {
    return (
      <svg {...common}>
        <circle cx="6.5" cy="5.5" r="2.25" {...s} />
        <path d="M2.5 13c.4-2.2 2-3.5 4-3.5s3.6 1.3 4 3.5" {...s} />
        <path d="M11 4.5v4M9 6.5h4" {...s} />
      </svg>
    );
  }
  if (kind === "help") {
    return (
      <svg {...common}>
        <circle cx="8" cy="8" r="5.25" {...s} />
        <path d="M6.4 6.35a1.6 1.6 0 0 1 3.15.55c0 1.05-1.45 1.35-1.45 2.35" {...s} />
        <circle cx="8" cy="11.35" r="0.65" fill={stroke} stroke="none" />
      </svg>
    );
  }
  if (kind === "sync") {
    return (
      <svg {...common}>
        <path d="M3.5 8a4.5 4.5 0 0 1 7.55-3.3" {...s} />
        <path d="M12.5 8a4.5 4.5 0 0 1-7.55 3.3" {...s} />
        <path d="M11.1 2.9v2.35H8.75M4.9 13.1v-2.35h2.35" {...s} />
      </svg>
    );
  }
  if (kind === "ops") {
    return (
      <svg {...common}>
        <path d="M3.5 3.5h9v9h-9z" {...s} />
        <path d="M5.5 6.5h5M5.5 8.5h3.5M5.5 10.5h4" {...s} />
      </svg>
    );
  }
  if (kind === "kosten") {
    return (
      <svg {...common}>
        <path d="M11.5 4.4A4 4 0 1 0 11.5 11.6" {...s} />
        <path d="M3.25 6.75h5.5M3.25 9.25h5.5" {...s} />
      </svg>
    );
  }
  if (kind === "logout") {
    return (
      <svg {...common}>
        <path d="M6.5 3.5H4.35A1.1 1.1 0 0 0 3.25 4.6v6.8a1.1 1.1 0 0 0 1.1 1.1H6.5" {...s} />
        <path d="M7.25 8h5.5M10.5 5.75 13 8l-2.5 2.25" {...s} />
      </svg>
    );
  }
  // settings — sliders, leest helder op 16×16
  return (
    <svg {...common}>
      <path d="M3 4.5h10M3 8h10M3 11.5h10" {...s} />
      <circle cx="6" cy="4.5" r="1.35" {...s} />
      <circle cx="10.5" cy="8" r="1.35" {...s} />
      <circle cx="7" cy="11.5" r="1.35" {...s} />
    </svg>
  );
}

function navClass(on: boolean) {
  return `nav-link flex items-center gap-2.5 rounded-[var(--radius)] px-2.5 py-2.5 text-[0.9rem] transition ${
    on
      ? "bg-[var(--accent-soft)] font-semibold text-[var(--ink)]"
      : "font-medium text-[var(--ink)]/75 hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
  }`;
}

export function AppShell({
  current,
  title,
  subtitle,
  toolbar,
  children,
  fill = false,
}: {
  current?: AppNavId;
  title?: string;
  subtitle?: string;
  toolbar?: ReactNode;
  children: ReactNode;
  fill?: boolean;
}) {
  const router = useRouter();
  const [name, setName] = useState("Recruitment Scout");
  const [user, setUser] = useState<ShellUser | null>(null);
  const [scopeOnly, setScopeOnly] = useState(false);
  const [clientLabel, setClientLabel] = useState<string | null>(null);
  const [demoProspect, setDemoProspect] = useState<DemoProspectInfo | null>(null);
  const [demoBanner, setDemoBanner] = useState(DEMO_BANNER);
  const [open, setOpen] = useState(false);
  const [slim, setSlim] = useState(false);

  useLayoutEffect(() => {
    setSlim(window.localStorage.getItem("scout-sidebar") === "slim");
  }, []);

  function toggleSlim() {
    setSlim((v) => {
      const next = !v;
      window.localStorage.setItem("scout-sidebar", next ? "slim" : "wide");
      return next;
    });
  }

  useEffect(() => {
    type SettingsPayload = {
      name?: string;
      user?: ShellUser;
      scope?: string;
      clientName?: string | null;
      demoBanner?: string;
      demoProspect?: DemoProspectInfo | null;
    };
    const cached = cacheGet<SettingsPayload>("settings");
    if (cached) {
      if (cached.name) setName(cached.name);
      if (cached.user) setUser(cached.user);
      if (cached.scope) setScopeOnly(cached.scope === "opdrachtgevers");
      if (cached.clientName) setClientLabel(cached.clientName);
      if (cached.demoBanner) setDemoBanner(cached.demoBanner);
      if (cached.demoProspect) setDemoProspect(cached.demoProspect);
    }
    cachedJson<SettingsPayload>("settings", "/api/settings", { ttlMs: 120_000 })
      .then((j) => {
        if (j?.name) setName(j.name);
        if (j?.user) setUser(j.user);
        if (j?.scope) setScopeOnly(j.scope === "opdrachtgevers");
        if (j && "clientName" in j) setClientLabel(j.clientName || null);
        if (j?.demoBanner) setDemoBanner(j.demoBanner);
        if (j?.demoProspect) setDemoProspect(j.demoProspect);
        else if (j && "demoProspect" in j) setDemoProspect(null);
      })
      .catch(() => null);
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => {
      prefetchJson("radar", "/api/radar", 90_000);
      prefetchJson("leads", "/api/leads", 90_000);
      prefetchJson("crm", "/api/crm", 90_000);
      prefetchJson("placement", "/api/placement", 90_000);
      router.prefetch("/radar");
      router.prefetch("/leads");
      router.prefetch("/kansen");
      router.prefetch("/regie");
      router.prefetch("/sync");
    }, 250);
    return () => window.clearTimeout(id);
  }, [router]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  async function logout() {
    await fetch("/api/auth/login", { method: "DELETE" });
    cacheClear();
    router.replace("/");
    router.refresh();
  }

  const partner = partnerForEmail(user?.email);
  const demo = isDemoEmail(user?.email);
  // Demo volgt het verhaal: feed → Kansen → Bericht; Jobboards (leeg in de demo) achteraan.
  const primaryNav = demo ? [...PRIMARY.slice(1), PRIMARY[0]!] : PRIMARY;
  const brandName = partner?.name ?? name;
  const brandTag = partner?.tagline ?? "Contracting";

  /**
   * Partner-branding staat in de sidebar en meta-tag — niet in document.title.
   * De oude useEffect overschreef de per-pagina metadata-titel bij elke navigatie,
   * waardoor je zag flashen tussen "Jobboards — Contracting" en "Brand New Start · Desk".
   * De page-level `metadata.title` is nu de enige bron van waarheid.
   */

  const nav = (
    <>
      <Link
        href={partner ? "/radar" : "/"}
        data-rail={brandName}
        className="nav-link rail-brand flex items-center gap-2.5 px-1 py-0.5 text-[var(--ink)]"
        onClick={() => setOpen(false)}
      >
        <span className="rail-brand__full min-w-0">
          {partner ? (
            <img
              src={partner.logoSrc}
              alt={partner.name}
              className="partner-logo h-9 w-auto max-w-[9.5rem] object-contain"
            />
          ) : (
            <ScoutWordmark tone="cobalt" lockup="brand" compact />
          )}
        </span>
        <ScoutMark className="rail-brand__mark h-8 w-8" tone="cobalt" animated={false} />
      </Link>
      {partner ? (
        <p className="rail-meta mt-1.5 px-1 text-[0.68rem] text-[var(--muted)]">{brandTag}</p>
      ) : clientLabel && !demo ? (
        <p className="rail-meta mt-1.5 px-1 text-[0.68rem] text-[var(--muted)]">Workspace · {clientLabel}</p>
      ) : demoProspect ? (
        <p className="rail-meta mt-1.5 flex items-center gap-1.5 px-1 text-[0.68rem] text-[var(--muted)]">
          <span
            className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: demoProspect.brandColor || "#2340f0" }}
            aria-hidden
          />
          Demo · {demoProspect.agencyName}
        </p>
      ) : null}

      <p className="rail-section mt-8 px-2.5 text-[0.68rem] font-semibold uppercase tracking-[0.12em] text-[var(--muted)]">
        Workspace
      </p>
      <nav className="rail-nav mt-2 flex flex-col gap-0.5">
        {primaryNav.map((l) => (
            <Link
              key={l.id}
              href={l.href}
              prefetch
              data-rail={l.label}
              onClick={() => setOpen(false)}
            onMouseEnter={() => {
              if (l.id === "radar") prefetchJson("radar", "/api/radar", 90_000);
              if (l.id === "leads") prefetchJson("leads", "/api/leads", 90_000);
              if (l.id === "kansen") prefetchJson("crm", "/api/crm", 90_000);
              if (l.id === "contact") prefetchJson("placement", "/api/placement", 90_000);
            }}
            className={navClass(current === l.id)}
          >
            <SideIcon kind={l.icon} on={current === l.id} />
            <span className="rail-label">{l.label}</span>
          </Link>
        ))}
        {user && !demo && !scopeOnly ? (
          <Link
            href="/kandidaten"
            data-rail="Kandidaten"
            onClick={() => setOpen(false)}
            className={navClass(current === "kandidaten")}
          >
            <SideIcon kind="kandidaten" on={current === "kandidaten"} />
            <span className="rail-label">Kandidaten</span>
          </Link>
        ) : null}
      </nav>

      <p className="rail-section mt-7 px-2.5 text-[0.68rem] font-semibold uppercase tracking-[0.12em] text-[var(--muted)]">
        Overig
      </p>
      <nav className="rail-nav mt-2 flex flex-col gap-0.5">
        <Link
          href="/instellingen"
          data-rail="Instellingen"
          onClick={() => setOpen(false)}
          className={navClass(current === "instellingen")}
        >
          <SideIcon kind="settings" on={current === "instellingen"} />
          <span className="rail-label">Instellingen</span>
        </Link>
        <Link
          href="/sync"
          data-rail="Sync"
          onClick={() => setOpen(false)}
          className={navClass(current === "sync")}
        >
          <SideIcon kind="sync" on={current === "sync"} />
          <span className="rail-label">Sync</span>
        </Link>
        {!demo && !(scopeOnly && user?.role !== "admin") ? (
          <Link
            href="/kosten"
            data-rail="Kosten"
            onClick={() => setOpen(false)}
            className={navClass(current === "kosten")}
          >
            <SideIcon kind="kosten" on={current === "kosten"} />
            <span className="rail-label">Kosten</span>
          </Link>
        ) : null}
        <Link
          href="/alerts"
          data-rail="Meldingen"
          onClick={() => setOpen(false)}
          className={navClass(current === "alerts")}
        >
          <SideIcon kind="alerts" on={current === "alerts"} />
          <span className="rail-label">Meldingen</span>
        </Link>
        {user?.role === "admin" && !demo ? (
          <>
            <Link
              href="/admin/demos"
              data-rail="Demo-activiteit"
              onClick={() => setOpen(false)}
              className={navClass(current === "demos")}
            >
              <SideIcon kind="ops" on={current === "demos"} />
              <span className="rail-label">Demo-activiteit</span>
            </Link>
            <Link
              href="/ops"
              data-rail="Ops"
              onClick={() => setOpen(false)}
              className={navClass(current === "ops")}
            >
              <SideIcon kind="ops" on={current === "ops"} />
              <span className="rail-label">Ops</span>
            </Link>
          </>
        ) : null}
      </nav>

      <div className="mt-auto border-t border-[var(--line)] pt-3">
        <Link
          href="/methode"
          data-rail="Hoe het werkt"
          className="nav-link flex items-center gap-2.5 rounded-[var(--radius)] px-2.5 py-2 text-[0.8rem] text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
          onClick={() => setOpen(false)}
        >
          <SideIcon kind="help" on={false} />
          <span className="rail-label">Hoe het werkt</span>
        </Link>
        {user?.role === "admin" ? (
          <Link
            href="/samenwerking"
            data-rail="De afspraak"
            className="nav-link flex items-center gap-2.5 rounded-[var(--radius)] px-2.5 py-2 text-[0.8rem] text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
            onClick={() => setOpen(false)}
          >
            <SideIcon kind="help" on={false} />
            <span className="rail-label">De afspraak</span>
          </Link>
        ) : null}
        {user?.email ? (
          <p className="rail-meta mt-2 truncate px-2.5 text-[0.7rem] text-[var(--muted)]" style={{ fontFamily: "var(--mono)" }}>
            {user.email}
          </p>
        ) : null}
        <button
          type="button"
          data-rail="Uitloggen"
          onClick={() => void logout()}
          className="nav-link mt-1 flex w-full items-center gap-2.5 rounded-[var(--radius)] px-2.5 py-2 text-left text-[0.8rem] font-medium text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
        >
          <SideIcon kind="logout" on={false} />
          <span className="rail-label">Uitloggen</span>
        </button>
      </div>
    </>
  );

  return (
    <div className="app-root flex h-dvh overflow-hidden">
      <ClientErrorReporter />
      <UsageBeacon />
      <aside className={`app-sidebar app-sidebar-desk hidden shrink-0 flex-col md:flex ${slim ? "app-sidebar--slim" : ""}`}>
        {nav}
        <button
          type="button"
          data-rail={slim ? "Menu uitklappen" : "Menu inklappen"}
          aria-pressed={slim}
          aria-label={slim ? "Menu uitklappen" : "Menu inklappen"}
          onClick={toggleSlim}
          className="nav-link rail-collapse mt-2 flex w-full items-center gap-2.5 rounded-[var(--radius)] px-2.5 py-2 text-left text-[0.8rem] font-medium text-[var(--muted)] hover:bg-[var(--surface-2)] hover:text-[var(--ink)]"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden className="shrink-0">
            <rect x="2.2" y="2.5" width="11.6" height="11" rx="1.6" stroke="currentColor" strokeWidth="1.4" />
            <path d="M6 2.5v11" stroke="currentColor" strokeWidth="1.4" />
            {slim ? (
              <path d="M8.2 6.2 10.2 8l-2 1.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            ) : (
              <path d="M10.2 6.2 8.2 8l2 1.8" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            )}
          </svg>
          <span className="rail-label">{slim ? "Uitklappen" : "Inklappen"}</span>
        </button>
      </aside>

      {open ? (
        <button
          type="button"
          className="fixed inset-0 z-40 bg-[var(--ink)]/30 md:hidden"
          aria-label="Menu sluiten"
          onClick={() => setOpen(false)}
        />
      ) : null}
      <aside
        className={`app-sidebar fixed inset-y-0 left-0 z-50 flex w-[min(18rem,88vw)] flex-col overflow-y-auto overscroll-contain px-3 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] transition-transform md:hidden ${
          open ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        {nav}
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="app-topbar z-30 shrink-0 border-b border-[var(--line)] bg-[var(--surface)] pt-[env(safe-area-inset-top)] md:pt-0">
          <div className="flex h-14 w-full min-w-0 items-center gap-3 px-4 md:px-6 lg:px-8">
          <button
            type="button"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--radius)] border border-[var(--line)] text-[var(--ink)] md:hidden"
            aria-expanded={open}
            aria-label={open ? "Menu sluiten" : "Menu openen"}
            onClick={() => setOpen((v) => !v)}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
              {open ? (
                <path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              ) : (
                <path d="M3 4.5h10M3 8h10M3 11.5h10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              )}
            </svg>
          </button>
          <div className="min-w-0 flex-1 overflow-hidden">
            {title ? (
              <p className="truncate text-[1.05rem] leading-none text-[var(--ink)]" style={{ fontFamily: "var(--display)" }}>
                {title}
              </p>
            ) : null}
            {subtitle ? (
              <p className="mt-0.5 hidden truncate text-[0.68rem] text-[var(--muted)] md:block">{subtitle}</p>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {toolbar ? <div className="app-topbar__tools hidden min-w-0 lg:block">{toolbar}</div> : null}
            <button
              type="button"
              className="inline-flex h-9 items-center gap-1.5 rounded-[var(--radius)] border border-[var(--line)] px-2.5 text-[var(--ink)] hover:bg-[var(--surface-2)]"
              onClick={() => window.dispatchEvent(new Event("desk:command"))}
              aria-label="Zoeken"
              title="Zoeken (⌘K)"
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
                <circle cx="7" cy="7" r="4.2" stroke="currentColor" strokeWidth="1.5" />
                <path d="M10.4 10.4 13.2 13.2" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              <kbd className="hidden rounded border border-[var(--line)] px-1 text-[0.58rem] text-[var(--muted)] xl:inline" style={{ fontFamily: "var(--mono)" }}>
                ⌘K
              </kbd>
            </button>
            <AlertsBell />
          </div>
          </div>
        </header>
        <div
          className={`app-body min-h-0 min-w-0 flex-1 ${
            fill ? "flex flex-col overflow-hidden md:!pb-0" : "overflow-y-auto overscroll-contain"
          }`}
        >
          {demo ? <DemoProspectChrome prospect={demoProspect} banner={demoBanner} /> : null}
          {children}
        </div>

        <nav
          className="app-mobile-nav fixed inset-x-0 bottom-0 z-40 grid grid-cols-4 border-t border-[var(--line)] md:hidden"
          aria-label="Workspace"
        >
          {primaryNav.map((l) => {
            const on = current === l.id;
            return (
              <Link
                key={l.id}
                href={l.href}
                prefetch
                className={`nav-link flex flex-col items-center justify-center gap-0.5 px-0.5 py-2 text-[0.62rem] font-semibold leading-tight no-underline transition touch-manipulation ${
                  on ? "text-[var(--accent)]" : "text-[var(--muted)]"
                }`}
              >
                <SideIcon kind={l.icon} on={on} />
                {l.label}
              </Link>
            );
          })}
        </nav>
      </div>
      <CommandPalette />
    </div>
  );
}
