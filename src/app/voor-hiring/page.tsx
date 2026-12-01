import type { Metadata } from "next";
import HmPilot from "./hm-pilot";

export const metadata: Metadata = {
  title: "Voor hiring managers — Recruitment Scout",
  description:
    "Pilot: Scout zoekt interim- en ZZP-kandidaten voor hiring managers. Apart van de bureau-desk.",
  robots: { index: false, follow: false },
};

export default function VoorHiringPage() {
  return <HmPilot />;
}
