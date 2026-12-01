"use client";

import { useEffect, useState, useEffectEvent } from "react";
import Link from "next/link";
import { ScoutBrandText, ScoutMark } from "@/components/scout-mark";
import {
  HM_BRIEFS,
  candidatesForBrief,
  draftOutreach,
  type HmBrief,
  type HmCandidate,
} from "@/lib/hm-pilot-data";
import "./hm-pilot.css";

type Phase = "brief" | "scan" | "results";

const SCAN_LINES = [
  "Vacatureboards + open signalen scannen…",
  "Beschikbaarheid en regio filteren…",
  "Stack-overlap wegen…",
  "Shortlist samenstellen…",
];

export default function HmPilot() {
  const [brief, setBrief] = useState<HmBrief>(HM_BRIEFS[0]!);
  const [stackText, setStackText] = useState(HM_BRIEFS[0]!.stack.join(", "));
  const [phase, setPhase] = useState<Phase>("brief");
  const [scanLine, setScanLine] = useState(0);
  const [candidates, setCandidates] = useState<HmCandidate[]>([]);
  const [selected, setSelected] = useState<HmCandidate | null>(null);
  const [message, setMessage] = useState("");
  const [copied, setCopied] = useState(false);

  const pickPreset = useEffectEvent((preset: HmBrief) => {
    setBrief(preset);
    setStackText(preset.stack.join(", "));
    setPhase("brief");
    setSelected(null);
    setMessage("");
    setCopied(false);
  });

  useEffect(() => {
    if (phase !== "scan") return;
    setScanLine(0);
    const tick = window.setInterval(() => {
      setScanLine((n) => Math.min(n + 1, SCAN_LINES.length - 1));
    }, 700);
    const done = window.setTimeout(() => {
      const list = candidatesForBrief(brief.id);
      setCandidates(list);
      setSelected(list[0] ?? null);
      setMessage(list[0] ? draftOutreach(brief, list[0]) : "");
      setPhase("results");
    }, 2800);
    return () => {
      window.clearInterval(tick);
      window.clearTimeout(done);
    };
  }, [phase, brief]);

  function runSearch() {
    const next: HmBrief = {
      ...brief,
      stack: stackText
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    };
    setBrief(next);
    setPhase("scan");
    setCopied(false);
  }

  function selectCandidate(c: HmCandidate) {
    setSelected(c);
    setMessage(draftOutreach(brief, c));
    setCopied(false);
  }

  async function copyMessage() {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="hm">
      <header className="hm-nav">
        <Link href="/" className="hm-brand" aria-label="Recruitment Scout home">
          <ScoutMark className="h-8 w-8" tone="cobalt" animated={false} />
          <ScoutBrandText />
        </Link>
        <span className="hm-pill">Pilot · voor hiring managers</span>
        <Link href="/" className="hm-nav__back">
          Terug naar home
        </Link>
      </header>

      <div className="hm-shell">
        <section className="hm-hero hm-in">
          <div>
            <h1>
              Jij zoekt de kandidaat.
              <br />
              <em>Scout doet het recruiterwerk.</em>
            </h1>
            <p>
              Zet je opdrachtbrief neer. Scout stelt een shortlist samen en schrijft het eerste bericht —
              alsof er een tech-recruiter naast je zit. Apart van de bureau-desk.
            </p>
          </div>
          <aside className="hm-hero__aside">
            <strong>Pilot</strong>
            Sample-matches op basis van rol, stack en regio. Nog geen live sourcing-API — wel de flow die we willen
            bewijzen.
          </aside>
        </section>

        <div className="hm-grid">
          <section className="hm-panel hm-in" aria-label="Opdrachtbrief">
            <p className="hm-panel__label">1 · Brief</p>
            <div className="hm-presets" role="list">
              {HM_BRIEFS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  className={`hm-preset${brief.id === preset.id ? " is-on" : ""}`}
                  onClick={() => pickPreset(preset)}
                >
                  <strong>{preset.role}</strong>
                  <span>
                    {preset.city} · {preset.kind.toUpperCase()} · {preset.daysPerWeek} dagen
                  </span>
                </button>
              ))}
            </div>

            <div className="hm-fields">
              <div className="hm-field">
                <label htmlFor="hm-role">Rol</label>
                <input
                  id="hm-role"
                  value={brief.role}
                  onChange={(e) => setBrief({ ...brief, role: e.target.value })}
                />
              </div>
              <div className="hm-field">
                <label htmlFor="hm-stack">Stack / tools</label>
                <input
                  id="hm-stack"
                  value={stackText}
                  onChange={(e) => setStackText(e.target.value)}
                />
              </div>
              <div className="hm-row">
                <div className="hm-field">
                  <label htmlFor="hm-city">Locatie</label>
                  <input
                    id="hm-city"
                    value={brief.city}
                    onChange={(e) => setBrief({ ...brief, city: e.target.value })}
                  />
                </div>
                <div className="hm-field">
                  <label htmlFor="hm-kind">Type</label>
                  <select
                    id="hm-kind"
                    value={brief.kind}
                    onChange={(e) =>
                      setBrief({ ...brief, kind: e.target.value as HmBrief["kind"] })
                    }
                  >
                    <option value="zzp">ZZP</option>
                    <option value="interim">Interim</option>
                  </select>
                </div>
              </div>
              <div className="hm-field">
                <label htmlFor="hm-note">Context</label>
                <textarea
                  id="hm-note"
                  value={brief.note}
                  onChange={(e) => setBrief({ ...brief, note: e.target.value })}
                />
              </div>
            </div>

            <button
              type="button"
              className="hm-go"
              onClick={runSearch}
              disabled={phase === "scan"}
            >
              {phase === "scan" ? "Bezig met scannen…" : "Zoek kandidaten"}
            </button>
          </section>

          <section className="hm-panel hm-in" aria-label="Shortlist en bericht" style={{ animationDelay: "80ms" }}>
            <p className="hm-panel__label">2 · Shortlist & bericht</p>

            {phase === "brief" ? (
              <div className="hm-scan">
                <p>Kies of pas een brief aan, en start de zoekactie.</p>
              </div>
            ) : null}

            {phase === "scan" ? (
              <div className="hm-scan" aria-live="polite">
                <div className="hm-scan__ring" aria-hidden />
                <p>Scout leest de markt alsof jij een recruiter inhuurt.</p>
                <p className="hm-scan__log">{SCAN_LINES[scanLine]}</p>
              </div>
            ) : null}

            {phase === "results" ? (
              <div className="hm-detail">
                <ul className="hm-list">
                  {candidates.map((c) => (
                    <li key={c.id}>
                      <button
                        type="button"
                        className={`hm-card${selected?.id === c.id ? " is-on" : ""}`}
                        onClick={() => selectCandidate(c)}
                      >
                        <div className="hm-card__top">
                          <strong>{c.name}</strong>
                          <span className="hm-card__match">{c.match}%</span>
                        </div>
                        <p className="hm-card__meta">
                          {c.title} · {c.city} · {c.rate} · {c.availability}
                        </p>
                        <p className="hm-card__why">{c.why[0]}</p>
                      </button>
                    </li>
                  ))}
                </ul>

                {selected ? (
                  <div className="hm-in">
                    <div className="hm-detail__head">
                      <h2>{selected.name}</h2>
                      <p>
                        {selected.title} · laatste: {selected.last}
                      </p>
                    </div>
                    <div className="hm-tags">
                      {selected.stack.map((s) => (
                        <span key={s} className="hm-tag">
                          {s}
                        </span>
                      ))}
                    </div>
                    <ul className="hm-why">
                      {selected.why.map((w) => (
                        <li key={w}>{w}</li>
                      ))}
                    </ul>
                    <p className="hm-card__meta">Bewijs (sample): {selected.proof}</p>
                    <div className="hm-draft">
                      <label htmlFor="hm-msg">Eerste bericht</label>
                      <textarea
                        id="hm-msg"
                        value={message}
                        onChange={(e) => {
                          setMessage(e.target.value);
                          setCopied(false);
                        }}
                      />
                      <div className="hm-draft__actions">
                        <button type="button" className="hm-btn hm-btn--hot" onClick={copyMessage}>
                          {copied ? "Gekopieerd" : "Kopieer bericht"}
                        </button>
                        <button
                          type="button"
                          className="hm-btn"
                          onClick={() => {
                            setPhase("brief");
                            setSelected(null);
                          }}
                        >
                          Nieuwe brief
                        </button>
                      </div>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </section>
        </div>

        <p className="hm-foot">
          Dit is een aparte pilot onder Recruitment Scout — niet dezelfde desk als voor bureaus.{" "}
          <Link href="/demo">Bureau-demo</Link> · <Link href="/#toegang">Toegang aanvragen</Link>
        </p>
      </div>
    </div>
  );
}
