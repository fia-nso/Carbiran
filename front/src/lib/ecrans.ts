/**
 * Écrans attribuables par la page « Permissions » (Admin uniquement).
 * Copie de backend/src/lib/ecrans.ts — garder les deux identiques.
 *
 * Une case = un écran visible ; les actions (signer, valider, approuver,
 * saisie station, débloquer) restent liées au rôle. Jamais attribuables :
 * gestion des comptes, Permissions, Logs, Centres (Admin seulement).
 * Le backend refuse aussi les routes d'un écran non coché (403).
 */
import type { User } from "@/types";

export const ECRANS = [
  "dashboard",
  "vehicules",
  "ravitaillements",
  "demandes",
  "situations",
  "rapport_conso",
] as const;

export type Ecran = (typeof ECRANS)[number];

export const LIBELLES_ECRANS: Record<Ecran, string> = {
  dashboard:       "Dashboard",
  vehicules:       "Véhicules",
  ravitaillements: "Ravitaillements",
  demandes:        "Demandes",
  situations:      "Situations et bons (aperçus, impression)",
  rapport_conso:   "Rapport de consommation",
};

/** Admin et MENAGER voient toujours tout (non modifiable). */
export const voitToutParRole = (role: string | null | undefined) => role === "Admin" || role === "MENAGER";

/** Écrans pré-cochés pour un rôle = ce que le rôle voyait avant la page Permissions. */
export function ecransParDefaut(role: string | null | undefined, circuitRole: string | null | undefined): Ecran[] {
  if (voitToutParRole(role)) return [...ECRANS];
  if (role === "dmg") return ["dashboard", "vehicules", "ravitaillements"];
  if (role === "signataire") {
    if (circuitRole === "directeur_general") return [...ECRANS];
    if (circuitRole === "directeur_technique") return ["ravitaillements", "demandes", "situations"];
    return ["demandes", "situations"];
  }
  if (role === "auditeur" || role === "chef_departement" || role === "chef_de_cours") {
    return ["demandes", "situations"];
  }
  return ["demandes"];
}

type EcranUser = Pick<User, "role" | "ecrans"> | null | undefined;

export function hasEcran(user: EcranUser, ecran: Ecran): boolean {
  if (!user) return false;
  if (voitToutParRole(user.role)) return true;
  return (user.ecrans ?? []).includes(ecran);
}
