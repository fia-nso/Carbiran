import { Router } from 'express'
import { requireAuth, denyRole, requireEcran } from '../middleware/auth'
import { uploadSignature } from '../middleware/upload'
import {
  getSignatures,
  getSignatureUtilisateur,
  postSignerDocuments,
  postDebloquerSignature,
  getDeblocages,
  uploadSignatureHandler,
} from '../controllers/signatureController'

const router = Router()

router.get('/utilisateur/me', requireAuth, getSignatureUtilisateur)
// L'auditeur ne signe jamais, ne débloque jamais, n'enregistre pas de signature.
const pasAuditeur = denyRole('auditeur')

router.get('/:demandeId/deblocages', requireAuth, requireEcran('situations'), getDeblocages)
router.get('/:demandeId',     requireAuth, requireEcran('demandes'), getSignatures)
router.post('/signer',        requireAuth, pasAuditeur, postSignerDocuments)
router.post('/debloquer',     requireAuth, pasAuditeur, postDebloquerSignature)
router.post('/upload',        requireAuth, pasAuditeur, uploadSignature.single('signature'), uploadSignatureHandler)

export default router
