import { useState, useCallback } from "react";
import {
  apiGetSignatureUtilisateur,
  apiUploadSignature,
  apiGetSignatures,
  apiSignerDocuments,
  apiDebloquerSignature,
  apiGetDeblocages,
} from "@/lib/api";

// ---------------------------------------------------------------------------
// Types publics
// ---------------------------------------------------------------------------

export interface SignatureSituation {
  id: string;
  demande_id: string;
  role: string;
  user_id: string;
  signature_url: string | null;
  signe_le: string;
  ordre: number;
  circuit: string; // 'situation' | 'bons'
}

export interface CircuitStep {
  ordre: number;
  role: string;
  label: string;
}

// ---------------------------------------------------------------------------
// Circuits
// ---------------------------------------------------------------------------

export const CIRCUIT_SITUATION: CircuitStep[] = [
  { ordre: 1, role: "chef_departement",      label: "Chef Département" },
  { ordre: 2, role: "directeur_technique",   label: "Directeur Technique" },
  { ordre: 3, role: "chef_cellule",          label: "Chef Cellule CSÉ" },
  { ordre: 4, role: "directeur_general",     label: "Directeur Général" },
  { ordre: 5, role: "directrice_financiere", label: "Directrice Financière" },
];

export const CIRCUIT_BONS: CircuitStep[] = [
  { ordre: 1, role: "chef_departement",  label: "Chef Département" },
  { ordre: 2, role: "chef_cellule",      label: "VISA Chef Cellule CSÉ" },
  { ordre: 3, role: "directeur_general", label: "VISA Directeur Général" },
];

export const CIRCUIT_SITUATION_DC: CircuitStep[] = [
  { ordre: 1, role: "directeur_commercial",  label: "Directeur Commercial" },
  { ordre: 2, role: "chef_cellule",          label: "Chef Cellule CSÉ" },
  { ordre: 3, role: "directeur_general",     label: "Directeur Général" },
  { ordre: 4, role: "directrice_financiere", label: "Directrice Financière" },
];

export const CIRCUIT_BONS_DC: CircuitStep[] = [
  { ordre: 1, role: "directeur_commercial", label: "Directeur Commercial" },
  { ordre: 2, role: "chef_cellule",         label: "VISA Chef Cellule CSÉ" },
  { ordre: 3, role: "directeur_general",    label: "VISA Directeur Général" },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

export function getCircuitRole(userRole: string, circuitRole?: string | null): string | null {
  if (userRole === "chef_departement") return "chef_departement";
  if (userRole === "Admin" || userRole === "MENAGER") return "chef_cellule";
  if (userRole === "signataire" && circuitRole) return circuitRole;
  return null;
}

export function hasAlreadySigned(signatures: SignatureSituation[], circuitRole: string): boolean {
  return signatures.some((s) => s.role === circuitRole);
}

export function getProchainSignataire(
  signatures: { role: string }[],
  circuit: CircuitStep[]
): CircuitStep | null {
  const signedRoles = new Set(signatures.map((s) => s.role));
  return circuit.find((step) => !signedRoles.has(step.role)) ?? null;
}

export type CircuitName = "situation" | "bons";

export interface EtatSignature {
  /** Circuits contenant le rôle et qu'il n'a pas encore signés. */
  manquants: CircuitName[];
  /** Vrai si le rôle est le prochain signataire de chacun de ses circuits manquants. */
  peutSigner: boolean;
  /** Libellés des acteurs qui doivent signer avant lui. */
  attenteDe: string[];
}

/** Même règle que backend/src/lib/signatureCircuit.ts. */
export function getEtatSignature(
  signatures: { role: string; circuit?: string | null }[],
  departement: string,
  role: string | null
): EtatSignature {
  const isDC = departement === "DC";
  const situation = isDC ? CIRCUIT_SITUATION_DC : CIRCUIT_SITUATION;
  const circuits: { nom: CircuitName; steps: CircuitStep[] }[] = [
    { nom: "situation", steps: situation },
    { nom: "bons", steps: isDC ? CIRCUIT_BONS_DC : CIRCUIT_BONS },
  ];

  const manquants: CircuitName[] = [];
  const attente = new Set<string>();

  for (const { nom, steps } of circuits) {
    if (!role || !steps.some((step) => step.role === role)) continue;

    const signees = signatures.filter((s) => (s.circuit === "bons") === (nom === "bons"));
    if (signees.some((s) => s.role === role)) continue;

    manquants.push(nom);
    const prochain = getProchainSignataire(signees, steps);
    if (prochain && prochain.role !== role) attente.add(prochain.role);
  }

  return {
    manquants,
    peutSigner: manquants.length > 0 && attente.size === 0,
    attenteDe: [...attente].map((r) => situation.find((step) => step.role === r)?.label ?? r),
  };
}

// ---------------------------------------------------------------------------
// Déblocage d'un signataire absent — même règle que backend/src/lib/signatureCircuit.ts
// ---------------------------------------------------------------------------

export type QualiteDeblocage = "DG" | "CELLULE";

const ROLES_DEBLOCABLES: Record<QualiteDeblocage, readonly string[]> = {
  DG:      ["chef_departement", "directeur_commercial", "directeur_technique", "chef_cellule"],
  CELLULE: ["chef_departement", "directeur_commercial", "directeur_technique", "directeur_general"],
};

const LIBELLES_ROLES: Record<string, string> = {
  chef_departement:      "Chef Département",
  directeur_commercial:  "Directeur Commercial",
  directeur_technique:   "Directeur Technique",
  chef_cellule:          "Chef Cellule CSÉ",
  directeur_general:     "Directeur Général",
  directrice_financiere: "Directrice Financière",
};

export function libelleRoleCircuit(role: string): string {
  return LIBELLES_ROLES[role] ?? role;
}

export function getQualiteDeblocage(userRole?: string | null, circuitRole?: string | null): QualiteDeblocage | null {
  if (userRole === "Admin" || userRole === "MENAGER") return "CELLULE";
  if (userRole === "signataire" && circuitRole === "directeur_general") return "DG";
  return null;
}

/** Cases que l'utilisateur peut débloquer maintenant (prochain signataire attendu uniquement). */
export function getRolesDeblocables(
  signatures: { role: string; circuit?: string | null }[],
  departement: string,
  qualite: QualiteDeblocage | null
): { role: string; manquants: CircuitName[] }[] {
  if (!qualite) return [];
  const isDC = departement === "DC";
  const roles = [
    ...(isDC ? CIRCUIT_SITUATION_DC : CIRCUIT_SITUATION),
    ...(isDC ? CIRCUIT_BONS_DC : CIRCUIT_BONS),
  ].map((step) => step.role);

  return [...new Set(roles)]
    .filter((role) => role !== "directrice_financiere" && ROLES_DEBLOCABLES[qualite].includes(role))
    .map((role) => ({ role, etat: getEtatSignature(signatures, departement, role) }))
    .filter(({ etat }) => etat.peutSigner)
    .map(({ role, etat }) => ({ role, manquants: etat.manquants }));
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/** Déblocage tel que renvoyé par GET /signatures/:id/deblocages ; `texte` = ligne affichée en tête des documents. */
export interface Deblocage {
  id: string;
  role_debloque: string;
  qualite: QualiteDeblocage;
  circuits: string[];
  motif: string;
  created_at: string;
  texte: string;
}

/** Motif choisi dans la fenêtre de déblocage. */
export type ChoixMotifDeblocage = { type: "DEFAUT" } | { type: "AUTRE"; texte: string };

/** Motifs proposés par défaut (le serveur construit lui-même le texte enregistré, identique). */
export const MOTIF_DEBLOCAGE_PAR_DEFAUT: Record<QualiteDeblocage, string> = {
  DG: "Déblocage exceptionnel par le DG après 17h30 pour indisponibilité d'un acteur du circuit de validation.",
  CELLULE:
    "Déblocage exceptionnel par la Cellule CSÉ après 17h30 pour indisponibilité d'un acteur du circuit de validation.",
};

/** Lignes de déblocage à afficher sur un document (situation ou bons). */
export function lignesDeblocage(deblocages: Deblocage[], circuit: "situation" | "bons"): string[] {
  return deblocages.filter((d) => d.circuits.includes(circuit)).map((d) => d.texte);
}

export function useSignatures() {
  const [signaturesSituation, setSignaturesSituation] = useState<SignatureSituation[]>([]);
  const [signaturesBons,      setSignaturesBons]      = useState<SignatureSituation[]>([]);
  const [deblocages,          setDeblocages]          = useState<Deblocage[]>([]);

  // -------------------------------------------------------------------------
  // fetchSignatureUtilisateur
  // -------------------------------------------------------------------------

  const fetchSignatureUtilisateur = useCallback(async () => {
    const data = await apiGetSignatureUtilisateur();
    return data as { id: string; user_id: string; role: string; signature_url: string; created_at: string } | null;
  }, []);

  // -------------------------------------------------------------------------
  // uploadSignatureUtilisateur
  // -------------------------------------------------------------------------

  const uploadSignatureUtilisateur = useCallback(async (file: File, circuitRole: string): Promise<string> => {
    const result = await apiUploadSignature(file, circuitRole);
    return (result as { signature_url: string }).signature_url;
  }, []);

  // -------------------------------------------------------------------------
  // fetchSignaturesSituation
  // -------------------------------------------------------------------------

  const fetchSignaturesSituation = useCallback(async (demandeId: string) => {
    const data = await apiGetSignatures(demandeId);
    const all = (data as SignatureSituation[]) ?? [];

    const sigsS = all.filter((s) => (s.circuit ?? "situation") !== "bons");
    const sigsB = all.filter((s) => s.circuit === "bons");
    setSignaturesSituation(sigsS);
    setSignaturesBons(sigsB);
    return { situation: sigsS, bons: sigsB };
  }, []);

  // -------------------------------------------------------------------------
  // signerDocuments
  // -------------------------------------------------------------------------

  const signerDocuments = useCallback(
    async (demandeId: string): Promise<void> => {
      await apiSignerDocuments(demandeId);
      await fetchSignaturesSituation(demandeId);
    },
    [fetchSignaturesSituation]
  );

  // -------------------------------------------------------------------------
  // debloquerSignature
  // -------------------------------------------------------------------------

  const fetchDeblocages = useCallback(async (demandeId: string) => {
    const data = ((await apiGetDeblocages(demandeId)) as Deblocage[]) ?? [];
    setDeblocages(data);
    return data;
  }, []);

  const debloquerSignature = useCallback(
    async (demandeId: string, role: string, choix: ChoixMotifDeblocage): Promise<void> => {
      await apiDebloquerSignature(demandeId, role, choix.type, choix.type === "AUTRE" ? choix.texte : undefined);
      await Promise.all([
        fetchSignaturesSituation(demandeId),
        fetchDeblocages(demandeId).catch(() => undefined),
      ]);
    },
    [fetchSignaturesSituation, fetchDeblocages]
  );

  return {
    signaturesSituation,
    signaturesBons,
    fetchSignatureUtilisateur,
    uploadSignatureUtilisateur,
    fetchSignaturesSituation,
    signerDocuments,
    deblocages,
    fetchDeblocages,
    debloquerSignature,
  };
}
