import { Router } from 'express'
import { requireAuth, denyRole, requireEcran } from '../middleware/auth'
import {
  getBon,
  getDemandes,
  getDemande,
  getHistoriqueVehicules,
  postDemande,
  patchDemande,
  deleteDemande,
  replaceDemandeVehicules,
  patchDemandeVehicule,
} from '../controllers/demandeController'

const router = Router()

router.get('/bons/:dvId',                getBon)
// Écran « Demandes » (page Permissions) : sans lui, 403 sur toutes les routes
// (c'est le cas du DMG). L'auditeur consulte mais n'écrit jamais.
const ecranDemandes = requireEcran('demandes')
const ecriture = [ecranDemandes, denyRole('auditeur')]

router.get('/',                          requireAuth, ecranDemandes, getDemandes)
// Rapport de consommation : écran « Rapport de consommation », limité aux demandes visibles par le compte.
router.get('/:id/historique-vehicules',  requireAuth, requireEcran('rapport_conso'), getHistoriqueVehicules)
router.get('/:id',                       requireAuth, ecranDemandes, getDemande)
router.post('/',                         requireAuth, ...ecriture, postDemande)
router.patch('/:id',                     requireAuth, ...ecriture, patchDemande)
router.delete('/:id',                    requireAuth, ...ecriture, deleteDemande)
router.patch('/:id/vehicules',           requireAuth, ...ecriture, replaceDemandeVehicules)
router.patch('/:id/vehicules/:dvId',     requireAuth, ...ecriture, patchDemandeVehicule)

export default router
