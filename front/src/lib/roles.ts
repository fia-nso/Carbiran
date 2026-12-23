import type { User } from "@/types";
import { hasEcran } from "@/lib/ecrans";

type RoleUser = Pick<User, "role" | "circuit_role"> & Partial<Pick<User, "ecrans">> | null | undefined;

export const isCellule = (user: RoleUser) => user?.role === "Admin" || user?.role === "MENAGER";

export const isDG = (user: RoleUser) =>
  user?.role === "signataire" && user?.circuit_role === "directeur_general";

export const isDT = (user: RoleUser) =>
  user?.role === "signataire" && user?.circuit_role === "directeur_technique";

/** Direction des Moyens Généraux : lecture seule Dashboard / Véhicules / Ravitaillements. */
export const isDMG = (user: RoleUser) => user?.role === "dmg";

/** Consultent Véhicules / Ravitaillements sans rien modifier : tous sauf la Cellule (seule à écrire, côté API aussi). */
export const isReadOnlyUser = (user: RoleUser) => !!user && !isCellule(user);

/** Chef de centre (rôle technique chef_de_cours). */
export const isChefCentre = (user: RoleUser) => user?.role === "chef_de_cours";

/** Superviseur / station de ravitaillement d'un centre. */
export const isStation = (user: RoleUser) => user?.role === "responsable_station";

/** Rôles pour lesquels un centre de rattachement est obligatoire. */
export const ROLES_AVEC_CENTRE = ["chef_de_cours", "responsable_station"] as const;
export const roleExigeCentre = (role: string | null | undefined) =>
  !!role && (ROLES_AVEC_CENTRE as readonly string[]).includes(role);

/** Chef Département Audit et contrôle interne : consulte comme la DF, ne signe jamais. */
export const isAuditeur = (user: RoleUser) => user?.role === "auditeur";

/** Rôles qui ont un « Ma signature » (signent un circuit). */
export const peutEnregistrerSignature = (user: RoleUser) =>
  user?.role === "Admin" || user?.role === "MENAGER" || user?.role === "signataire" || user?.role === "chef_departement";

/**
 * Page d'accueil : Cellule → Dashboard ; sinon Demandes si l'écran est ouvert,
 * puis le premier écran ouvert ; à défaut, Changer mot de passe (toujours accessible).
 */
export const homePathFor = (user: RoleUser) => {
  if (!user) return "/login";
  if (isCellule(user)) return "/dashboard";
  if (hasEcran(user, "demandes")) return "/demandes";
  if (hasEcran(user, "dashboard")) return "/dashboard";
  if (hasEcran(user, "ravitaillements")) return "/ravitaillements";
  if (hasEcran(user, "vehicules")) return "/vehicules";
  return "/chpass";
};
