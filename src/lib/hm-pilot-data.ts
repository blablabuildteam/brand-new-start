/** Sample data for the hiring-manager talent pilot — fictief, NL-klinkend. */

export type HmBrief = {
  id: string;
  role: string;
  stack: string[];
  city: string;
  kind: "zzp" | "interim";
  daysPerWeek: number;
  note: string;
};

export type HmCandidate = {
  id: string;
  name: string;
  title: string;
  city: string;
  rate: string;
  availability: string;
  stack: string[];
  match: number;
  why: string[];
  proof: string;
  last: string;
};

export const HM_BRIEFS: HmBrief[] = [
  {
    id: "java-arnhem",
    role: "Senior Java / Kotlin Developer",
    stack: ["Java", "Kotlin", "Spring", "Kafka"],
    city: "Arnhem",
    kind: "zzp",
    daysPerWeek: 4,
    note: "Hybride, 6 maanden, team binnen een uitvoeringsorgaan.",
  },
  {
    id: "controller-utrecht",
    role: "Business Controller",
    stack: ["Excel", "Power BI", "SAP", "consolidatie"],
    city: "Utrecht",
    kind: "interim",
    daysPerWeek: 5,
    note: "Vervanging tijdens reorganisatie, 4–6 maanden.",
  },
  {
    id: "plc-eindhoven",
    role: "PLC / Mechanical Engineer",
    stack: ["Siemens", "Beckhoff", "TIA Portal"],
    city: "Eindhoven",
    kind: "zzp",
    daysPerWeek: 5,
    note: "Machinebouw, project tot oplevering.",
  },
];

const POOL: Record<string, HmCandidate[]> = {
  "java-arnhem": [
    {
      id: "j1",
      name: "Sanne Veldhuis",
      title: "Java / Kotlin Engineer",
      city: "Arnhem",
      rate: "€95–105 / uur",
      availability: "Over 2 weken",
      stack: ["Java 21", "Kotlin", "Spring Boot", "Kafka"],
      match: 92,
      why: [
        "Zelfde stack en regio als je brief",
        "Recent 8 maanden bij een uitvoeringsorgaan",
        "Beschikbaar binnen jouw startdatum",
      ],
      proof: "Profiel + eerdere opdracht in Arnhem (sample)",
      last: "Alliander · event streaming",
    },
    {
      id: "j2",
      name: "Milan Hofstra",
      title: "Backend Engineer Java",
      city: "Nijmegen",
      rate: "€88–98 / uur",
      availability: "Per direct",
      stack: ["Java", "Spring", "PostgreSQL", "AWS"],
      match: 86,
      why: [
        "Sterke Java/Spring-fit",
        "Pendelt Arnhem–Nijmegen",
        "ZZP, 4 dagen mogelijk",
      ],
      proof: "Openbaar portfolio + LinkedIn-signalen (sample)",
      last: "Fintech · payment APIs",
    },
    {
      id: "j3",
      name: "Noor Akkerman",
      title: "Kotlin Platform Engineer",
      city: "Utrecht",
      rate: "€100–110 / uur",
      availability: "Over 4 weken",
      stack: ["Kotlin", "Kafka", "Kubernetes", "Java"],
      match: 81,
      why: [
        "Kafka + Kotlin zwaar aanwezig",
        "Hybride ervaring met overheidsachtige omgevingen",
        "Iets verder weg, wel bereid 2 dagen op locatie",
      ],
      proof: "Match op stack, regio iets zwakker",
      last: "Telco · streaming platform",
    },
    {
      id: "j4",
      name: "Bram te Winkel",
      title: "Full Stack Java",
      city: "Apeldoorn",
      rate: "€85–92 / uur",
      availability: "Per direct",
      stack: ["Java", "React", "Spring", "SQL"],
      match: 74,
      why: [
        "Java-fit, minder Kafka",
        "Dichtbij genoeg voor hybride",
        "Lagere rate dan de top-matches",
      ],
      proof: "Gedeeltelijke stack-match",
      last: "Retail · order platform",
    },
  ],
  "controller-utrecht": [
    {
      id: "c1",
      name: "Liesbeth Rooij",
      title: "Interim Business Controller",
      city: "Utrecht",
      rate: "€95–110 / uur",
      availability: "Per direct",
      stack: ["Power BI", "SAP FI/CO", "Excel", "consolidatie"],
      match: 94,
      why: [
        "Exacte rol + regio",
        "Meerdere interims bij mid-market productie",
        "Direct beschikbaar",
      ],
      proof: "Interim-track record (sample)",
      last: "Productiebedrijf · forecasting",
    },
    {
      id: "c2",
      name: "Jeroen Maliepaard",
      title: "Financial Controller",
      city: "Amersfoort",
      rate: "€90–100 / uur",
      availability: "Over 1 week",
      stack: ["SAP", "Power BI", "IFRS", "Excel"],
      match: 87,
      why: [
        "Control + SAP sterk",
        "Pendelt naar Utrecht",
        "Ervaring met reorganisaties",
      ],
      proof: "Sector + toolmatch",
      last: "Zorggroep · consolidatie",
    },
    {
      id: "c3",
      name: "Marieke Vos",
      title: "Business Controller Operations",
      city: "Amsterdam",
      rate: "€100–115 / uur",
      availability: "Over 3 weken",
      stack: ["Power BI", "Anaplan", "Excel"],
      match: 78,
      why: [
        "Sterke operations-control",
        "Minder SAP, wel BI",
        "Hybride vanuit Amsterdam",
      ],
      proof: "Rolmatch, stack gedeeltelijk",
      last: "Logistiek · S&OP",
    },
  ],
  "plc-eindhoven": [
    {
      id: "p1",
      name: "Rick van Loon",
      title: "PLC Engineer Siemens",
      city: "Eindhoven",
      rate: "€78–88 / uur",
      availability: "Per direct",
      stack: ["Siemens", "TIA Portal", "Profinet"],
      match: 91,
      why: [
        "Siemens/TIA diep",
        "Woont in de Brainport",
        "Machinebouw-opdrachten achter elkaar",
      ],
      proof: "Regio + stack (sample)",
      last: "Machinebouwer · verpakkingslijn",
    },
    {
      id: "p2",
      name: "Aniek Smulders",
      title: "Mechanical / PLC Engineer",
      city: "Helmond",
      rate: "€80–90 / uur",
      availability: "Over 2 weken",
      stack: ["Beckhoff", "Siemens", "SolidWorks"],
      match: 85,
      why: [
        "Beckhoff + Siemens",
        "Mechanica én PLC",
        "Korte reistijd",
      ],
      proof: "Dubbele discipline-match",
      last: "OEM · motion control",
    },
    {
      id: "p3",
      name: "Tom Gerritsen",
      title: "Industrial Automation Engineer",
      city: "Den Bosch",
      rate: "€75–85 / uur",
      availability: "Per direct",
      stack: ["Siemens", "PLC", "SCADA"],
      match: 79,
      why: [
        "Automation-breed",
        "Bereid 5 dagen op locatie",
        "Iets verder, wel Brainport-ervaring",
      ],
      proof: "Stack ok, regio gemiddeld",
      last: "Food equipment · retrofit",
    },
  ],
};

export function candidatesForBrief(briefId: string): HmCandidate[] {
  return POOL[briefId] ?? POOL["java-arnhem"]!;
}

export function draftOutreach(brief: HmBrief, c: HmCandidate): string {
  const kind = brief.kind === "zzp" ? "ZZP-opdracht" : "interim-opdracht";
  return `Hoi ${c.name.split(" ")[0]},

Ik zoek voor een ${kind} in ${brief.city}: ${brief.role}.
Stack die telt: ${brief.stack.slice(0, 3).join(", ")}. ${brief.note}

Jouw profiel lijkt te passen (${c.match}% op onze sample-match) — vooral vanwege ${c.why[0]?.toLowerCase() ?? "de overlap"}.
Zou je openstaan voor een kort gesprek deze week?

Groet`;
}
