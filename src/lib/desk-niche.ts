/**
 * Vakgebied van deze deploy, voor AI-prompts en standaardlabels.
 * Hoofdproduct: IT-contracting. Klant-deploys zetten SCOUT_NICHE, bijv.
 * "finance & control (vast en interim)".
 */
export function deskNiche(): string {
  return process.env.SCOUT_NICHE?.trim() || "IT-contracting";
}

/** True als deze deploy een eigen (niet-IT) vakgebied heeft. */
export function hasCustomNiche(): boolean {
  return Boolean(process.env.SCOUT_NICHE?.trim());
}

/** Label als er geen functie herkend wordt. */
export function fallbackRoleLabel(): string {
  return hasCustomNiche() ? deskNiche() : "IT contracting";
}
