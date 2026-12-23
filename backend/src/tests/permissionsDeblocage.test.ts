/// <reference types="node" />
/**
 * Page Permissions (écrans), motif de déblocage, compte auditeur.
 *
 * Test d'intégration sur la base MySQL de .env, APRÈS le script
 * sql/migration_2026-12_deblocages_permissions.sql (synchronize forcé à false :
 * aucun changement de schéma). Il crée ses propres données (véhicule TEST-…,
 * une demande) et les supprime à la fin, même en cas d'échec.
 *
 * Usage : npm test
 */
import 'reflect-metadata'
import 'dotenv/config'
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import type { Request, Response } from 'express'
import { EntityManager } from 'typeorm'
import { AppDataSource } from '../config/database'
import { ActivityLog } from '../entities/ActivityLog'
import { DeblocageSignature } from '../entities/DeblocageSignature'
import { Demande } from '../entities/Demande'
import { DemandeVehicule } from '../entities/DemandeVehicule'
import { Signature } from '../entities/Signature'
import { User } from '../entities/User'
import { UserEcran } from '../entities/UserEcran'
import { Vehicule } from '../entities/Vehicule'
import { ECRANS, ecransParDefaut, normaliserEcrans } from '../lib/ecrans'
import type { Ecran } from '../lib/ecrans'
import { dansPerimetre, perimetreDonnees } from '../lib/perimetre'
import { requireEcran } from '../middleware/auth'
import { DemandeService } from '../services/demandeService'
import { MOTIF_PAR_DEFAUT, ligneDeblocage, listerDeblocages, resoudreMotif } from '../services/deblocageService'
import { SignatureService } from '../services/signatureService'
import type { JwtPayload } from '../types/index'

const signatureService = new SignatureService()
const demandeService = new DemandeService()
const TAG = `TEST-${Date.now()}`

let demandeId = ''
let dvId = ''
let vehiculeId = 0

const jwtDe = (u: User): JwtPayload => ({
  sub: u.id,
  email: u.email,
  role: u.role as JwtPayload['role'],
  departement: u.departement,
  circuit_role: u.circuit_role,
  centre: u.centre,
})

async function userParEmail(email: string): Promise<User> {
  const u = await AppDataSource.getRepository(User).findOne({ where: { email } })
  assert.ok(u, `utilisateur ${email} attendu dans la base`)
  return u
}

/** Ancienne règle (front avant la page Permissions) : écrans visibles par rôle. */
function ecransAvant(role: string, circuitRole: string | null): Ecran[] {
  const isCellule = role === 'Admin' || role === 'MENAGER'
  const isSignataire = role === 'signataire'
  const isDG = isSignataire && circuitRole === 'directeur_general'
  const isDT = isSignataire && circuitRole === 'directeur_technique'
  const isDMG = role === 'dmg'
  const voit: Record<Ecran, boolean> = {
    dashboard:       isCellule || isDG || isDMG,
    vehicules:       isCellule || isDG || isDMG,
    ravitaillements: isCellule || isDG || isDMG || isDT,
    demandes:        !isDMG,
    situations:      role === 'chef_departement' || isSignataire || isCellule || role === 'chef_de_cours',
    rapport_conso:   isCellule || isDG,
  }
  return ECRANS.filter((e) => voit[e])
}

function fauxRes() {
  const etat: { status: number; body: unknown } = { status: 200, body: null }
  const res = {
    status(code: number) { etat.status = code; return res },
    json(body: unknown) { etat.body = body; return res },
  }
  return { res: res as unknown as Response, etat }
}

async function passe(ecrans: Ecran[], user: JwtPayload): Promise<number> {
  const { res, etat } = fauxRes()
  let suivant = false
  await requireEcran(...ecrans)({ user } as Request, res, () => { suivant = true })
  return suivant ? 200 : etat.status
}

before(async () => {
  AppDataSource.setOptions({ synchronize: false, logging: false })
  await AppDataSource.initialize()

  const chefDept = await userParEmail('med_lemine@rimatel.mr')
  const v = await AppDataSource.getRepository(Vehicule).save({
    vehicule: 'Véhicule de test', matricule: `${TAG}-1`, utilisation_affectation: 'test', zone: 'Zone A', centre: 'NKTT',
  })
  vehiculeId = v.id
  const d = await AppDataSource.getRepository(Demande).save({
    departement: 'Zone A', centre: 'NKTT', statut: 'validee_cellule', situation_soumise: true, created_by: chefDept.id,
  })
  demandeId = d.id
  const dv = await AppDataSource.getRepository(DemandeVehicule).save({
    demande_id: demandeId, vehicule_id: vehiculeId, statut: 'valide', montant: '1000', n_liter: '10', kilometrage: '100',
  })
  dvId = dv.id
  // Le chef de département a signé ses deux circuits : la case DT est attendue.
  await AppDataSource.getRepository(Signature).save(
    (['situation', 'bons'] as const).map((circuit) => ({
      demande_id: demandeId, role: 'chef_departement', user_id: chefDept.id, signature_url: null, ordre: 1, circuit,
    }))
  )
})

after(async () => {
  if (!AppDataSource.isInitialized) return
  if (demandeId) {
    await AppDataSource.getRepository(DeblocageSignature).delete({ demande_id: demandeId })
    await AppDataSource.getRepository(ActivityLog).delete({ target_id: demandeId })
    await AppDataSource.getRepository(Signature).delete({ demande_id: demandeId })
    await AppDataSource.getRepository(DemandeVehicule).delete({ demande_id: demandeId })
    await AppDataSource.getRepository(Demande).delete({ id: demandeId })
  }
  if (vehiculeId) await AppDataSource.getRepository(Vehicule).delete({ id: vehiculeId })
  await AppDataSource.destroy()
})

describe('écrans par défaut (page Permissions)', () => {
  const roles: Array<[string, string | null]> = [
    ['Admin', null], ['MENAGER', null], ['dmg', null], ['viewer', null], ['assistant', null],
    ['chef_departement', null], ['chef_de_cours', null], ['responsable_station', null],
    ['responsable_station_viewer', null], ['signataire', 'directeur_general'], ['signataire', 'directeur_technique'],
    ['signataire', 'directrice_financiere'], ['signataire', 'directeur_commercial'], ['signataire', null],
  ]
  for (const [role, circuit] of roles) {
    test(`${role}${circuit ? ` / ${circuit}` : ''} : exactement les écrans d'avant`, () => {
      assert.deepEqual(ecransParDefaut(role, circuit), ecransAvant(role, circuit))
    })
  }

  test('auditeur : mêmes écrans que la DF', () => {
    assert.deepEqual(ecransParDefaut('auditeur', null), ecransParDefaut('signataire', 'directrice_financiere'))
  })

  test('le script SQL a donné à chaque compte les écrans de son rôle (aucun gain, aucune perte)', async () => {
    const users = await AppDataSource.getRepository(User).find()
    const rows = await AppDataSource.getRepository(UserEcran).find()
    for (const u of users) {
      const stockes = ECRANS.filter((e) => rows.some((r) => r.user_id === u.id && r.ecran === e))
      const attendus = u.role === 'Admin' || u.role === 'MENAGER' ? [] : ecransParDefaut(u.role, u.circuit_role)
      assert.deepEqual(stockes, attendus, `écrans de ${u.email}`)
    }
  })

  test("users / permissions / logs / centres ne sont jamais attribuables", () => {
    assert.equal(normaliserEcrans(['demandes', 'users']), null)
    assert.equal(normaliserEcrans(['permissions']), null)
    assert.equal(normaliserEcrans(['logs']), null)
    assert.equal(normaliserEcrans(['centres']), null)
    assert.deepEqual(normaliserEcrans(['situations', 'demandes', 'demandes']), ['demandes', 'situations'])
  })
})

describe('requireEcran : 403 côté serveur', () => {
  test('DMG : Dashboard oui, Demandes non', async () => {
    const dmg = jwtDe(await userParEmail('dmg@rimatel.mr'))
    assert.equal(await passe(['dashboard'], dmg), 200)
    assert.equal(await passe(['demandes'], dmg), 403)
  })
  test('DG : Rapport de consommation oui ; DF : non', async () => {
    assert.equal(await passe(['rapport_conso'], jwtDe(await userParEmail('dg@rimatel.mr'))), 200)
    assert.equal(await passe(['rapport_conso'], jwtDe(await userParEmail('maryem@rimatel.mr'))), 403)
  })
  test('Admin passe toujours, même sans aucune ligne', async () => {
    assert.equal(await passe(['vehicules'], jwtDe(await userParEmail('admin@rimatel.mr'))), 200)
  })
  test('auditeur : Demandes et Situations, rien d\'autre', async () => {
    const audit = jwtDe(await userParEmail('audit@rimatel.mr'))
    assert.equal(await passe(['demandes'], audit), 200)
    assert.equal(await passe(['situations'], audit), 200)
    assert.equal(await passe(['vehicules', 'ravitaillements', 'dashboard', 'rapport_conso'], audit), 403)
  })
})

describe('périmètre des données (inchangé par les écrans)', () => {
  test('chef de département : seulement son département', async () => {
    const p = await perimetreDonnees(jwtDe(await userParEmail('med_lemine@rimatel.mr')))
    assert.equal(dansPerimetre(p, 'Zone A', 'NKTT'), true)
    assert.equal(dansPerimetre(p, 'Zone B', 'KIFFA'), false)
  })
  test('chef de centre : seulement son centre', async () => {
    const p = await perimetreDonnees(jwtDe(await userParEmail('chef.rosso@rimatel.mr')))
    assert.equal(dansPerimetre(p, 'Zone A', 'ROSSO'), true)
    assert.equal(dansPerimetre(p, 'Zone A', 'NKTT'), false)
  })
  test('DG, DF, auditeur, DMG : aucun périmètre', async () => {
    for (const email of ['dg@rimatel.mr', 'maryem@rimatel.mr', 'audit@rimatel.mr', 'dmg@rimatel.mr']) {
      assert.equal(await perimetreDonnees(jwtDe(await userParEmail(email))), null, email)
    }
  })
})

describe('motif du déblocage', () => {
  test('motif par défaut construit par le serveur selon qui débloque', () => {
    assert.equal(
      resoudreMotif('DG', 'DEFAUT', 'ignoré'),
      "Déblocage exceptionnel par le DG après 17h30 pour indisponibilité d'un acteur du circuit de validation."
    )
    assert.equal(
      resoudreMotif('CELLULE', 'DEFAUT', undefined),
      "Déblocage exceptionnel par la Cellule CSÉ après 17h30 pour indisponibilité d'un acteur du circuit de validation."
    )
  })
  test('« Autre » : texte obligatoire, 500 caractères au plus', () => {
    assert.equal(resoudreMotif('DG', 'AUTRE', '  en mission  '), 'en mission')
    assert.throws(() => resoudreMotif('DG', 'AUTRE', '   '), (e: any) => e.status === 400)
    assert.throws(() => resoudreMotif('DG', 'AUTRE', 'x'.repeat(501)), (e: any) => e.status === 400)
    assert.throws(() => resoudreMotif('DG', 'N_IMPORTE', 'x'), (e: any) => e.status === 400)
  })
  test('ligne affichée : date et heure de Nouakchott', () => {
    const ligne = ligneDeblocage(
      { role_debloque: 'directeur_technique', qualite: 'DG', motif: 'Motif.', created_at: new Date('2026-12-23T18:05:00Z') },
      'Zone A'
    )
    assert.equal(ligne, 'Signature du Directeur Technique débloquée par le DG le 23/12/2026 à 18h05 – Motif.')
  })
})

describe('déblocage : trace par document, dans la même transaction', () => {
  test('échec de l\'écriture du déblocage : rollback, ni signature ni journal', async () => {
    const dg = jwtDe(await userParEmail('dg@rimatel.mr'))
    const saveOriginal = EntityManager.prototype.save
    EntityManager.prototype.save = function (this: EntityManager, ...args: unknown[]) {
      if (args[0] === DeblocageSignature || args[0] instanceof DeblocageSignature) {
        return Promise.reject(new Error('panne simulée INSERT deblocages_signature'))
      }
      return (saveOriginal as (...a: unknown[]) => unknown).apply(this, args)
    } as typeof saveOriginal
    try {
      await assert.rejects(
        signatureService.debloquerSignature(demandeId, 'directeur_technique', { motif_type: 'DEFAUT' }, dg),
        /panne simulée/
      )
    } finally {
      EntityManager.prototype.save = saveOriginal
    }
    assert.equal(await AppDataSource.getRepository(Signature).count({ where: { demande_id: demandeId, role: 'directeur_technique' } }), 0)
    assert.equal(await AppDataSource.getRepository(ActivityLog).count({ where: { target_id: demandeId, action: 'DEBLOCAGE' } }), 0)
    assert.equal(await AppDataSource.getRepository(DeblocageSignature).count({ where: { demande_id: demandeId } }), 0)
  })

  test('DG débloque le DT (motif par défaut) : signature + journal + déblocage', async () => {
    const dg = jwtDe(await userParEmail('dg@rimatel.mr'))
    const res = await signatureService.debloquerSignature(demandeId, 'directeur_technique', { motif_type: 'DEFAUT' }, dg)
    assert.deepEqual(res.deblocage.circuits, ['situation'])
    assert.equal(res.deblocage.motif, MOTIF_PAR_DEFAUT.DG)

    const rows = await AppDataSource.getRepository(DeblocageSignature).find({ where: { demande_id: demandeId } })
    assert.equal(rows.length, 1)
    const log = await AppDataSource.getRepository(ActivityLog).findOneByOrFail({ id: rows[0]!.source_log_id! })
    assert.equal(log.action, 'DEBLOCAGE')
    assert.ok((log.description ?? '').length <= 255, 'description du journal ≤ 255')

    const situation = await listerDeblocages(demandeId, 'situation')
    assert.equal(situation.length, 1)
    assert.match(situation[0]!.texte, /^Signature du Directeur Technique débloquée par le DG le \d{2}\/12\/2026 à \d{2}h\d{2} – Déblocage exceptionnel par le DG/)
    assert.equal((await listerDeblocages(demandeId, 'bons')).length, 0)
    const bon = await demandeService.getBon(dvId)
    assert.deepEqual(bon?.deblocages, [], 'le DT ne signe pas les bons')
  })

  test('refus (case déjà signée, pas encore attendue) : rien n\'est écrit', async () => {
    const dg = jwtDe(await userParEmail('dg@rimatel.mr'))
    const admin = jwtDe(await userParEmail('admin@rimatel.mr'))
    await assert.rejects(
      signatureService.debloquerSignature(demandeId, 'directeur_technique', { motif_type: 'DEFAUT' }, dg),
      (e: any) => e.status === 409
    )
    // Le DG n'est pas encore attendu (chef cellule avant lui).
    await assert.rejects(
      signatureService.debloquerSignature(demandeId, 'directeur_general', { motif_type: 'AUTRE', motif: 'test' }, admin),
      (e: any) => e.status === 409
    )
    await assert.rejects(
      signatureService.debloquerSignature(demandeId, 'chef_cellule', { motif_type: 'AUTRE', motif: ' ' }, dg),
      (e: any) => e.status === 400
    )
    assert.equal(await AppDataSource.getRepository(DeblocageSignature).count({ where: { demande_id: demandeId } }), 1)
  })
})

describe('auditeur', () => {
  test('voit exactement les demandes de la DF', async () => {
    const audit = await userParEmail('audit@rimatel.mr')
    const df = await userParEmail('maryem@rimatel.mr')
    const idsAudit = (await demandeService.findAll('auditeur', audit.id, null, null)).map((d) => d.id).sort()
    const idsDf = (await demandeService.findAll('signataire', df.id, df.departement, df.circuit_role)).map((d) => d.id).sort()
    assert.deepEqual(idsAudit, idsDf)
    assert.ok(idsAudit.includes(demandeId))
  })
  test('ne signe jamais, ne débloque jamais', async () => {
    const audit = jwtDe(await userParEmail('audit@rimatel.mr'))
    await assert.rejects(signatureService.signerDocuments(demandeId, audit), (e: any) => e.status === 403)
    await assert.rejects(
      signatureService.debloquerSignature(demandeId, 'chef_cellule', { motif_type: 'DEFAUT' }, audit),
      (e: any) => e.status === 403
    )
  })
})
