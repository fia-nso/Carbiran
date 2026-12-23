import { Router } from 'express'
import { requireAuth, requireRole, requireEcran } from '../middleware/auth'
import {
  getRavitaillements,
  getRavitaillement,
  createRavitaillementHandler,
  updateRavitaillementHandler,
  deleteRavitaillementHandler,
} from '../controllers/ravitaillementController'

const router = Router()
const WRITE_ROLES = ['Admin', 'MENAGER']

// Lecture : écran Ravitaillements ou Dashboard ; filtrée par le périmètre du rôle.
const lecture = requireEcran('ravitaillements', 'dashboard')

router.get('/',       requireAuth, lecture, getRavitaillements)
router.get('/:id',    requireAuth, lecture, getRavitaillement)
router.post('/',      requireAuth, requireRole(...WRITE_ROLES), createRavitaillementHandler)
router.patch('/:id',  requireAuth, requireRole(...WRITE_ROLES), updateRavitaillementHandler)
router.delete('/:id', requireAuth, requireRole(...WRITE_ROLES), deleteRavitaillementHandler)

export default router
