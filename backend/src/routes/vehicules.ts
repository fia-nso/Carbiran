import { Router } from 'express'
import { requireAuth, requireRole, requireEcranOu } from '../middleware/auth'
import type { JwtPayload } from '../types/index'
import {
  getVehicules,
  getVehicule,
  createVehiculeHandler,
  updateVehiculeHandler,
  deleteVehiculeHandler,
} from '../controllers/vehiculeController'

const router = Router()
const WRITE_ROLES = ['Admin', 'MENAGER']

// Lecture : écran Véhicules ou Ravitaillements (formulaire de saisie), ou rôle qui
// crée / modifie des demandes (choix des véhicules). Toujours filtrée par le périmètre du rôle.
const peutComposerDemande = (u: JwtPayload) =>
  u.role === 'chef_de_cours' || u.role === 'chef_departement' ||
  (u.role === 'signataire' && u.circuit_role === 'directeur_commercial')
const lecture = requireEcranOu(peutComposerDemande, 'vehicules', 'ravitaillements')

router.get('/',       requireAuth, lecture, getVehicules)
router.get('/:id',    requireAuth, lecture, getVehicule)
router.post('/',      requireAuth, requireRole(...WRITE_ROLES), createVehiculeHandler)
router.patch('/:id',  requireAuth, requireRole(...WRITE_ROLES), updateVehiculeHandler)
router.delete('/:id', requireAuth, requireRole(...WRITE_ROLES), deleteVehiculeHandler)

export default router
