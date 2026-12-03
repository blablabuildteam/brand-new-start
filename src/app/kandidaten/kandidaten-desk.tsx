"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/app-shell";
import type { Candidate, CandidateStatus } from "@/lib/candidates";

type ListResponse = {
  candidates: Candidate[];
  contactedToday: number;
  dailyLimit: number;
  lusha: boolean;
  ai: boolean;
  error?: string;
};

type Form = {
  label: string;
  titles: string;
  city: string;
  minYears: string;
  companies: string;
  onlyFormerAtCompanies: boolean;
  skills: string;
  freelanceOnly: boolean;
  assignment: string;
  signature: string;
};

const FORM_KEY = "scout.kandidaten.form";

const EMPTY: Form = {
  label: "",
  titles: "",
  city: "",
  minYears: "",
  companies: "",
  onlyFormerAtCompanies: false,
  skills: "",
  freelanceOnly: true,
  assignment: "",
  signature: "",
};

const STATUS_LABEL: Record<CandidateStatus, string> = {
  nieuw: "Nieuw",
  goedgekeurd: "Goedgekeurd",
  benaderd: "Benaderd",
  afgewezen: "Afgewezen",
};

const input =
  "mt-1 w-full rounded-[var(--radius)] border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2 text-sm";
const label = "block text-[0.78rem] font-medium text-[var(--ink)]";

function scoreTone(score: number) {
  if (score >= 75) return "bg-[#e7f7ee] text-[#146c43]";
  if (score >= 50) return "bg-[#e8f0ff] text-[#2340f0]";
  return "bg-[var(--surface-2)] text-[var(--muted)]";
}

async function post(body: unknown) {
  const res = await fetch("/api/kandidaten", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new Error(String(json.error || "Er ging iets mis."));
  return json;
}

export default function KandidatenDesk() {
  const [form, setForm] = useState<Form>(EMPTY);
  const [tab, setTab] = useState<"lusha" | "profiel">("profiel");
  const [data, setData] = useState<ListResponse | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "warn"; text: string } | null>(null);
  const [pasteText, setPasteText] = useState("");
  const [pasteUrl, setPasteUrl] = useState("");
  const [size, setSize] = useState(25);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<CandidateStatus | "open">("open");
  const [minScore, setMinScore] = useState(0);
  const [openId, setOpenId] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    // Na hydratie de laatst gebruikte eisen terugzetten (alleen in deze browser).
    let saved: Partial<Form> | null = null;
    try {
      const raw = localStorage.getItem(FORM_KEY);
      if (raw) saved = JSON.parse(raw) as Partial<Form>;
    } catch {
      /* geen opslag beschikbaar */
    }
    if (saved) {
      const restored = saved;
      queueMicrotask(() => setForm({ ...EMPTY, ...restored }));
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(FORM_KEY, JSON.stringify(form));
    } catch {
      /* geen opslag beschikbaar */
    }
  }, [form]);

  const load = useCallback(async () => {
    const res = await fetch("/api/kandidaten");
    const json = (await res.json().catch(() => ({}))) as ListResponse;
    if (!res.ok) {
      setNotice({ tone: "warn", text: json.error || "Kandidaten niet geladen." });
      return;
    }
    setData(json);
    if (!json.lusha) setTab("profiel");
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- eerste laadactie; state wordt pas na de fetch gezet
    void load();
  }, [load]);

  const criteria = useMemo(
    () => ({
      label: form.label,
      titles: form.titles,
      city: form.city,
      minYears: form.minYears,
      companies: form.companies,
      onlyFormerAtCompanies: form.onlyFormerAtCompanies,
      skills: form.skills,
      freelanceOnly: form.freelanceOnly,
      assignment: form.assignment,
      signature: form.signature,
    }),
    [form]
  );

  async function run(key: string, fn: () => Promise<string | void>) {
    setBusy(key);
    setNotice(null);
    try {
      const msg = await fn();
      if (msg) setNotice({ tone: "ok", text: msg });
      await load();
    } catch (err) {
      setNotice({ tone: "warn", text: err instanceof Error ? err.message : "Er ging iets mis." });
    } finally {
      setBusy(null);
    }
  }

  const searchLusha = () =>
    run("search", async () => {
      const r = (await post({ action: "search", criteria, size })) as {
        found: number;
        total: number;
        added: number;
        skipped: number;
        credits: number;
        note: string;
      };
      return `${r.added} nieuwe kandidaten uit ${r.found} resultaten (Lusha kent er ${r.total}).${
        r.skipped ? ` ${r.skipped} overgeslagen (al in de lijst of afgemeld).` : ""
      } Kosten: ${r.credits} credit(s).${r.note ? ` ${r.note}` : ""}`;
    });

  const addProfile = () =>
    run("paste", async () => {
      const r = (await post({ action: "paste", criteria, text: pasteText, url: pasteUrl })) as {
        added?: string;
        skipped?: string;
        name: string;
      };
      setPasteText("");
      setPasteUrl("");
      if (r.skipped === "afgemeld") return `${r.name} heeft zich afgemeld en is niet toegevoegd.`;
      if (r.skipped) return `${r.name} stond al in de lijst.`;
      return `${r.name} toegevoegd en gescoord.`;
    });

  const setStatus = (ids: string[], status: CandidateStatus) =>
    run(`status:${status}`, async () => {
      const r = (await post({ action: "status", ids, status })) as { updated: number };
      setSelected(new Set());
      return `${r.updated} kandidaat/kandidaten op "${STATUS_LABEL[status]}" gezet.`;
    });

  const enrich = (ids: string[]) =>
    run("enrich", async () => {
      const r = (await post({ action: "enrich", ids })) as { enriched: number; credits: number };
      return `Contactgegevens opgehaald voor ${r.enriched}. Kosten: ${r.credits} credit(s).`;
    });

  async function copy(c: Candidate) {
    try {
      await navigator.clipboard.writeText(c.message);
      setCopied(c.id);
      window.setTimeout(() => setCopied(null), 1400);
    } catch {
      setNotice({ tone: "warn", text: "Kopiëren lukte niet, selecteer de tekst handmatig." });
    }
  }

  const all = data?.candidates || [];
  const rows = all.filter((c) => {
    if (c.score < minScore) return false;
    if (filter === "open") return c.status === "nieuw" || c.status === "goedgekeurd";
    return c.status === filter;
  });
  const selectedIds = [...selected].filter((id) => rows.some((r) => r.id === id));
  const room = data ? Math.max(0, data.dailyLimit - data.contactedToday) : 0;

  function toggle(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));

  return (
    <AppShell
      current="kandidaten"
      title="Kandidaten"
      subtitle="Zoek op jouw eisen, Scout scoort. Jij keurt goed en verstuurt zelf."
    >
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-5 px-4 py-6 md:px-6 lg:flex-row lg:items-start">
        {/* Eisen + bron */}
        <section className="flex w-full flex-col gap-4 lg:sticky lg:top-4 lg:w-[360px] lg:shrink-0">
          <div className="rounded-[var(--radius)] border border-[var(--line)] p-4">
            <p className="text-[0.68rem] font-semibold uppercase tracking-wide text-[var(--muted)]">1 · Eisen</p>
            <div className="mt-3 flex flex-col gap-3">
              <label className={label}>
                Functietitels <span className="font-normal text-[var(--muted)]">(komma&apos;s)</span>
                <input
                  className={input}
                  value={form.titles}
                  onChange={(e) => set("titles", e.target.value)}
                  placeholder="Java developer, Kotlin developer"
                />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label className={label}>
                  Plaats
                  <input className={input} value={form.city} onChange={(e) => set("city", e.target.value)} placeholder="Amsterdam" />
                </label>
                <label className={label}>
                  Min. jaren
                  <input
                    className={input}
                    inputMode="numeric"
                    value={form.minYears}
                    onChange={(e) => set("minYears", e.target.value.replace(/[^0-9]/g, ""))}
                    placeholder="5"
                  />
                </label>
              </div>
              <label className={label}>
                Bedrijven <span className="font-normal text-[var(--muted)]">(werkt/werkte bij = bonus)</span>
                <input
                  className={input}
                  value={form.companies}
                  onChange={(e) => set("companies", e.target.value)}
                  placeholder="ING, ABN AMRO, Rabobank"
                />
              </label>
              <label className="flex items-center gap-2 text-[0.78rem] text-[var(--ink)]">
                <input
                  type="checkbox"
                  checked={form.onlyFormerAtCompanies}
                  onChange={(e) => set("onlyFormerAtCompanies", e.target.checked)}
                />
                Alleen mensen die daar eerder werkten (Lusha)
              </label>
              <label className={label}>
                Skills <span className="font-normal text-[var(--muted)]">(komma&apos;s)</span>
                <input className={input} value={form.skills} onChange={(e) => set("skills", e.target.value)} placeholder="Spring, Kafka" />
              </label>
              <label className="flex items-center gap-2 text-[0.78rem] text-[var(--ink)]">
                <input type="checkbox" checked={form.freelanceOnly} onChange={(e) => set("freelanceOnly", e.target.checked)} />
                Zoek freelancers (zzp/interim telt mee in de score)
              </label>
              <details className="text-[0.78rem]">
                <summary className="cursor-pointer text-[var(--muted)]">Bericht instellen</summary>
                <div className="mt-2 flex flex-col gap-3">
                  <label className={label}>
                    Opdracht in één zin
                    <input
                      className={input}
                      value={form.assignment}
                      onChange={(e) => set("assignment", e.target.value)}
                      placeholder="freelance Java-opdracht van 6 maanden, 4 dagen per week"
                    />
                  </label>
                  <label className={label}>
                    Ondertekening
                    <textarea
                      className={`${input} min-h-[64px]`}
                      value={form.signature}
                      onChange={(e) => set("signature", e.target.value)}
                      placeholder={"Groet,\nKevin"}
                    />
                  </label>
                  <label className={label}>
                    Naam van deze zoektocht
                    <input className={input} value={form.label} onChange={(e) => set("label", e.target.value)} placeholder="Java Amsterdam dec" />
                  </label>
                </div>
              </details>
            </div>
          </div>

          <div className="rounded-[var(--radius)] border border-[var(--line)] p-4">
            <p className="text-[0.68rem] font-semibold uppercase tracking-wide text-[var(--muted)]">2 · Bron</p>
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                className={`btn-tool flex-1 ${tab === "profiel" ? "btn-ink" : ""}`}
                onClick={() => setTab("profiel")}
              >
                Profiel plakken
              </button>
              <button
                type="button"
                className={`btn-tool flex-1 ${tab === "lusha" ? "btn-ink" : ""}`}
                onClick={() => setTab("lusha")}
              >
                Lusha zoeken
              </button>
            </div>

            {tab === "profiel" ? (
              <div className="mt-3 flex flex-col gap-3">
                <p className="m-0 text-[0.75rem] leading-relaxed text-[var(--muted)]">
                  Open een profiel in LinkedIn (Recruiter), selecteer alles (⌘A), kopieer en plak het hier. Scout
                  haalt functie, werkgevers, plaats en jaren ervaring eruit en scoort.
                </p>
                <textarea
                  className={`${input} min-h-[140px] font-mono text-[0.72rem]`}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder="Plak hier de tekst van het profiel"
                />
                <input
                  className={input}
                  value={pasteUrl}
                  onChange={(e) => setPasteUrl(e.target.value)}
                  placeholder="linkedin.com/in/... (optioneel)"
                />
                <button
                  type="button"
                  className="btn-ink rounded-[var(--radius)] px-4 py-2 text-sm font-semibold disabled:opacity-60"
                  disabled={busy !== null || !pasteText.trim() || !form.titles.trim() || data?.ai === false}
                  onClick={addProfile}
                >
                  {busy === "paste" ? "Profiel lezen…" : "Lees en score"}
                </button>
                {data?.ai === false ? (
                  <p className="m-0 text-[0.72rem] text-[var(--warn)]">ANTHROPIC_API_KEY ontbreekt: profielen lezen staat uit.</p>
                ) : null}
              </div>
            ) : (
              <div className="mt-3 flex flex-col gap-3">
                <p className="m-0 text-[0.75rem] leading-relaxed text-[var(--muted)]">
                  Zoekt in Lusha op functie, plaats, skills en (optioneel) oud-werkgever. Zoeken kost een paar
                  credits per batch; mail en telefoon haal je pas op na goedkeuren.
                </p>
                <label className={label}>
                  Aantal resultaten
                  <select className={input} value={size} onChange={(e) => setSize(Number(e.target.value))}>
                    <option value={10}>10</option>
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                  </select>
                </label>
                <button
                  type="button"
                  className="btn-ink rounded-[var(--radius)] px-4 py-2 text-sm font-semibold disabled:opacity-60"
                  disabled={busy !== null || !form.titles.trim() || !data?.lusha}
                  onClick={searchLusha}
                >
                  {busy === "search" ? "Zoeken in Lusha…" : "Zoek en score"}
                </button>
                {data && !data.lusha ? (
                  <p className="m-0 text-[0.72rem] text-[var(--warn)]">
                    LUSHA_API_KEY staat niet in deze omgeving. Zet hem in Vercel om te zoeken.
                  </p>
                ) : null}
              </div>
            )}
          </div>

          <p className="m-0 text-[0.7rem] leading-relaxed text-[var(--muted)]">
            Elk bericht noemt de bron en hoe iemand zich afmeldt. Afgemeld = nooit meer toegevoegd. Niet benaderd na
            30 dagen, of benaderd zonder vervolg na 90 dagen: gegevens worden verwijderd. Max.{" "}
            {data?.dailyLimit ?? 25} benaderingen per dag.
          </p>
        </section>

        {/* Lijst */}
        <section className="flex min-w-0 flex-1 flex-col gap-3">
          {notice ? (
            <p
              className={`m-0 rounded-[var(--radius)] border px-3 py-2 text-sm ${
                notice.tone === "ok"
                  ? "border-[var(--line)] bg-[var(--surface-2)] text-[var(--ink)]"
                  : "border-[var(--warn)]/40 bg-[var(--surface-2)] text-[var(--warn)]"
              }`}
            >
              {notice.text}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            {(["open", "benaderd", "afgewezen"] as const).map((f) => (
              <button
                key={f}
                type="button"
                className={`btn-tool ${filter === f ? "btn-ink" : ""}`}
                onClick={() => {
                  setFilter(f);
                  setSelected(new Set());
                }}
              >
                {f === "open" ? "Open" : STATUS_LABEL[f]}
                <span className="ml-1 text-[0.7rem] opacity-70">
                  {f === "open"
                    ? all.filter((c) => c.status === "nieuw" || c.status === "goedgekeurd").length
                    : all.filter((c) => c.status === f).length}
                </span>
              </button>
            ))}
            <label className="ml-auto flex items-center gap-2 text-[0.75rem] text-[var(--muted)]">
              Min. score
              <select className="rounded-md border border-[var(--line)] bg-[var(--surface-2)] px-2 py-1" value={minScore} onChange={(e) => setMinScore(Number(e.target.value))}>
                {[0, 50, 60, 70, 80].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <span className="text-[0.75rem] text-[var(--muted)]">
              Vandaag benaderd: {data?.contactedToday ?? 0}/{data?.dailyLimit ?? 25}
            </span>
          </div>

          {filter === "open" && rows.length ? (
            <div className="flex flex-wrap items-center gap-2 rounded-[var(--radius)] border border-[var(--line)] bg-[var(--surface-2)] px-3 py-2 text-[0.78rem]">
              <button
                type="button"
                className="btn-tool"
                onClick={() => setSelected(new Set(rows.filter((r) => r.status === "nieuw").slice(0, room || 25).map((r) => r.id)))}
              >
                Selecteer top {Math.min(rows.filter((r) => r.status === "nieuw").length, room || 25)}
              </button>
              <span className="text-[var(--muted)]">{selectedIds.length} geselecteerd</span>
              <span className="ml-auto flex flex-wrap gap-2">
                <button type="button" className="btn-tool" disabled={!selectedIds.length || busy !== null} onClick={() => setStatus(selectedIds, "goedgekeurd")}>
                  Goedkeuren
                </button>
                <button type="button" className="btn-tool" disabled={!selectedIds.length || busy !== null} onClick={() => setStatus(selectedIds, "afgewezen")}>
                  Afwijzen
                </button>
                {data?.lusha ? (
                  <button
                    type="button"
                    className="btn-tool"
                    disabled={!selectedIds.length || busy !== null}
                    onClick={() => enrich(selectedIds)}
                    title="Kost Lusha-credits per gevonden mail/telefoon"
                  >
                    {busy === "enrich" ? "Ophalen…" : "Haal mail/tel op (credits)"}
                  </button>
                ) : null}
              </span>
            </div>
          ) : null}

          {!data ? (
            <p className="text-sm text-[var(--muted)]">Laden…</p>
          ) : !rows.length ? (
            <div className="rounded-[var(--radius)] border border-dashed border-[var(--line)] px-4 py-10 text-center text-sm text-[var(--muted)]">
              {all.length
                ? "Geen kandidaten in deze weergave."
                : "Nog geen kandidaten. Vul links je eisen in en plak een profiel of zoek in Lusha."}
            </div>
          ) : (
            <ul className="m-0 flex list-none flex-col gap-2 p-0">
              {rows.map((c) => {
                const open = openId === c.id;
                return (
                  <li key={c.id} className="rounded-[var(--radius)] border border-[var(--line)] bg-[var(--surface)]">
                    <div className="flex items-start gap-3 px-3 py-3">
                      {filter === "open" ? (
                        <input
                          type="checkbox"
                          className="mt-1"
                          checked={selected.has(c.id)}
                          onChange={() => toggle(c.id)}
                          aria-label={`Selecteer ${c.fullName}`}
                        />
                      ) : null}
                      <span className={`inline-flex h-9 w-11 shrink-0 items-center justify-center rounded-md text-sm font-bold tabular-nums ${scoreTone(c.score)}`}>
                        {c.score}
                      </span>
                      <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setOpenId(open ? null : c.id)}>
                        <p className="m-0 font-semibold text-[var(--ink)]">
                          {c.fullName}
                          {c.status === "goedgekeurd" ? (
                            <span className="ml-2 rounded bg-[#e7f7ee] px-1.5 py-0.5 text-[0.65rem] font-semibold text-[#146c43]">goedgekeurd</span>
                          ) : null}
                        </p>
                        <p className="m-0 truncate text-[0.78rem] text-[var(--muted)]">
                          {[c.title, c.company, c.city].filter(Boolean).join(" · ") || "—"}
                        </p>
                        <p className="m-0 mt-1 text-[0.72rem] text-[var(--muted)]">
                          {c.factors.map((f) => `${f.label} ${f.points}/${f.max}`).join(" · ")}
                        </p>
                      </button>
                      <span className="hidden shrink-0 text-[0.68rem] uppercase tracking-wide text-[var(--muted)] sm:inline">
                        {c.source === "lusha" ? "Lusha" : "Profiel"}
                      </span>
                    </div>

                    {open ? (
                      <div className="flex flex-col gap-3 border-t border-[var(--line)] px-3 py-3 text-[0.8rem]">
                        <ul className="m-0 grid list-none gap-1 p-0 sm:grid-cols-2">
                          {c.factors.map((f) => (
                            <li key={f.label} className="text-[var(--muted)]">
                              <strong className="text-[var(--ink)]">
                                {f.label} {f.points}/{f.max}
                              </strong>{" "}
                              · {f.note}
                            </li>
                          ))}
                        </ul>
                        {c.previousCompanies.length ? (
                          <p className="m-0 text-[var(--muted)]">
                            <strong className="text-[var(--ink)]">Eerder:</strong> {c.previousCompanies.slice(0, 8).join(", ")}
                          </p>
                        ) : null}
                        <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-[var(--muted)]">
                          {c.linkedinUrl ? (
                            <a href={c.linkedinUrl} target="_blank" rel="noopener noreferrer" className="font-medium text-[var(--ink)] underline underline-offset-2">
                              LinkedIn-profiel
                            </a>
                          ) : null}
                          {c.email ? <span>{c.email}</span> : null}
                          {c.phone ? <span>{c.phone}</span> : null}
                          <span>Zoektocht: {c.batch}</span>
                        </p>
                        <textarea
                          className={`${input} min-h-[200px] text-[0.8rem] leading-relaxed`}
                          defaultValue={c.message}
                          onBlur={(e) => {
                            if (e.target.value !== c.message) void post({ action: "message", id: c.id, message: e.target.value }).then(load);
                          }}
                        />
                        <div className="flex flex-wrap gap-2">
                          <button type="button" className="btn-tool" onClick={() => copy(c)}>
                            {copied === c.id ? "Gekopieerd" : "Kopieer bericht"}
                          </button>
                          {c.status !== "benaderd" ? (
                            <button
                              type="button"
                              className="btn-ink rounded-[var(--radius)] px-3 py-1.5 text-[0.8rem] font-semibold disabled:opacity-60"
                              disabled={busy !== null || room === 0}
                              onClick={() => setStatus([c.id], "benaderd")}
                              title="Na het versturen in LinkedIn of mail"
                            >
                              Verstuurd, markeer als benaderd
                            </button>
                          ) : null}
                          {c.status === "afgewezen" ? (
                            <button type="button" className="btn-tool" onClick={() => setStatus([c.id], "nieuw")}>
                              Terugzetten
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className="btn-tool ml-auto"
                            onClick={() => {
                              if (window.confirm(`${c.fullName} wil niet meer benaderd worden? De gegevens worden verwijderd en deze persoon komt nooit meer in de lijst.`))
                                void run("optout", async () => {
                                  await post({ action: "optout", id: c.id });
                                  return `${c.fullName} afgemeld en verwijderd.`;
                                });
                            }}
                          >
                            Afgemeld
                          </button>
                        </div>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </AppShell>
  );
}
