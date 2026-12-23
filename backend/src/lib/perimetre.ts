import type { JwtPayload } from '../types/index'
import { getUserCentre } from './userCentre'

/** Départements « connus » : tout véhicule hors de cette liste relève du département « Autre ». */
const DEPARTEMENTS_CONNUS = ['zone a', 'zone b', 'rx&sys', 'fo', 'cpde', 'dc']
const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase()
const normCentre = (s: string | null | undefined) => (s ?? '').trim().toUpperCase()

/** Le département d'un véhicule = son champ `zone` (même règle que le front). */
export function vehiculeDansDepartement(zoneVehicule: string | null | undefined, departement: string): boolean {
  if (norm(departement) === 'autre') return !DEPARTEMENTS_CONNUS.includes(norm(zoneVehicule))
  return norm(zoneVehicule) === norm(departement)
}

/**
 * Périmètre des données d'un rôle, appliqué quels que soient les écrans
 * ouverts par la page Permissions : un écran ouvert ne fait jamais sortir un
 * compte de son département / centre.
 * - null : aucun périmètre (Cellule, DG, DT, DF, DMG, auditeur, Achat, viewer…).
 * - aucun : le compte ne voit rien (rôle à périmètre sans rattachement).
 */
export type Perimetre =
  | null
  | { aucun: true }
  | { aucun?: false; departement: string | null; centre: string | null }

const SANS_PERIMETRE = new Set([
  'Admin', 'MENAGER', 'dmg', 'auditeur', 'responsable_station_viewer', 'viewer',
])

export async function perimetreDonnees(user: Pick<JwtPayload, 'sub' | 'role' | 'departement' | 'circuit_role'>): Promise<Perimetre> {
  const { role } = user
  if (SANS_PERIMETRE.has(role)) return null
  if (role === 'signataire') {
    return user.circuit_role === 'directeur_commercial' ? { departement: 'DC', centre: null } : null
  }
  if (role === 'chef_departement') {
    return user.departement ? { departement: user.departement, centre: null } : { aucun: true }
  }
  if (role === 'chef_de_cours') {
    const centre = await getUserCentre(user.sub)
    return centre ? { departement: user.departement ?? null, centre } : { aucun: true }
  }
  if (role === 'responsable_station') {
    const centre = await getUserCentre(user.sub)
    return centre ? { departement: null, centre } : { aucun: true }
  }
  // Autres rôles (ex. assistant) : leur département s'il est renseigné.
  return user.departement ? { departement: user.departement, centre: null } : null
}

/** Vrai si un élément (zone = département, centre) est dans le périmètre. */
export function dansPerimetre(p: Perimetre, zone: string | null | undefined, centre: string | null | undefined): boolean {
  if (p === null) return true
  if (p.aucun) return false
  if (p.departement && !vehiculeDansDepartement(zone, p.departement)) return false
  if (p.centre && normCentre(centre) !== normCentre(p.centre)) return false
  return true
}
