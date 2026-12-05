import RegieDesk from "./regie-desk";
import { opdrachtgeversOnly } from "@/lib/client-scope";

export const metadata = {
  title: "Bericht — Recruitment Scout",
  description: "Hiring manager, mail/tel en bericht klaarzetten. Jij verstuurt.",
};

export default async function RegiePage({
  searchParams,
}: {
  searchParams: Promise<{ id?: string; opening?: string }>;
}) {
  const params = await searchParams;
  return <RegieDesk
      initialId={params.id || null}
      initialOpening={params.opening || null}
      locked={opdrachtgeversOnly()}
    />;
}
