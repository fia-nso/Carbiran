import { In } from 'typeorm'
import { AppDataSource } from '../config/database'
import { Signature } from '../entities/Signature'
import { SignatureUtilisateur } from '../entities/SignatureUtilisateur'
import { Demande } from '../entities/Demande'
import { DemandeVehicule } from '../entities/DemandeVehicule'
import { User } from '../entities/User'
import { ActivityLog } from '../entities/ActivityLog'
import { DeblocageSignature } from '../entities/DeblocageSignature'
import { resoudreMotif } from './deblocageService'
import type { EntityManager } from 'typeorm'
import {
  CircuitName,
  getEtatSignature,
  getOrdre,
  getQualiteDeblocage,
  getRolesPouvantSigner,
  isRoleInCircuits,
  peutDebloquerRole,
  peutSigner,
  resolveCircuitRole,
} from '../lib/signatureCircuit'
import type { JwtPayload } from '../types/index'

export interface RoleANotifier {
  role: string
  manquants: CircuitName[]
}

/** Compte dont la signature est posée lors du déblocage de la case Chef Cellule CSÉ. */
const EMAIL_CHEF_CELLULE = 'admin@rimatel.mr'

const LIBELLES_ROLES: Record<string, string> = {
  chef_departement:      'Chef Département',
  directeur_commercial:  'Directeur Commercial',
  directeur_technique:   'Directeur Technique',
  chef_cellule:          'Chef Cellule CSÉ',
  directeur_general:     'Directeur Général',
  directrice_financiere: 'Directrice Financière',
}

function libelleRole(role: string): string {
  return LIBELLES_ROLES[role] ?? role
}

function tronquer(texte: string, max: number): string {
  return texte.length <= max ? texte : texte.slice(0, max - 1) + '…'
}

function httpError(status: number, message: string) {
  return Object.assign(new Error(message), { status })
}

function sigRepo() {
  return AppDataSource.getRepository(Signature)
}

function suRepo() {
  return AppDataSource.getRepository(SignatureUtilisateur)
}

export class SignatureService {
  async findByDemandeId(demandeId: string) {
    const sigs = await sigRepo().find({
      where: { demande_id: demandeId },
      order: { circuit: 'ASC', ordre: 'ASC' },
    })

    if (sigs.length === 0) return sigs

    const userIds = [...new Set(sigs.map((s) => s.user_id).filter((id): id is string => id !== null))]
    if (userIds.length > 0) {
      const sus = await suRepo().find({ where: { user_id: In(userIds) }, select: { user_id: true, signature_url: true } })
      const latestMap: Record<string, string> = {}
      for (const su of sus) latestMap[su.user_id] = su.signature_url
      for (const s of sigs) {
        if (s.user_id && latestMap[s.user_id]) s.signature_url = latestMap[s.user_id]
      }
    }

    return sigs
  }

  async findUtilisateurByUserId(userId: string) {
    return suRepo().findOne({ where: { user_id: userId } })
  }

  async findUserSignatureUrl(userId: string): Promise<string | null> {
    const su = await suRepo().findOne({ where: { user_id: userId }, select: { signature_url: true } })
    return su?.signature_url ?? null
  }

  /**
   * Enregistre, en une seule transaction, toutes les signatures qui manquent à
   * l'acteur. Le verrou sur la demande sérialise les signataires concurrents.
   */
  async signerDocuments(demandeId: string, user: JwtPayload) {
    const role = resolveCircuitRole(user.role, user.circuit_role)
    if (!role) throw httpError(403, "Vous n'êtes pas signataire de ce circuit.")

    const signatureUrl = await this.findUserSignatureUrl(user.sub)
    if (!signatureUrl) throw httpError(400, "Vous devez d'abord enregistrer votre signature.")

    return AppDataSource.manager.transaction(async (em) => {
      const demande = await em.findOne(Demande, {
        where: { id: demandeId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!demande) throw httpError(404, 'Demande introuvable')
      if (demande.statut === 'annulee') throw httpError(409, 'Cette demande est annulée.')
      if (!demande.situation_soumise) throw httpError(409, "La situation n'a pas encore été soumise.")

      const { departement } = demande
      if (!isRoleInCircuits(departement, role)) {
        throw httpError(403, "Vous n'êtes pas signataire de ce circuit.")
      }
      if (role === 'chef_departement' && user.departement !== departement) {
        throw httpError(403, "Cette demande n'appartient pas à votre département.")
      }

      const vehiculesValides = await em.count(DemandeVehicule, {
        where: { demande_id: demandeId, statut: 'valide' },
      })
      if (vehiculesValides === 0) throw httpError(409, 'Aucun véhicule validé sur cette demande.')

      const existantes = await em.find(Signature, { where: { demande_id: demandeId } })
      const etat = getEtatSignature(existantes, departement, role)

      if (etat.manquants.length === 0) {
        return { signatures: [] as Signature[], departement, aNotifier: [] as RoleANotifier[] }
      }
      if (!peutSigner(etat)) {
        throw httpError(409, `Ce n'est pas encore votre tour. En attente de : ${etat.attenteDe.join(', ')}.`)
      }

      const signatures = await em.save(
        etat.manquants.map((circuit) =>
          em.create(Signature, {
            demande_id: demandeId,
            role,
            user_id: user.sub,
            signature_url: signatureUrl,
            ordre: getOrdre(circuit, departement, role),
            circuit,
          })
        )
      )

      const avant = getRolesPouvantSigner(existantes, departement)
      const toutes = [...existantes, ...signatures]
      const aNotifier: RoleANotifier[] = [...getRolesPouvantSigner(toutes, departement)]
        .filter((r) => !avant.has(r))
        .map((r) => ({ role: r, manquants: getEtatSignature(toutes, departement, r).manquants }))

      return { signatures, departement, aNotifier }
    })
  }

  /**
   * Débloque la case d'un signataire absent : pose, en une transaction, SA
   * signature enregistrée (signature normale, à son nom) sur chacun de ses
   * circuits manquants, et journalise l'action (qui, quand, quelle case,
   * quels circuits, motif). N'est permis que pour le prochain signataire attendu.
   */
  async debloquerSignature(
    demandeId: string,
    roleCible: string,
    choixMotif: { motif_type?: unknown; motif?: unknown },
    user: JwtPayload
  ) {
    const qualite = getQualiteDeblocage(user.role, user.circuit_role)
    if (!qualite) throw httpError(403, "Vous n'êtes pas autorisé à débloquer une signature.")

    // Motif par défaut (DG / Cellule) construit par le serveur, ou « Autre » avec texte obligatoire.
    const motif = resoudreMotif(qualite, choixMotif.motif_type, choixMotif.motif)

    if (!peutDebloquerRole(qualite, roleCible)) {
      throw httpError(403, `Vous ne pouvez pas débloquer la case « ${libelleRole(roleCible)} ».`)
    }

    return AppDataSource.manager.transaction(async (em) => {
      const demande = await em.findOne(Demande, {
        where: { id: demandeId },
        lock: { mode: 'pessimistic_write' },
      })
      if (!demande) throw httpError(404, 'Demande introuvable')
      if (demande.statut === 'annulee') throw httpError(409, 'Cette demande est annulée.')
      if (!demande.situation_soumise) throw httpError(409, "La situation n'a pas encore été soumise.")

      const { departement } = demande
      if (!isRoleInCircuits(departement, roleCible)) {
        throw httpError(409, `La case « ${libelleRole(roleCible)} » ne fait pas partie du circuit de ce département.`)
      }

      const vehiculesValides = await em.count(DemandeVehicule, {
        where: { demande_id: demandeId, statut: 'valide' },
      })
      if (vehiculesValides === 0) throw httpError(409, 'Aucun véhicule validé sur cette demande.')

      const existantes = await em.find(Signature, { where: { demande_id: demandeId } })
      const etat = getEtatSignature(existantes, departement, roleCible)
      if (etat.manquants.length === 0) {
        throw httpError(409, `La case « ${libelleRole(roleCible)} » est déjà signée.`)
      }
      if (!peutSigner(etat)) {
        throw httpError(
          409,
          `La case « ${libelleRole(roleCible)} » n'est pas encore attendue. En attente de : ${etat.attenteDe.map(libelleRole).join(', ')}.`
        )
      }

      const absent = await this.trouverSignataireAbsent(em, roleCible, departement)

      const signatures = await em.save(
        etat.manquants.map((circuit) =>
          em.create(Signature, {
            demande_id: demandeId,
            role: roleCible,
            user_id: absent.id,
            signature_url: absent.signatureUrl,
            ordre: getOrdre(circuit, departement, roleCible),
            circuit,
          })
        )
      )

      const log = await em.save(
        em.create(ActivityLog, {
          user_id: user.sub,
          user_email: user.email,
          module: 'signatures',
          action: 'DEBLOCAGE',
          target_table: 'signatures_situation',
          target_id: demandeId,
          // description : varchar(255) ; le motif complet est dans metadata et deblocages_signature.
          description: tronquer(
            `Déblocage de la case « ${libelleRole(roleCible)} » (${etat.manquants.join(' + ')}) ` +
            `par ${qualite === 'DG' ? 'le DG' : 'la Cellule CSÉ'} — signature de ${absent.email} posée en son absence. ` +
            `Motif : ${motif}`,
            255
          ),
          before_data: null,
          after_data: null,
          metadata: {
            demande_id: demandeId,
            departement,
            qualite,
            debloque_par: { id: user.sub, email: user.email },
            role_debloque: roleCible,
            signataire_absent: { id: absent.id, email: absent.email },
            circuits: etat.manquants,
            motif,
          },
        })
      )

      // Trace affichée en tête de la situation et des bons : même transaction que les signatures.
      const deblocage = await em.save(
        em.create(DeblocageSignature, {
          demande_id: demandeId,
          role_debloque: roleCible,
          signataire_id: absent.id,
          signataire_email: absent.email,
          debloque_par_id: user.sub,
          debloque_par_email: user.email,
          qualite,
          circuits: etat.manquants,
          motif,
          source_log_id: log.id,
        })
      )

      const avant = getRolesPouvantSigner(existantes, departement)
      const toutes = [...existantes, ...signatures]
      const aNotifier: RoleANotifier[] = [...getRolesPouvantSigner(toutes, departement)]
        .filter((r) => !avant.has(r))
        .map((r) => ({ role: r, manquants: getEtatSignature(toutes, departement, r).manquants }))

      return { signatures, departement, aNotifier, deblocage, qualite, signataireId: absent.id }
    })
  }

  /**
   * Utilisateur dont la signature est posée pour un rôle débloqué, et sa
   * signature enregistrée. 400 s'il n'a pas de signature, 409 si introuvable
   * ou ambigu (plusieurs comptes avec une signature pour le même rôle).
   */
  private async trouverSignataireAbsent(em: EntityManager, role: string, departement: string) {
    const select = { id: true, email: true } as const
    let candidats: Pick<User, 'id' | 'email'>[]
    if (role === 'chef_cellule') {
      candidats = await em.find(User, { where: { email: EMAIL_CHEF_CELLULE }, select })
    } else if (role === 'chef_departement') {
      candidats = await em.find(User, { where: { role: 'chef_departement', departement }, select })
    } else {
      candidats = await em.find(User, { where: { circuit_role: role }, select })
    }

    const libelle = role === 'chef_departement' ? `${libelleRole(role)} ${departement}` : libelleRole(role)
    if (candidats.length === 0) {
      throw httpError(409, `Aucun utilisateur ${libelle} n'est enregistré : déblocage impossible.`)
    }

    const sus = await em.find(SignatureUtilisateur, {
      where: { user_id: In(candidats.map((c) => c.id)) },
      select: { user_id: true, signature_url: true },
    })
    const urlParUser = new Map(sus.filter((su) => !!su.signature_url).map((su) => [su.user_id, su.signature_url]))
    const avecSignature = candidats.filter((c) => urlParUser.has(c.id))

    if (avecSignature.length === 0) {
      throw httpError(
        400,
        `Le ${libelle} (${candidats.map((c) => c.email).join(', ')}) n'a pas de signature enregistrée : déblocage impossible. ` +
          `Il doit d'abord enregistrer sa signature.`
      )
    }
    if (avecSignature.length > 1) {
      throw httpError(
        409,
        `Plusieurs comptes ${libelle} ont une signature (${avecSignature.map((c) => c.email).join(', ')}) : déblocage impossible sans ambiguïté.`
      )
    }

    const absent = avecSignature[0]!
    return { id: absent.id, email: absent.email, signatureUrl: urlParUser.get(absent.id)! }
  }

  async upsertSignatureUtilisateur(userId: string, role: string, url: string) {
    const existing = await suRepo().findOne({ where: { user_id: userId } })
    if (existing) {
      existing.role = role
      existing.signature_url = url
      return suRepo().save(existing)
    }
    const su = suRepo().create({ user_id: userId, role, signature_url: url })
    return suRepo().save(su)
  }
}
