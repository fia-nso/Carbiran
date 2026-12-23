/// <reference types="node" />
/**
 * Validation Cellule d'un véhicule : statut 'valide' + ligne du journal
 * ravitaillements_vehicules écrits dans UNE transaction (tout ou rien).
 *
 * Test d'intégration sur la base MySQL de .env (synchronize forcé à false :
 * aucun changement de schéma). Il crée ses propres données (véhicules TEST-…,
 * une demande) et les supprime à la fin, même en cas d'échec.
 *
 * Usage : npm test
 */
import 'reflect-metadata'
import 'dotenv/config'
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { EntityManager } from 'typeorm'
import { AppDataSource } from '../config/database'
import { Demande } from '../entities/Demande'
import { DemandeVehicule } from '../entities/DemandeVehicule'
import { Ravitaillement } from '../entities/Ravitaillement'
import { User } from '../entities/User'
import { Vehicule } from '../entities/Vehicule'
import { COMMENTAIRE_VALIDATION_CELLULE, DemandeService, dateJournalDuJour } from '../services/demandeService'

const service = new DemandeService()
const TAG = `TEST-${Date.now()}`
const CENTRE_DEMANDE = 'NKTT'
const CENTRE_VEHICULE = 'KIFFA' // différent : le journal doit prendre le centre de la DEMANDE

let userId = ''
let demandeId = ''
const vehiculeIds: number[] = []

async function creerVehicule(suffixe: string): Promise<number> {
  const v = await AppDataSource.getRepository(Vehicule).save({
    vehicule: 'Véhicule de test',
    matricule: `${TAG}-${suffixe}`,
    utilisation_affectation: 'test',
    zone: 'Zone A',
    centre: CENTRE_VEHICULE,
  })
  vehiculeIds.push(v.id)
  return v.id
}

async function creerDv(vehiculeId: number, champs: Partial<DemandeVehicule>): Promise<DemandeVehicule> {
  return AppDataSource.getRepository(DemandeVehicule).save({
    demande_id: demandeId,
    vehicule_id: vehiculeId,
    statut: 'ravitaille',
    ...champs,
  })
}

const journalDe = (vehiculeId: number) =>
  AppDataSource.getRepository(Ravitaillement).find({ where: { vehicule_id: vehiculeId } })

const statutDe = async (dvId: string) =>
  (await AppDataSource.getRepository(DemandeVehicule).findOneByOrFail({ id: dvId })).statut

before(async () => {
  AppDataSource.setOptions({ synchronize: false, logging: false })
  await AppDataSource.initialize()
  const user = await AppDataSource.getRepository(User).findOne({ where: {}, select: { id: true } })
  assert.ok(user, 'au moins un utilisateur est nécessaire dans la base')
  userId = user.id
  const d = await AppDataSource.getRepository(Demande).save({
    departement: 'Zone A',
    centre: CENTRE_DEMANDE,
    statut: 'validee_station',
    created_by: userId,
  })
  demandeId = d.id
})

after(async () => {
  if (AppDataSource.isInitialized) {
    if (vehiculeIds.length > 0) {
      await AppDataSource.createQueryBuilder().delete().from(Ravitaillement)
        .where('vehicule_id IN (:...ids)', { ids: vehiculeIds }).execute()
    }
    if (demandeId) {
      await AppDataSource.getRepository(DemandeVehicule).delete({ demande_id: demandeId })
      await AppDataSource.getRepository(Demande).delete({ id: demandeId })
    }
    if (vehiculeIds.length > 0) await AppDataSource.getRepository(Vehicule).delete(vehiculeIds)
    await AppDataSource.destroy()
  }
})

describe('Validation Cellule d’un véhicule', () => {
  test('validation normale : véhicule validé et exactement une ligne au journal, bonnes valeurs', async () => {
    const vid = await creerVehicule('OK')
    const dv = await creerDv(vid, { montant: '12345.50', n_liter: '30.25', kilometrage: null })

    await service.patchDemandeVehicule(demandeId, dv.id, { statut: 'valide' }, 'Admin', userId)

    assert.equal(await statutDe(dv.id), 'valide')
    const lignes = await journalDe(vid)
    assert.equal(lignes.length, 1, 'exactement une ligne au journal')
    const [l] = lignes
    assert.equal(l!.vehicule_id, vid)
    assert.equal(Number(l!.montant_ravitaille), 12345.5)
    assert.equal(Number(l!.n_liter), 30.25)
    assert.equal(Number(l!.kilometrage), 0, 'kilométrage vide → 0, comme le front')
    assert.equal(l!.centre, CENTRE_DEMANDE, 'centre de la demande, pas celui du véhicule')
    assert.equal(l!.commentaire, COMMENTAIRE_VALIDATION_CELLULE)
    assert.equal(String(l!.date).slice(0, 10), dateJournalDuJour())

    // Re-valider un véhicule déjà 'valide' n'écrit pas de seconde ligne.
    await service.patchDemandeVehicule(demandeId, dv.id, { statut: 'valide' }, 'Admin', userId)
    assert.equal((await journalDe(vid)).length, 1, 'pas de doublon sur une re-validation')
  })

  test('échec de l’écriture du journal : rollback, le véhicule reste non validé', async () => {
    const vid = await creerVehicule('KO')
    const dv = await creerDv(vid, { montant: '5000.00', n_liter: '12.00', kilometrage: '45678.00' })

    // Panne simulée : toute écriture de Ravitaillement par un EntityManager échoue.
    const saveOriginal = EntityManager.prototype.save
    const insertOriginal = EntityManager.prototype.insert
    const panne = () => Promise.reject(new Error('panne simulée INSERT ravitaillements_vehicules'))
    EntityManager.prototype.save = function (this: EntityManager, ...args: unknown[]) {
      if (args[0] === Ravitaillement || args[0] instanceof Ravitaillement) return panne()
      return (saveOriginal as (...a: unknown[]) => unknown).apply(this, args)
    } as typeof saveOriginal
    EntityManager.prototype.insert = function (this: EntityManager, ...args: unknown[]) {
      if (args[0] === Ravitaillement) return panne()
      return (insertOriginal as (...a: unknown[]) => unknown).apply(this, args)
    } as typeof insertOriginal

    try {
      await assert.rejects(
        service.patchDemandeVehicule(demandeId, dv.id, { statut: 'valide' }, 'Admin', userId),
        (err: Error & { status?: number }) => {
          assert.equal(err.status, 500)
          assert.equal(err.message, 'Validation impossible, réessayez.')
          return true
        }
      )
    } finally {
      EntityManager.prototype.save = saveOriginal
      EntityManager.prototype.insert = insertOriginal
    }

    assert.equal(await statutDe(dv.id), 'ravitaille', 'le statut valide a été annulé')
    assert.equal((await journalDe(vid)).length, 0, 'aucune ligne au journal')

    // Une fois la panne passée, « réessayer » fonctionne.
    await service.patchDemandeVehicule(demandeId, dv.id, { statut: 'valide' }, 'Admin', userId)
    assert.equal(await statutDe(dv.id), 'valide')
    assert.equal((await journalDe(vid)).length, 1)
  })

  test('refus : aucune ligne au journal', async () => {
    const vid = await creerVehicule('REF')
    const dv = await creerDv(vid, { montant: '1000.00' })
    await service.patchDemandeVehicule(demandeId, dv.id, { statut: 'refuse' }, 'Admin', userId)
    assert.equal(await statutDe(dv.id), 'refuse')
    assert.equal((await journalDe(vid)).length, 0)
  })

  test('station : 403 pour valide / refuse / en_attente, mais saisie et ravitaille autorisés', async () => {
    const station = await AppDataSource.getRepository(User).findOne({
      where: { role: 'responsable_station', centre: CENTRE_DEMANDE },
      select: { id: true },
    })
    assert.ok(station, `un responsable_station du centre ${CENTRE_DEMANDE} est nécessaire`)

    const vid = await creerVehicule('STA')
    const dv = await creerDv(vid, { statut: 'en_attente' })

    // Saisie des valeurs + 'ravitaille' : toujours permis à la station de son centre.
    await service.patchDemandeVehicule(
      demandeId, dv.id, { statut: 'ravitaille', montant: 900, n_liter: 3, kilometrage: 1200 },
      'responsable_station', station.id
    )
    assert.equal(await statutDe(dv.id), 'ravitaille')

    for (const statut of ['valide', 'refuse', 'en_attente']) {
      await assert.rejects(
        service.patchDemandeVehicule(demandeId, dv.id, { statut }, 'responsable_station', station.id),
        (err: Error & { status?: number }) => {
          assert.equal(err.status, 403, `statut ${statut} refusé`)
          assert.match(err.message, /seule la Cellule/)
          return true
        }
      )
      assert.equal(await statutDe(dv.id), 'ravitaille', `rien n'a changé après la tentative ${statut}`)
    }
    assert.equal((await journalDe(vid)).length, 0, 'aucune ligne au journal')
  })

  test('promotion automatique vers validee_station toujours active', async () => {
    const vid = await creerVehicule('PROMO')
    const d = await AppDataSource.getRepository(Demande).save({
      departement: 'Zone A', centre: CENTRE_DEMANDE, statut: 'validee_dept', created_by: userId,
    })
    try {
      const dv = await AppDataSource.getRepository(DemandeVehicule).save({
        demande_id: d.id, vehicule_id: vid, statut: 'en_attente',
      })
      const r = await service.patchDemandeVehicule(
        d.id, dv.id, { statut: 'ravitaille', montant: 800, n_liter: 2, kilometrage: 100 }, 'Admin', userId
      )
      assert.equal(r.promoted, true)
      assert.equal(r.promotedCentre, CENTRE_DEMANDE)
      assert.equal((await AppDataSource.getRepository(Demande).findOneByOrFail({ id: d.id })).statut, 'validee_station')
      assert.equal((await journalDe(vid)).length, 0, 'la saisie station n’écrit rien au journal')
    } finally {
      await AppDataSource.getRepository(DemandeVehicule).delete({ demande_id: d.id })
      await AppDataSource.getRepository(Demande).delete({ id: d.id })
    }
  })
})
