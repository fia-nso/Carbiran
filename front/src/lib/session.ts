// Jeton de session : seul endroit qui lit ou écrit le localStorage.

const TOKEN_KEY = 'carbiran_token'
const DIAG_KEY = 'carbiran_diag_deconnexion'

// Repli si le localStorage est inaccessible (Safari peut lever une exception).
let memoryToken: string | null = null

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? memoryToken
  } catch {
    return memoryToken
  }
}

export function setToken(token: string): void {
  try {
    localStorage.setItem(TOKEN_KEY, token)
    memoryToken = null
  } catch {
    memoryToken = token
  }
}

export function clearToken(): void {
  memoryToken = null
  try {
    localStorage.removeItem(TOKEN_KEY)
  } catch { /* localStorage inaccessible */ }
}

/** Les requêtes automatiques ne partent que connecté, et jamais sur /login. */
export const canAutoRequest = (): boolean =>
  getToken() !== null && window.location.pathname !== '/login'

// Prévient l'AuthProvider quand l'API refuse le jeton actuel.
type Listener = () => void
const listeners = new Set<Listener>()

export function onSessionExpired(fn: Listener): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function expireSession(): void {
  clearToken()
  listeners.forEach((fn) => fn())
}

// DIAGNOSTIC TEMPORAIRE (bug iPhone) — à retirer avec son affichage dans LoginPage.
export function saveDiag(message: string): void {
  try { sessionStorage.setItem(DIAG_KEY, message) } catch { /* ignoré */ }
}

export function readDiag(): string | null {
  try { return sessionStorage.getItem(DIAG_KEY) } catch { return null }
}

export function clearDiag(): void {
  try { sessionStorage.removeItem(DIAG_KEY) } catch { /* ignoré */ }
}
