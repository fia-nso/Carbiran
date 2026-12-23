import axios from 'axios'
import { expireSession, getToken, saveDiag } from '@/lib/session'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3000/api'

const api = axios.create({
  baseURL: API_URL,
  headers: { 'Content-Type': 'application/json' }
})

const LOGIN_URL = '/auth/login'

// Intercepteur requête — ajoute le token automatiquement (sauf pour se connecter)
api.interceptors.request.use((config) => {
  const token = getToken()
  if (token && config.url !== LOGIN_URL) config.headers.Authorization = `Bearer ${token}`
  return config
})

// Intercepteur réponse — ne déconnecte que si l'API refuse le jeton ACTUEL.
// Un 401 sans jeton, ou avec un ancien jeton, est une réponse tardive : on l'ignore.
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const config = error.config
    if (error.response?.status === 401 && config && config.url !== LOGIN_URL) {
      const sent = String(config.headers?.Authorization ?? '').replace(/^Bearer /, '')
      if (sent && sent === getToken()) {
        saveDiag(`${String(config.method ?? 'get').toUpperCase()} ${config.url}, avec jeton`)
        expireSession() // les gardes de routes renvoient vers /login
      }
    }
    return Promise.reject(error)
  }
)

// Auth
export const apiLogin = (email: string, password: string) =>
  api.post('/auth/login', { email, password }).then(r => r.data)

export const apiMe = () =>
  api.get('/auth/me').then(r => r.data)

export const apiLogout = () =>
  api.post('/auth/logout').then(r => r.data)

// Demandes
export const apiGetDemandes = () =>
  api.get('/demandes').then(r => r.data)

export const apiGetDemande = (id: string) =>
  api.get(`/demandes/${id}`).then(r => r.data)

export const apiCreateDemande = (data: any) =>
  api.post('/demandes', data).then(r => r.data)

export const apiUpdateDemande = (id: string, data: any) =>
  api.patch(`/demandes/${id}`, data).then(r => r.data)

export const apiDeleteDemande = (id: string) =>
  api.delete(`/demandes/${id}`).then(r => r.data)

// Véhicules
export const apiGetVehicules = () =>
  api.get('/vehicules').then(r => r.data)

export const apiCreateVehicule = (data: any) =>
  api.post('/vehicules', data).then(r => r.data)

export const apiUpdateVehicule = (id: string, data: any) =>
  api.patch(`/vehicules/${id}`, data).then(r => r.data)

export const apiDeleteVehicule = (id: string) =>
  api.delete(`/vehicules/${id}`).then(r => r.data)

// Ravitaillements
export const apiGetRavitaillements = () =>
  api.get('/ravitaillements').then(r => r.data)

export const apiCreateRavitaillement = (data: any) =>
  api.post('/ravitaillements', data).then(r => r.data)

export const apiUpdateRavitaillement = (id: string, data: any) =>
  api.patch(`/ravitaillements/${id}`, data).then(r => r.data)

export const apiDeleteRavitaillement = (id: string) =>
  api.delete(`/ravitaillements/${id}`).then(r => r.data)

// Véhicules d'une demande
export const apiReplaceDemandeVehicules = (demandeId: string, vehicule_ids: number[]) =>
  api.patch(`/demandes/${demandeId}/vehicules`, { vehicule_ids }).then(r => r.data)

export const apiPatchDemandeVehicule = (demandeId: string, dvId: string, data: Record<string, unknown>) =>
  api.patch(`/demandes/${demandeId}/vehicules/${dvId}`, data).then(r => r.data)

// Rapport de consommation par véhicule (Cellule et DG) — lecture seule
export const apiGetHistoriqueVehicules = (id: string) =>
  api.get(`/demandes/${id}/historique-vehicules`).then(r => r.data)

// Signatures
export const apiGetSignatures = (demandeId: string) =>
  api.get(`/signatures/${demandeId}`).then(r => r.data)

export const apiSignerDocuments = (demandeId: string) =>
  api.post('/signatures/signer', { demande_id: demandeId }).then(r => r.data)

// Déblocage d'un signataire absent (DG ou Cellule) : pose sa signature enregistrée.
// motif_type 'DEFAUT' : texte par défaut construit par le serveur ; 'AUTRE' : motif libre obligatoire.
export const apiDebloquerSignature = (demandeId: string, role: string, motifType: 'DEFAUT' | 'AUTRE', motif?: string) =>
  api.post('/signatures/debloquer', { demande_id: demandeId, role, motif_type: motifType, motif }).then(r => r.data)

// Déblocages d'une demande (lignes affichées en tête de la situation et des bons).
export const apiGetDeblocages = (demandeId: string) =>
  api.get(`/signatures/${demandeId}/deblocages`).then(r => r.data)

export const apiGetSignatureUtilisateur = () =>
  api.get('/signatures/utilisateur/me').then(r => r.data)

export const apiUploadSignature = (file: File, circuitRole?: string) => {
  const form = new FormData()
  form.append('signature', file)
  if (circuitRole) form.append('circuit_role', circuitRole)
  return api.post('/signatures/upload', form, {
    headers: { 'Content-Type': 'multipart/form-data' }
  }).then(r => r.data)
}

// Notifications
export const apiGetNotifications = () =>
  api.get('/notifications').then(r => r.data)

export const apiMarquerLu = (id: string) =>
  api.patch(`/notifications/${id}/lu`).then(r => r.data)

export const apiMarquerToutesLues = () =>
  api.patch('/notifications/all/lu').then(r => r.data)

// Users (Admin uniquement)
export const apiGetUsers = () =>
  api.get('/auth/users').then(r => r.data)

export const apiCreateUser = (data: any) =>
  api.post('/auth/users', data).then(r => r.data)

export const apiUpdateUser = (id: string, data: any) =>
  api.patch(`/auth/users/${id}`, data).then(r => r.data)

export const apiDeleteUser = (id: string) =>
  api.delete(`/auth/users/${id}`).then(r => r.data)

// Activity logs
export const apiGetLogs = () =>
  api.get('/logs').then(r => r.data)

export const apiWriteLog = (data: any) =>
  api.post('/logs', data).then(r => r.data)

// Centres (lecture : tout utilisateur connecté ; écriture : Admin)
export const apiGetCentres = (actifsSeulement = false) =>
  api.get('/centres', { params: actifsSeulement ? { actifs: 1 } : undefined }).then(r => r.data)

export const apiCreateCentre = (data: { code: string; nom: string; zone: string; actif?: boolean }) =>
  api.post('/centres', data).then(r => r.data)

/** Le code n'est jamais modifiable. */
export const apiUpdateCentre = (code: string, data: { nom?: string; zone?: string; actif?: boolean }) =>
  api.patch(`/centres/${encodeURIComponent(code)}`, data).then(r => r.data)

/** Message d'erreur lisible : celui renvoyé par l'API, sinon celui d'axios. */
export const apiErrorMessage = (err: unknown, fallback = 'Erreur serveur'): string => {
  const e = err as { response?: { data?: { error?: string } }; message?: string }
  return e?.response?.data?.error ?? e?.message ?? fallback
}

// Bon vérification (public)
export const apiGetBon = (dvId: string) =>
  api.get(`/demandes/bons/${dvId}`).then(r => r.data)

// Storage
export const apiDeletePhotosForDv = (dvId: string, type: string) =>
  api.delete('/storage/photo', { params: { dvId, type } })

export const apiUploadPhoto = (file: File, demandeVehiculeId: string, type: string) => {
  const form = new FormData()
  form.append('photo', file)
  form.append('demande_vehicule_id', demandeVehiculeId)
  form.append('type', type)
  return api.post('/storage/upload', form, {
    headers: { 'Content-Type': 'multipart/form-data' }
  }).then(r => r.data)
}

export default api
