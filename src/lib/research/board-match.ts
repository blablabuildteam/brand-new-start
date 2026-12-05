import { isPlaceholderCompany, listSignals } from "@/lib/store";
import { huntRoles } from "@/lib/hunt";
import { isBlockedEndClientName } from "@/lib/agency";
import { tierFor } from "@/lib/research/web";
import type { SearchHit } from "@/lib/research/types";

/**
 * Werkgevers die dezelfde functie nu zelf op een jobboard hebben staan.
 *
 * Een bureau-post is vaak een kopie van de vacature van de werkgever, met de
 * naam eruit. Die vacatures hebben we al (Jobboards-sync), dus dit kost niets.
 * strong = er staan letterlijk dezelfde zinnen in; anders is het een hint
 * (zelfde functie + plaats) en geen bewijs.
 */
export type BoardMatch = { hit: SearchHit; strong: boolean; company: string; why: string };

function fold(s: string) {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9&]+/g, " ")
    .trim();
}

function rolesIn(text: string, roles: string[]) {
  const t = ` ${fold(text)} `;
  return roles.filter((r) => t.includes(` ${r} `));
}

/** Zinnen van 5 woorden uit de post, om overgenomen tekst te herkennen. */
function shingles(text: string) {
  const words = fold(text).split(" ").filter((w) => w.length >= 2);
  const out = new Set<string>();
  for (let i = 0; i + 5 <= words.length; i++) {
    const gram = words.slice(i, i + 5);
    // Alleen korte woordjes ("je bent in de rol") is geen herkenbare zin.
    if (gram.filter((w) => w.length >= 6).length < 2) continue;
    out.add(gram.join(" "));
  }
  return out;
}

export async function boardMatches(opts: {
  title: string;
  text: string;
  city: string | null;
  limit?: number;
}): Promise<BoardMatch[]> {
  let rows: Awaited<ReturnType<typeof listSignals>> = [];
  try {
    rows = await listSignals(2000);
  } catch {
    return [];
  }
  const roles = [...new Set(huntRoles().map(fold).filter((r) => r.length >= 3))];
  const postRoles = rolesIn(opts.title, roles).length ? rolesIn(opts.title, roles) : rolesIn(opts.text.slice(0, 400), roles);
  if (!postRoles.length) return [];
  const city = opts.city ? fold(opts.city) : "";
  const grams = shingles(`${opts.title} ${opts.text}`);
  const cutoff = Date.now() - 60 * 86_400_000;

  type Row = (typeof rows)[number];
  const pool: { row: Row; company: string; blob: string; desc: string; location: string }[] = [];
  for (const row of rows) {
    if (row.source !== "job-type") continue;
    const company = row.company?.name || "";
    if (!company || isBlockedEndClientName(company) || isPlaceholderCompany(company)) continue;
    const seenAt = row.seenAt instanceof Date ? row.seenAt.getTime() : new Date(String(row.seenAt)).getTime();
    if (seenAt < cutoff) continue;
    const raw = (row.raw && typeof row.raw === "object" ? row.raw : {}) as Record<string, unknown>;
    const desc = typeof raw.description === "string" ? raw.description : "";
    const location = typeof raw.location === "string" ? raw.location : "";
    pool.push({ row, company, desc, location, blob: fold(`${row.title} ${row.summary} ${location} ${desc}`) });
  }

  // Bureau-posts als ijkmaat: een zin die in meer dan één post staat ("ben jij een
  // ervaren financial controller") is standaardtaal, ook als maar één vacature hem heeft.
  const feedBlobs: string[] = [];
  for (const row of rows) {
    if (row.source !== "agency-swarm") continue;
    const raw = (row.raw && typeof row.raw === "object" ? row.raw : {}) as Record<string, unknown>;
    const text = typeof raw.text === "string" ? raw.text : typeof raw.description === "string" ? raw.description : "";
    feedBlobs.push(fold(`${row.title} ${row.summary} ${text}`));
  }
  const common = (g: string) => {
    let n = 0;
    for (const b of feedBlobs) {
      if (b.includes(g) && ++n > 1) return true;
    }
    return false;
  };

  // Alleen zinnen die in precies één vacature staan tellen: "ervaring met financiële
  // rapportages" staat overal en bewijst niets.
  const distinctive = new Map<string, number>();
  for (const g of grams) {
    let idx = -1;
    let n = 0;
    for (let i = 0; i < pool.length; i++) {
      if (pool[i]!.blob.includes(g)) {
        n += 1;
        idx = i;
        if (n > 1) break;
      }
    }
    if (n === 1 && !common(g)) distinctive.set(g, idx);
  }
  const copiedBy = new Map<number, number>();
  for (const idx of distinctive.values()) copiedBy.set(idx, (copiedBy.get(idx) || 0) + 1);

  const scored: { m: BoardMatch; score: number }[] = [];
  const seen = new Set<string>();
  pool.forEach(({ row, company, blob, desc, location }, i) => {
    const shared = rolesIn(row.title, roles).filter((r) => postRoles.includes(r));
    const copied = copiedBy.get(i) || 0;
    const strong = copied >= 5 && shared.length > 0;
    const sameCity = Boolean(city) && city.length >= 3 && blob.includes(city);
    // Hint: zelfde functie én plaats. Bewijs: overgenomen zinnen die nergens anders staan.
    if (!strong && !(shared.length && sameCity)) return;
    const key = fold(company);
    if (seen.has(key)) return;
    seen.add(key);

    const url = row.evidenceUrl || "";
    const snippet = (desc || row.summary || "").replace(/\s+/g, " ").slice(0, 600);
    scored.push({
      m: {
        strong,
        company,
        why: strong
          ? `Zelfde tekst als de vacature van ${company} op een jobboard`
          : `${company} zoekt zelf een ${row.title}${location ? ` in ${location}` : ""}`,
        hit: {
          title: `Jobboard: ${company} zoekt zelf een ${row.title}${location ? ` (${location})` : ""}`,
          url: url || `jobboard:${row.id}`,
          description: `${strong ? "Bevat letterlijk dezelfde zinnen als de post. " : ""}${snippet}`,
          tier: url ? tierFor(url) : 3,
        },
      },
      score: copied * 3 + (sameCity ? 2 : 0) + Math.max(0, ...shared.map((r) => r.split(" ").length)),
    });
  });
  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.limit ?? 3)
    .map((s) => s.m);
}
