import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import type { JwtPayload } from '../types/index';
import type { Ecran } from '../lib/ecrans';
import { aUnEcran } from '../services/ecranService';

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Token manquant' });
    return;
  }

  try {
    const token = header.slice(7);
    const payload = jwt.verify(token, process.env.JWT_SECRET!) as JwtPayload;
    req.user = payload;
    next();
  } catch {
    res.status(401).json({ error: 'Token invalide ou expiré' });
  }
}

export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Non authentifié' });
      return;
    }
    if (!roles.includes(req.user.role)) {
      res.status(403).json({ error: 'Accès refusé — rôle insuffisant' });
      return;
    }
    next();
  };
}

export function denyRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ error: 'Non authentifié' });
      return;
    }
    if (roles.includes(req.user.role)) {
      res.status(403).json({ error: 'Accès refusé — rôle non autorisé' });
      return;
    }
    next();
  };
}

/**
 * Page « Permissions » : laisse passer si le compte a AU MOINS UN des écrans
 * donnés (lus en base à chaque requête). Admin et MENAGER passent toujours.
 * Un écran décoché renvoie 403, pas seulement un menu masqué.
 */
export function requireEcran(...ecrans: Ecran[]) {
  return requireEcranOu(() => false, ...ecrans);
}

/**
 * Comme requireEcran, mais laisse aussi passer les comptes pour qui
 * `parRole(user)` est vrai : lecture nécessaire à une ACTION du rôle
 * (ex. la liste des véhicules pour créer une demande).
 */
export function requireEcranOu(parRole: (user: JwtPayload) => boolean, ...ecrans: Ecran[]) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (!req.user) {
      res.status(401).json({ error: 'Non authentifié' });
      return;
    }
    try {
      if (parRole(req.user) || (await aUnEcran(req.user.sub, req.user.role, ecrans))) {
        next();
        return;
      }
      res.status(403).json({ error: 'Accès refusé — écran non autorisé pour ce compte' });
    } catch (err) {
      console.error('[requireEcran]', err);
      res.status(500).json({ error: 'Erreur serveur' });
    }
  };
}
