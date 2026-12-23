import { Request, Response } from 'express'
import { In } from 'typeorm'
import { AppDataSource } from '../config/database'
import { User } from '../entities/User'
import { SignatureService } from '../services/signatureService'
import type { RoleANotifier } from '../services/signatureService'
import { notifyByRoles, notifyByCircuitRole, createNotification } from '../services/notificationService'
import { DemandeService } from '../services/demandeService'
import {
  auteurDeblocage,
  caseAvecArticle,
  dateHeureNouakchott,
  documentsDeblocage,
  listerDeblocages,
} from '../services/deblocageService'
import type { DeblocageSignature } from '../entities/DeblocageSignature'
import {
  deleteStoredAssetFile,
  resolveStoredSignatureFilename,
  serializeSignatureLike,
} from '../lib/storageAssets'

const signatureService = new SignatureService()
const demandeService = new DemandeService()

export const getSignatures = async (req: Request, res: Response): Promise<void> => {
  const demandeId = req.params['demandeId'] as string
  try {
    const signatures = await signatureService.findByDemandeId(demandeId)
    res.json(signatures.map((signature) => serializeSignatureLike(req, signature)))
  } catch (err) {
    console.error('[GET /signatures/:demandeId]', err)
    res.status(500).json({ error: 'Erreur serveur' })
  }
}

export const getSignatureUtilisateur = async (req: Request, res: Response): Promise<void> => {
  try {
    const signature = await signatureService.findUtilisateurByUserId(req.user!.sub)
    res.json(signature ? serializeSignatureLike(req, signature) : null)
  } catch (err) {
    console.error('[GET /signatures/utilisateur/me]', err)
    res.status(500).json({ error: 'Erreur serveur' })
  }
}

export const postSignerDocuments = async (req: Request, res: Response): Promise<void> => {
  const { demande_id } = req.body as { demande_id?: string }

  if (!demande_id) {
    res.status(400).json({ error: 'Champ requis: demande_id' }); return
  }

  try {
    const { signatures, departement, aNotifier } = await signatureService.signerDocuments(demande_id, req.user!)

    notifyNextSigners(demande_id, departement, aNotifier).catch((err) => {
      console.error('[POST /signatures/signer] notifications', err)
    })

    res.status(signatures.length > 0 ? 201 : 200).json({
      signatures: signatures.map((signature) => serializeSignatureLike(req, signature)),
    })
  } catch (err: any) {
    if (err.status) {
      res.status(err.status).json({ error: err.message }); return
    }
    if (err.code === 'ER_DUP_ENTRY') {
      res.status(409).json({ error: 'Ce document a déjà été signé pour ce rôle.' }); return
    }
    console.error('[POST /signatures/signer]', err)
    res.status(500).json({ error: 'Erreur serveur' })
  }
}

export const postDebloquerSignature = async (req: Request, res: Response): Promise<void> => {
  const { demande_id, role, motif_type, motif } =
    req.body as { demande_id?: unknown; role?: unknown; motif_type?: unknown; motif?: unknown }

  if (typeof demande_id !== 'string' || !demande_id || typeof role !== 'string' || !role) {
    res.status(400).json({ error: 'Champs requis : demande_id, role' }); return
  }

  try {
    const { signatures, departement, aNotifier, deblocage, signataireId } =
      await signatureService.debloquerSignature(demande_id, role, { motif_type, motif }, req.user!)

    // Le suivant est prévenu comme après une signature normale ; jamais l'auteur du déblocage.
    notifyNextSigners(demande_id, departement, aNotifier, req.user!.sub).catch((err) => {
      console.error('[POST /signatures/debloquer] notifications', err)
    })
    notifierDeblocage(deblocage, departement, signataireId, req.user!.sub).catch((err) => {
      console.error('[POST /signatures/debloquer] notifications déblocage', err)
    })

    res.status(201).json({
      signatures: signatures.map((signature) => serializeSignatureLike(req, signature)),
    })
  } catch (err: any) {
    if (err.status) {
      res.status(err.status).json({ error: err.message }); return
    }
    if (err.code === 'ER_DUP_ENTRY') {
      res.status(409).json({ error: 'Cette case a déjà été signée.' }); return
    }
    console.error('[POST /signatures/debloquer]', err)
    res.status(500).json({ error: 'Erreur serveur' })
  }
}

/** Déblocages d'une demande (en-tête de la situation et des bons). Écran « Situations » + périmètre. */
export const getDeblocages = async (req: Request, res: Response): Promise<void> => {
  const demandeId = req.params['demandeId'] as string
  const { role, sub, departement, circuit_role } = req.user!
  try {
    if (!(await demandeService.estVisible(demandeId, role, sub, departement, circuit_role))) {
      res.status(404).json({ error: 'Demande introuvable ou accès refusé' }); return
    }
    res.json(await listerDeblocages(demandeId))
  } catch (err) {
    console.error('[GET /signatures/:demandeId/deblocages]', err)
    res.status(500).json({ error: 'Erreur serveur' })
  }
}

export const uploadSignatureHandler = async (req: Request, res: Response): Promise<void> => {
  if (!req.file) { res.status(400).json({ error: 'Fichier de signature requis' }); return }

  const { circuit_role } = req.body as { circuit_role?: string }
  const previousSignature = await signatureService.findUtilisateurByUserId(req.user!.sub)

  try {
    const su = await signatureService.upsertSignatureUtilisateur(
      req.user!.sub,
      circuit_role ?? req.user!.role,
      req.file.filename
    )

    const previousFilename = previousSignature
      ? resolveStoredSignatureFilename(previousSignature)
      : null
    if (previousFilename && previousFilename !== req.file.filename) {
      deleteStoredAssetFile('signatures', previousFilename)
    }

    res.status(201).json(serializeSignatureLike(req, su))
  } catch (err) {
    console.error('[POST /signatures/upload]', err)
    res.status(500).json({ error: 'Erreur serveur' })
  }
}

async function notifyNextSigners(
  demandeId: string,
  departement: string,
  aNotifier: RoleANotifier[],
  excludeUserId?: string
): Promise<void> {
  await Promise.all(
    aNotifier.map(({ role, manquants }) => {
      const documents = manquants.length === 2
        ? 'la situation des dépenses et les bons de carburant'
        : manquants[0] === 'bons' ? 'les bons de carburant' : 'la situation des dépenses'
      const msg = `Votre signature est requise pour ${documents} — département ${departement}`

      return role === 'chef_cellule'
        ? notifyByRoles(['Admin', 'MENAGER'], msg, 'signature', demandeId, departement, excludeUserId)
        : notifyByCircuitRole(role, msg, 'signature', demandeId, departement, excludeUserId)
    })
  )
}

/**
 * Notifications (dans l'application) d'un déblocage :
 * - la personne débloquée : « Votre signature sur … a été débloquée par … » ;
 * - DG qui débloque → la Cellule (Admin, MENAGER) ; Cellule qui débloque → le DG.
 * Jamais l'auteur ; jamais deux fois la même personne.
 */
async function notifierDeblocage(
  deblocage: DeblocageSignature,
  departement: string,
  signataireId: string,
  auteurId: string
): Promise<void> {
  const { date, heure } = dateHeureNouakchott(new Date(deblocage.created_at ?? Date.now()))
  const documents = documentsDeblocage(deblocage.circuits, departement)
  const par = auteurDeblocage(deblocage.qualite)

  if (signataireId !== auteurId) {
    await createNotification(
      signataireId,
      `Votre signature sur ${documents} a été débloquée par ${par} le ${date} à ${heure}. Motif : ${deblocage.motif}`,
      'deblocage',
      deblocage.demande_id,
      departement,
      { sansMail: true }
    )
  }

  const sujet = deblocage.qualite === 'DG' ? 'Le DG' : 'La Cellule CSÉ'
  const info =
    `${sujet} a débloqué la signature ${caseAvecArticle(deblocage.role_debloque, departement)} sur ${documents} ` +
    `le ${date} à ${heure}. Motif : ${deblocage.motif}`
  const destinataires = await AppDataSource.getRepository(User).find({
    where: deblocage.qualite === 'DG'
      ? { role: In(['Admin', 'MENAGER']) }
      : { role: 'signataire', circuit_role: 'directeur_general' },
    select: { id: true },
  })
  await Promise.all(
    destinataires
      .filter((u) => u.id !== auteurId && u.id !== signataireId)
      .map((u) => createNotification(u.id, info, 'deblocage', deblocage.demande_id, departement, { sansMail: true }))
  )
}
