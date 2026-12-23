import { In } from 'typeorm'
import type { EntityManager } from 'typeorm'
import { AppDataSource } from '../config/database'
import { UserEcran } from '../entities/UserEcran'
import { ActivityLog } from '../entities/ActivityLog'
import { ECRANS, LIBELLES_ECRANS, voitToutParRole } from '../lib/ecrans'
import type { Ecran } from '../lib/ecrans'

/** Écrans d'un compte, lus en base (jamais dans le jeton : un retrait s'applique immédiatement). */
export async function getEcrans(userId: string, role: string | null | undefined): Promise<Ecran[]> {
  if (voitToutParRole(role)) return [...ECRANS]
  const rows = await AppDataSource.getRepository(UserEcran).find({ where: { user_id: userId } })
  const set = new Set(rows.map((r) => r.ecran))
  return ECRANS.filter((e) => set.has(e))
}

/** Vrai si le compte a au moins un des écrans donnés. */
export async function aUnEcran(userId: string, role: string | null | undefined, ecrans: readonly Ecran[]): Promise<boolean> {
  if (voitToutParRole(role)) return true
  if (ecrans.length === 0) return false
  const n = await AppDataSource.getRepository(UserEcran).count({
    where: { user_id: userId, ecran: In([...ecrans]) },
  })
  return n > 0
}

/**
 * Remplace les écrans d'un compte et journalise le changement (qui, quand,
 * quel compte, écrans ajoutés / retirés). Aucun journal si rien ne change.
 * Admin / MENAGER : aucune ligne n'est stockée (ils voient tout).
 */
export async function remplacerEcrans(
  em: EntityManager,
  cible: { id: string; email: string; role: string },
  ecrans: Ecran[],
  auteur: { sub: string; email: string },
  contexte: 'creation' | 'modification'
): Promise<void> {
  const avantRows = await em.find(UserEcran, { where: { user_id: cible.id } })
  const avant = ECRANS.filter((e) => avantRows.some((r) => r.ecran === e))
  const apres = voitToutParRole(cible.role) ? [] : ECRANS.filter((e) => ecrans.includes(e))

  const ajoutes = apres.filter((e) => !avant.includes(e))
  const retires = avant.filter((e) => !apres.includes(e))
  if (ajoutes.length === 0 && retires.length === 0) return

  if (retires.length > 0) {
    await em.delete(UserEcran, { user_id: cible.id, ecran: In(retires) })
  }
  if (ajoutes.length > 0) {
    await em.insert(UserEcran, ajoutes.map((ecran) => ({ user_id: cible.id, ecran })))
  }

  const liste = (es: Ecran[]) => (es.length ? es.map((e) => LIBELLES_ECRANS[e]).join(', ') : 'aucun')
  // description : varchar(255) — le détail exact est dans before_data / after_data / metadata.
  const tronquer = (t: string) => (t.length <= 255 ? t : t.slice(0, 254) + '…')
  await em.save(
    em.create(ActivityLog, {
      user_id: auteur.sub,
      user_email: auteur.email,
      module: 'users',
      action: 'PERMISSIONS',
      target_table: 'users',
      target_id: cible.id,
      description: tronquer(
        `Permissions de ${cible.email} (${contexte === 'creation' ? 'création du compte' : 'modification'}) — ` +
        `ajoutés : ${liste(ajoutes)} ; retirés : ${liste(retires)}`
      ),
      before_data: { ecrans: avant },
      after_data: { ecrans: apres },
      metadata: { compte: { id: cible.id, email: cible.email, role: cible.role }, ecrans_ajoutes: ajoutes, ecrans_retires: retires },
    })
  )
}
