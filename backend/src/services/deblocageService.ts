import { AppDataSource } from '../config/database'
import { DeblocageSignature } from '../entities/DeblocageSignature'
import { Demande } from '../entities/Demande'
import type { QualiteDeblocage } from '../lib/signatureCircuit'

function httpError(status: number, message: string) {
  return Object.assign(new Error(message), { status })
}

/** Motif proposé par défaut selon qui débloque (l'heure 17h30 n'est que du texte). */
export const MOTIF_PAR_DEFAUT: Record<QualiteDeblocage, string> = {
  DG:
    "Déblocage exceptionnel par le DG après 17h30 pour indisponibilité d'un acteur du circuit de validation.",
  CELLULE:
    "Déblocage exceptionnel par la Cellule CSÉ après 17h30 pour indisponibilité d'un acteur du circuit de validation.",
}

export const MOTIF_MAX = 500

/**
 * Motif final d'un déblocage. Le texte par défaut est construit ICI (le client
 * n'envoie que le choix) ; « Autre » exige un texte libre.
 * Compatibilité : sans motif_type, un `motif` texte est traité comme « Autre ».
 */
export function resoudreMotif(qualite: QualiteDeblocage, motifType: unknown, motifLibre: unknown): string {
  const type = motifType === undefined || motifType === null ? 'AUTRE' : motifType
  if (type === 'DEFAUT') return MOTIF_PAR_DEFAUT[qualite]
  if (type !== 'AUTRE') throw httpError(400, 'Choix de motif invalide.')
  const motif = typeof motifLibre === 'string' ? motifLibre.trim() : ''
  if (!motif) throw httpError(400, 'Précisez le motif du déblocage.')
  if (motif.length > MOTIF_MAX) throw httpError(400, `Le motif ne doit pas dépasser ${MOTIF_MAX} caractères.`)
  return motif
}

/** « le DG » / « la Cellule CSÉ » */
export function auteurDeblocage(qualite: string): string {
  return qualite === 'DG' ? 'le DG' : 'la Cellule CSÉ'
}

/** « du Directeur Technique », « du Chef Département Zone A »… */
export function caseAvecArticle(role: string, departement: string | null | undefined): string {
  switch (role) {
    case 'chef_departement':      return departement ? `du Chef Département ${departement}` : 'du Chef Département'
    case 'directeur_commercial':  return 'du Directeur Commercial'
    case 'directeur_technique':   return 'du Directeur Technique'
    case 'chef_cellule':          return 'du Chef Cellule CSÉ'
    case 'directeur_general':     return 'du Directeur Général'
    case 'directrice_financiere': return 'de la Directrice Financière'
    default:                      return `de « ${role} »`
  }
}

/** Date et heure à Nouakchott : { date: '23/12/2026', heure: '18h05' }. */
export function dateHeureNouakchott(d: Date): { date: string; heure: string } {
  const parts = new Intl.DateTimeFormat('fr-FR', {
    timeZone: 'Africa/Nouakchott',
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(d)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return { date: `${get('day')}/${get('month')}/${get('year')}`, heure: `${get('hour')}h${get('minute')}` }
}

/** « la situation des dépenses et les bons de carburant (département Zone A) » */
export function documentsDeblocage(circuits: readonly string[], departement: string | null | undefined): string {
  const docs = circuits.includes('situation') && circuits.includes('bons')
    ? 'la situation des dépenses et les bons de carburant'
    : circuits.includes('bons') ? 'les bons de carburant' : 'la situation des dépenses'
  return departement ? `${docs} (département ${departement})` : docs
}

/** Ligne affichée en tête de la situation / des bons. */
export function ligneDeblocage(
  d: Pick<DeblocageSignature, 'role_debloque' | 'qualite' | 'motif' | 'created_at'>,
  departement: string | null | undefined
): string {
  const { date, heure } = dateHeureNouakchott(new Date(d.created_at))
  return `Signature ${caseAvecArticle(d.role_debloque, departement)} débloquée par ${auteurDeblocage(d.qualite)} ` +
    `le ${date} à ${heure} – ${d.motif}`
}

export interface DeblocageAffiche {
  id: string
  role_debloque: string
  qualite: string
  circuits: string[]
  motif: string
  created_at: Date
  texte: string
}

/** Déblocages d'une demande, du plus ancien au plus récent ; `circuit` filtre ceux qui portent sur ce document. */
export async function listerDeblocages(demandeId: string, circuit?: 'situation' | 'bons'): Promise<DeblocageAffiche[]> {
  const [rows, demande] = await Promise.all([
    AppDataSource.getRepository(DeblocageSignature).find({
      where: { demande_id: demandeId },
      order: { created_at: 'ASC' },
    }),
    AppDataSource.getRepository(Demande).findOne({ where: { id: demandeId }, select: { id: true, departement: true } }),
  ])
  return rows
    .filter((d) => !circuit || (d.circuits ?? []).includes(circuit))
    .map((d) => ({
      id: d.id,
      role_debloque: d.role_debloque,
      qualite: d.qualite,
      circuits: d.circuits ?? [],
      motif: d.motif,
      created_at: d.created_at,
      texte: ligneDeblocage(d, demande?.departement),
    }))
}
