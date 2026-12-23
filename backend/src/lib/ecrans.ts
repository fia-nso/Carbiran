/**
 * Écrans attribuables par la page « Permissions » (Admin uniquement).
 *
 * Une case = un écran visible. Les ACTIONS (signer, valider, approuver,
 * saisie station, débloquer) restent liées au rôle. Le périmètre des données
 * (département / centre du rôle) s'applique toujours, quel que soit l'écran.
 *
 * Jamais attribuables (hors de cette liste, réservés au rôle Admin) :
 * gestion des comptes, page Permissions, journal (Logs), centres.
 *
 * Copie front : front/src/lib/ecrans.ts — garder les deux identiques.
 */
export const ECRANS = [
  'dashboard',
  'vehicules',
  'ravitaillements',
  'demandes',
  'situations',
  'rapport_conso',
] as const

export type Ecran = (typeof ECRANS)[number]

export const LIBELLES_ECRANS: Record<Ecran, string> = {
  dashboard:       'Dashboard',
  vehicules:       'Véhicules',
  ravitaillements: 'Ravitaillements',
  demandes:        'Demandes',
  situations:      'Situations et bons (aperçus, impression)',
  rapport_conso:   'Rapport de consommation',
}

export function isEcran(value: unknown): value is Ecran {
  return typeof value === 'string' && (ECRANS as readonly string[]).includes(value)
}

/** Admin et MENAGER (Cellule) voient toujours tous les écrans : non modifiable. */
export function voitToutParRole(role: string | null | undefined): boolean {
  return role === 'Admin' || role === 'MENAGER'
}

/**
 * Écrans par défaut d'un rôle = exactement ce que le rôle voyait avant la page
 * Permissions. Sert à pré-cocher un nouveau compte ; le script SQL de
 * migration applique la même table aux comptes existants.
 */
export function ecransParDefaut(role: string | null | undefined, circuitRole: string | null | undefined): Ecran[] {
  if (voitToutParRole(role)) return [...ECRANS]
  if (role === 'dmg') return ['dashboard', 'vehicules', 'ravitaillements']
  if (role === 'signataire') {
    if (circuitRole === 'directeur_general') return [...ECRANS]
    if (circuitRole === 'directeur_technique') return ['ravitaillements', 'demandes', 'situations']
    return ['demandes', 'situations']
  }
  if (role === 'auditeur' || role === 'chef_departement' || role === 'chef_de_cours') {
    return ['demandes', 'situations']
  }
  return ['demandes']
}

/** Normalise une liste reçue du client : écrans connus seulement, sans doublon, ordre canonique. */
export function normaliserEcrans(values: unknown): Ecran[] | null {
  if (!Array.isArray(values)) return null
  if (!values.every(isEcran)) return null
  const set = new Set(values as Ecran[])
  return ECRANS.filter((e) => set.has(e))
}
