import { useState, useEffect, useCallback, useMemo } from "react";
import QRCode from "qrcode";
import { isAxiosError } from "axios";
import { useParams, Link } from "react-router-dom";
import { apiGetDemande, apiUpdateDemande, apiPatchDemandeVehicule, apiGetHistoriqueVehicules, apiReplaceDemandeVehicules, apiGetVehicules } from "@/lib/api";
import { vehiculeDansDepartement } from "@/lib/departements";
import { useAuthContext } from "@/context/AuthProvider";
import { useDemandes } from "@/hooks/useDemandes";
import { useRealtimeSync } from "@/hooks/useRealtimeSync";
import { normCentre, useCentres } from "@/hooks/useCentres";
import {
  useSignatures,
  CIRCUIT_SITUATION,
  CIRCUIT_BONS,
  getCircuitRole,
  getEtatSignature,
  getQualiteDeblocage,
  getRolesDeblocables,
  hasAlreadySigned,
  libelleRoleCircuit,
  lignesDeblocage,
  MOTIF_DEBLOCAGE_PAR_DEFAUT,
} from "@/hooks/useSignatures";
import type { SignatureSituation, CircuitStep, QualiteDeblocage, ChoixMotifDeblocage } from "@/hooks/useSignatures";
import { uploadPhoto } from "@/lib/uploadPhoto";
import { hasEcran } from "@/lib/ecrans";
import { APP_URL } from "@/lib/env";
import { toNumber, sumBy } from "@/lib/numbers";
import type {
  DemandeRavitaillement,
  DemandeVehicule,
  PhotoJustification,
  StatutDemande,
  TypePhoto,
} from "@/types";

// ---------------------------------------------------------------------------
// Parametres metier
// ---------------------------------------------------------------------------

// Seuil d'alerte de surconsommation, en L/100km. Modifier ici pour ajuster
// l'alerte affichee dans le rapport de consommation (affichage uniquement).
const SEUIL_CONSOMMATION = 10; // L/100km

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface RavForm {
  montant: string;
  n_liter: string;
  kilometrage: string;
  photos: Partial<Record<TypePhoto, File>>;
}

interface VehiculeInfo {
  id: number;
  vehicule: string;
  matricule: string;
  chauffeur_responsable: string | null;
  zone: string;
  centre?: string | null;
}

// ---------------------------------------------------------------------------
// Print helpers
// ---------------------------------------------------------------------------

function formatNumber(value: unknown) {
  return new Intl.NumberFormat("fr-FR", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(toNumber(value));
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function numberToWordsFr(value: unknown): string {
  const n = toNumber(value);
  const intPart = Math.floor(Math.abs(n));
  const ones = [
    "", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf",
    "dix", "onze", "douze", "treize", "quatorze", "quinze", "seize",
    "dix-sept", "dix-huit", "dix-neuf",
  ];

  function belowHundred(x: number): string {
    if (x < 20) return ones[x];
    const d = Math.floor(x / 10);
    const u = x % 10;
    if (d === 7) return u === 1 ? "soixante-et-onze" : `soixante-${ones[10 + u]}`;
    if (d === 8) return u === 0 ? "quatre-vingts" : `quatre-vingt-${ones[u]}`;
    if (d === 9) return `quatre-vingt-${ones[10 + u]}`;
    const tens = ["", "", "vingt", "trente", "quarante", "cinquante", "soixante"][d];
    return u === 0 ? tens : u === 1 && d < 7 ? `${tens}-et-un` : `${tens}-${ones[u]}`;
  }

  function belowThousand(x: number): string {
    if (x < 100) return belowHundred(x);
    const h = Math.floor(x / 100);
    const r = x % 100;
    const centWord = h === 1 ? "cent" : `${ones[h]} cent${r === 0 ? "s" : ""}`;
    return r === 0 ? centWord : `${centWord} ${belowHundred(r)}`;
  }

  function convert(x: number): string {
    if (x === 0) return "zéro";
    if (x < 1000) return belowThousand(x);
    if (x < 1_000_000) {
      const t = Math.floor(x / 1000);
      const r = x % 1000;
      const tWord = t === 1 ? "mille" : `${belowThousand(t)} mille`;
      return r === 0 ? tWord : `${tWord} ${belowThousand(r)}`;
    }
    const m = Math.floor(x / 1_000_000);
    const r = x % 1_000_000;
    const mWord = `${belowThousand(m)} million${m > 1 ? "s" : ""}`;
    return r === 0 ? mWord : `${mWord} ${convert(r)}`;
  }

  return n < 0 ? `moins ${convert(intPart)}` : convert(intPart);
}

// ---------------------------------------------------------------------------
// DB row → domain mapper
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapRow(row: any): DemandeRavitaillement {
  return {
    id: row.id,
    departement: row.departement,
    centre: row.centre ?? undefined,
    statut: row.statut as StatutDemande,
    situation_soumise: row.situation_soumise ?? false,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    demande_vehicules: (row.demande_vehicules ?? []).map((dv: any): DemandeVehicule => ({
      id: dv.id,
      demande_id: dv.demande_id,
      vehicule_id: dv.vehicule_id,
      montant: dv.montant ?? undefined,
      n_liter: dv.n_liter ?? undefined,
      kilometrage: dv.kilometrage ?? undefined,
      statut: dv.statut,
    })),
  };
}

// ---------------------------------------------------------------------------
// Sub-components config
// ---------------------------------------------------------------------------

const STATUT_CONFIG: Record<StatutDemande, { label: string; classes: string }> = {
  en_attente:      { label: "En attente d'approbation", classes: "bg-orange-100 text-orange-800 border-orange-200" },
  validee_dept:    { label: "Approuvée",                classes: "bg-blue-100 text-blue-800 border-blue-200" },
  validee_station: { label: "Ravitaillement effectué",  classes: "bg-purple-100 text-purple-800 border-purple-200" },
  validee_cellule: { label: "Validée",                  classes: "bg-green-100 text-green-800 border-green-200" },
  annulee:         { label: "Annulée",                  classes: "bg-red-100 text-red-800 border-red-200" },
};

const DV_STATUT: Record<string, { label: string; classes: string }> = {
  en_attente: { label: "En attente de ravitaillement", classes: "bg-orange-100 text-orange-700" },
  ravitaille: { label: "Ravitaillement effectué",      classes: "bg-purple-100 text-purple-700" },
  valide:     { label: "Validée",                      classes: "bg-green-100 text-green-700" },
  refuse:     { label: "En attente de ravitaillement", classes: "bg-orange-100 text-orange-700" },
};

function StatutBadge({ statut }: { statut: StatutDemande }) {
  const cfg = STATUT_CONFIG[statut];
  return (
    <span className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-semibold border ${cfg.classes}`}>
      {cfg.label}
    </span>
  );
}

function DvStatutBadge({ statut, demandeStatut }: { statut: string; demandeStatut?: string }) {
  let cfg = DV_STATUT[statut] ?? { label: statut, classes: "bg-gray-100 text-gray-700" };
  if (statut === "en_attente" && demandeStatut === "en_attente") {
    cfg = { label: "En attente d'approbation", classes: "bg-orange-100 text-orange-700" };
  }
  return (
    <span className={`inline-flex px-2 py-0.5 rounded-full text-xs font-medium ${cfg.classes}`}>
      {cfg.label}
    </span>
  );
}

const PHOTO_LABELS: Record<TypePhoto, string> = {
  vehicule_avant: "Véhicule avant",
  vehicule_apres: "Véhicule après",
  pompe:          "Pompe",
};

// ---------------------------------------------------------------------------
// Impression : écrit le HTML dans une iframe cachée et lance l'impression
// (situation, bons, rapport de consommation).
// ---------------------------------------------------------------------------

function printHtml(html: string) {
  const printIframe = document.createElement('iframe');
  printIframe.style.position = 'fixed';
  printIframe.style.right = '0';
  printIframe.style.bottom = '0';
  printIframe.style.width = '0';
  printIframe.style.height = '0';
  printIframe.style.border = 'none';
  document.body.appendChild(printIframe);

  const doc = printIframe.contentDocument || printIframe.contentWindow?.document;
  if (doc) {
    doc.open();
    doc.write(html);
    doc.close();
    printIframe.contentWindow?.addEventListener('load', () => {
      printIframe.contentWindow?.print();
      setTimeout(() => { document.body.removeChild(printIframe); }, 1000);
    });
  }
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function DetailDemandePage() {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuthContext();
  const { libelle: libelleCentre } = useCentres(false);
  const {
    validerDemandeDept,
    validerDemandeCommercial,
    annulerDemande,
    saisirRavitaillement,
    retournerRavitaillement,
  } = useDemandes();

  const {
    signaturesSituation,
    signaturesBons,
    fetchSignaturesSituation,
    signerDocuments,
    deblocages,
    fetchDeblocages,
    debloquerSignature,
  } = useSignatures();

  const [demande, setDemande] = useState<DemandeRavitaillement | null>(null);
  const [vehiculesMap, setVehiculesMap] = useState<Record<number, VehiculeInfo>>({});
  const [photosMap, setPhotosMap] = useState<Record<string, PhotoJustification[]>>({});
  const [loading, setLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [processing, setProcessing] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [ravForms, setRavForms] = useState<Record<string, RavForm>>({});
  const [successMap, setSuccessMap] = useState<Record<string, string>>({});
  const [isSigning,             setIsSigning]             = useState(false);
  const [signError,             setSignError]             = useState<string | null>(null);
  const [circuitSuccess,        setCircuitSuccess]        = useState<string | null>(null);
  const [isLoadingSignatures,   setIsLoadingSignatures]   = useState(true);
  // Chef de département (avant approbation) : lignes de véhicules décochées = à retirer
  const [retraitIds,            setRetraitIds]            = useState<Set<string>>(new Set());
  const [retraitError,          setRetraitError]          = useState<string | null>(null);
  const [retraitSuccess,        setRetraitSuccess]        = useState<string | null>(null);
  // Chef de département (avant approbation) : ajout de véhicules (son département + centre de la demande)
  const [ajoutOpen,             setAjoutOpen]             = useState(false);
  const [ajoutCandidats,        setAjoutCandidats]        = useState<VehiculeInfo[] | null>(null);
  const [ajoutLoading,          setAjoutLoading]          = useState(false);
  const [ajoutSearch,           setAjoutSearch]           = useState("");
  const [ajoutIds,              setAjoutIds]              = useState<Set<number>>(new Set());
  const [ajoutError,            setAjoutError]            = useState<string | null>(null);
  const [ajoutSuccess,          setAjoutSuccess]          = useState<string | null>(null);

  const isChefDeCours   = user?.role === "chef_de_cours";
  const isChefDept      = user?.role === "chef_departement";
  const isStation       = user?.role === "responsable_station";
  const isStationViewer = user?.role === "responsable_station_viewer";
  const isCellule       = user?.role === "Admin" || user?.role === "MENAGER";
  const isSignataire           = user?.role === "signataire";
  const isDG                   = isSignataire && user?.circuit_role === "directeur_general";
  const isDirecteurCommercial  = isSignataire && user?.circuit_role === "directeur_commercial";
  // Auditeur : voit exactement ce que voit la DF, sans aucune action (le serveur refuse aussi).
  const isAuditeur             = user?.role === "auditeur";
  const isCircuitActor         = isChefDept || isSignataire || isCellule || isAuditeur;
  // Écrans de la page Permissions (le serveur refuse aussi leurs données : 403).
  const voitSituations         = hasEcran(user, "situations");
  const voitRapportConso       = hasEcran(user, "rapport_conso");

  const dgASigneSituation = signaturesSituation.some(
    (s) => s.role === "directeur_general" && s.circuit === "situation"
  );
  const dgASigneBons = signaturesBons.some(
    (s) => s.role === "directeur_general" && s.circuit === "bons"
  );

  // -------------------------------------------------------------------------
  // Fetch demande + photos
  // -------------------------------------------------------------------------

  const fetchDemande = useCallback(async (silent = false) => {
    if (!id) return;
    if (!silent) setLoading(true);
    if (!silent) setIsLoadingSignatures(true);
    setFetchError(null);
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rawData: any = await apiGetDemande(id);
      const mapped = mapRow(rawData);
      setDemande(mapped);

      await fetchSignaturesSituation(mapped.id);
      setIsLoadingSignatures(false);
      // En-tête de la situation et des bons : seulement avec l'écran « Situations ».
      if (voitSituations) await fetchDeblocages(mapped.id).catch(() => undefined);

      // Vehicules map — inclus dans la réponse API
      const vMap: Record<number, VehiculeInfo> = {};
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (rawData.demande_vehicules ?? []).forEach((dv: any) => {
        if (dv.vehicule) {
          vMap[dv.vehicule_id] = {
            id: dv.vehicule.id,
            vehicule: dv.vehicule.vehicule,
            matricule: dv.vehicule.matricule,
            chauffeur_responsable: dv.vehicule.chauffeur_responsable ?? dv.vehicule.chauffeurResponsable ?? null,
            zone: dv.vehicule.zone,
          };
        }
      });
      setVehiculesMap(vMap);

      // Photos map — incluses dans la réponse API
      const pMap: Record<string, PhotoJustification[]> = {};
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (rawData.demande_vehicules ?? []).forEach((dv: any) => {
        if (dv.photos && dv.photos.length > 0) {
          pMap[dv.id] = dv.photos as PhotoJustification[];
        }
      });
      setPhotosMap(pMap);
    } catch (e: unknown) {
      setFetchError(e instanceof Error ? e.message : "Erreur de chargement.");
      setDemande(null);
    } finally {
      setLoading(false);
      setIsLoadingSignatures(false);
    }
  }, [id, fetchSignaturesSituation, fetchDeblocages, voitSituations]);

  useEffect(() => { void fetchDemande(); }, [fetchDemande]);

  useRealtimeSync({
    onDemandesChange: () => {
      void fetchDemande(true);
      if (demande?.id) void fetchSignaturesSituation(demande.id);
    },
    onDvChange:     () => { void fetchDemande(true); },
    onPhotosChange: () => { void fetchDemande(true); },
  });

  // Init ravForms when demande loads for responsable_station
  useEffect(() => {
    if (!demande || !isStation) return;
    setRavForms((prev) => {
      const next = { ...prev };
      demande.demande_vehicules?.forEach((dv) => {
        if (dv.statut === "en_attente" && !next[dv.id]) {
          next[dv.id] = {
            montant:     dv.montant     != null ? String(dv.montant)     : "",
            n_liter:     dv.n_liter     != null ? String(dv.n_liter)     : "",
            kilometrage: dv.kilometrage != null ? String(dv.kilometrage) : "",
            photos: {},
          };
        }
      });
      return next;
    });
  }, [demande, isStation]);

  // -------------------------------------------------------------------------
  // Derived state
  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // Actions
  // -------------------------------------------------------------------------

  // Purge la sélection de retrait des lignes qui n'existent plus (après rechargement)
  const dvIdsKey = (demande?.demande_vehicules ?? []).map((dv) => dv.id).join(",");
  useEffect(() => {
    const existing = new Set(dvIdsKey ? dvIdsKey.split(",") : []);
    setRetraitIds((prev) => {
      const next = new Set([...prev].filter((dvId) => existing.has(dvId)));
      return next.size === prev.size ? prev : next;
    });
  }, [dvIdsKey]);

  function toggleRetrait(dvId: string) {
    setRetraitError(null);
    setRetraitSuccess(null);
    setRetraitIds((prev) => {
      const next = new Set(prev);
      if (next.has(dvId)) {
        next.delete(dvId);
        return next;
      }
      const total = demande?.demande_vehicules?.length ?? 0;
      // Interdit de tout décocher : au moins un véhicule doit rester dans la demande.
      if (total - next.size <= 1) {
        setRetraitError("La demande doit conserver au moins un véhicule.");
        return prev;
      }
      next.add(dvId);
      return next;
    });
  }

  async function handleRetirerVehicules() {
    if (!demande || retraitIds.size === 0) return;
    const dvs = demande.demande_vehicules ?? [];
    const kept = dvs.filter((dv) => !retraitIds.has(dv.id)).map((dv) => dv.vehicule_id);
    if (kept.length === 0) {
      setRetraitError("La demande doit conserver au moins un véhicule.");
      return;
    }
    const nbRetires = dvs.length - kept.length;
    if (!window.confirm(`Retirer ${nbRetires} véhicule(s) de la demande ?`)) return;

    setProcessing("retrait_vehicules");
    setRetraitError(null);
    setRetraitSuccess(null);
    try {
      await apiReplaceDemandeVehicules(demande.id, kept);
      setRetraitIds(new Set());
      setRetraitSuccess(`${nbRetires} véhicule(s) retiré(s) de la demande.`);
      await fetchDemande(true);
    } catch (err: unknown) {
      const message = isAxiosError(err)
        ? (err.response?.data as { error?: string } | undefined)?.error ?? err.message
        : err instanceof Error ? err.message : "Erreur lors du retrait des véhicules.";
      setRetraitError(message);
    } finally {
      setProcessing(null);
    }
  }

  // Véhicules ajoutables : département ET centre de la demande, pas déjà dans la demande.
  const ajoutDisponibles = useMemo(() => {
    if (!demande || !ajoutCandidats) return [];
    const dejaPresents = new Set((demande.demande_vehicules ?? []).map((dv) => dv.vehicule_id));
    const centreDemande = normCentre(demande.centre);
    const q = ajoutSearch.trim().toLowerCase();
    return ajoutCandidats.filter(
      (v) =>
        !dejaPresents.has(v.id) &&
        vehiculeDansDepartement(v.zone, demande.departement) &&
        normCentre(v.centre) === centreDemande &&
        (q === "" ||
          v.matricule.toLowerCase().includes(q) ||
          v.vehicule.toLowerCase().includes(q) ||
          (v.chauffeur_responsable ?? "").toLowerCase().includes(q))
    );
  }, [demande, ajoutCandidats, ajoutSearch]);

  async function ouvrirAjout() {
    setAjoutOpen(true);
    setAjoutError(null);
    setAjoutSuccess(null);
    if (ajoutCandidats) return;
    setAjoutLoading(true);
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const rows: any[] = (await apiGetVehicules()) ?? [];
      setAjoutCandidats(
        rows.map((r) => ({
          id: r.id,
          vehicule: r.vehicule,
          matricule: r.matricule,
          chauffeur_responsable: r.chauffeur_responsable ?? null,
          zone: r.zone,
          centre: r.centre ?? null,
        }))
      );
    } catch {
      setAjoutError("Impossible de charger les véhicules.");
    } finally {
      setAjoutLoading(false);
    }
  }

  function fermerAjout() {
    setAjoutOpen(false);
    setAjoutIds(new Set());
    setAjoutSearch("");
    setAjoutError(null);
  }

  function toggleAjout(vid: number) {
    setAjoutError(null);
    setAjoutSuccess(null);
    setAjoutIds((prev) => {
      const next = new Set(prev);
      if (next.has(vid)) next.delete(vid);
      else next.add(vid);
      return next;
    });
  }

  async function handleAjouterVehicules() {
    if (!demande || ajoutIds.size === 0) return;
    const actuels = (demande.demande_vehicules ?? []).map((dv) => dv.vehicule_id);
    const nbAjoutes = ajoutIds.size;
    setProcessing("ajout_vehicules");
    setAjoutError(null);
    setAjoutSuccess(null);
    try {
      await apiReplaceDemandeVehicules(demande.id, [...actuels, ...ajoutIds]);
      setAjoutIds(new Set());
      setAjoutSearch("");
      setAjoutOpen(false);
      setAjoutSuccess(`${nbAjoutes} véhicule(s) ajouté(s) à la demande.`);
      await fetchDemande(true);
    } catch (err: unknown) {
      const message = isAxiosError(err)
        ? (err.response?.data as { error?: string } | undefined)?.error ?? err.message
        : err instanceof Error ? err.message : "Erreur lors de l'ajout des véhicules.";
      setAjoutError(message);
    } finally {
      setProcessing(null);
    }
  }

  async function handleValiderDept() {
    if (!demande) return;
    setProcessing("valider_dept");
    try {
      await validerDemandeDept(id!, demande.departement);
      await fetchDemande();
    } finally {
      setProcessing(null);
    }
  }

  async function handleValiderDemandeCommercialClick() {
    if (!demande) return;
    setProcessing("valider_commercial");
    try {
      await validerDemandeCommercial(id!, demande.created_by);
      await fetchDemande();
    } finally {
      setProcessing(null);
    }
  }

  async function handleAnnuler() {
    if (!demande) return;
    if (!window.confirm("Annuler cette demande ? Cette action est irréversible.")) return;
    setProcessing("annuler");
    try {
      await annulerDemande(id!);
      await fetchDemande();
    } finally {
      setProcessing(null);
    }
  }

  async function handleRetournerRavitaillement(dv: DemandeVehicule) {
    if (!demande) return;
    setProcessing(`retourner_${dv.id}`);
    setSubmitError(null);
    try {
      const vehiculeInfo = vehiculesMap[dv.vehicule_id];
      await retournerRavitaillement(dv.id, demande.id, vehiculeInfo?.matricule);
      setSuccessMap((prev) => ({ ...prev, [dv.id]: "Renvoyé à la station pour correction." }));
      await fetchDemande();
    } catch (e: unknown) {
      setSubmitError(e instanceof Error ? e.message : "Erreur lors du retour.");
    } finally {
      setProcessing(null);
    }
  }

  async function handleEnvoyerRavitaillement(dv: DemandeVehicule) {
    const form = ravForms[dv.id];
    if (!form) return;
    setProcessing(`rav_${dv.id}`);
    setSubmitError(null);
    try {
      await saisirRavitaillement(dv.id, {
        montant:     form.montant     ? parseFloat(form.montant)     : undefined,
        n_liter:     form.n_liter     ? parseFloat(form.n_liter)     : undefined,
        kilometrage: form.kilometrage ? parseFloat(form.kilometrage) : undefined,
      }, demande?.id ?? '');

      const photoEntries = (Object.entries(form.photos) as [TypePhoto, File | undefined][])
        .filter((entry): entry is [TypePhoto, File] => entry[1] != null);

      if (photoEntries.length > 0) {
        await Promise.all(
          photoEntries.map(([type, file]) => uploadPhoto(file, dv.id, type))
        );
      }

      setSuccessMap((prev) => ({ ...prev, [dv.id]: "Ravitaillement envoyé !" }));
      await fetchDemande();
    } catch (e: unknown) {
      setSubmitError(e instanceof Error ? e.message : "Erreur lors de l'envoi.");
    } finally {
      setProcessing(null);
    }
  }

  async function handleValiderVehicule(dv: DemandeVehicule) {
    if (!demande) return;
    setProcessing(`valider_${dv.id}`);
    setSubmitError(null);
    try {
      // Le serveur valide le véhicule ET écrit la ligne du journal
      // ravitaillements_vehicules dans une seule transaction (tout ou rien).
      await apiPatchDemandeVehicule(demande.id, dv.id, { statut: "valide" });

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const fresh: any = await apiGetDemande(demande.id);
      const tousTraites = (fresh.demande_vehicules ?? []).every(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (d: any) => d.statut === "valide" || d.statut === "refuse"
      );
      if (tousTraites) {
        await apiUpdateDemande(demande.id, { statut: "validee_cellule" });
      }

      setSuccessMap((prev) => ({ ...prev, [dv.id]: "Véhicule validé et enregistré !" }));
      await fetchDemande();
    } catch (e: unknown) {
      setSubmitError(
        (isAxiosError<{ error?: string }>(e) && e.response?.data?.error) ||
        (e instanceof Error ? e.message : "Erreur lors de la validation.")
      );
      // Rechargement discret : l'état affiché peut être périmé (un autre membre
      // de la Cellule a pu agir entre-temps).
      await fetchDemande(true).catch(() => undefined);
    } finally {
      setProcessing(null);
    }
  }

  async function handleRefuserVehicule(dv: DemandeVehicule) {
    if (!demande) return;
    if (!window.confirm("Refuser le ravitaillement de ce véhicule ?")) return;
    setProcessing(`refuser_${dv.id}`);
    setSubmitError(null);
    try {
      await apiPatchDemandeVehicule(demande.id, dv.id, { statut: "refuse" });
      setSuccessMap((prev) => ({ ...prev, [dv.id]: "Véhicule refusé." }));
      await fetchDemande();
    } catch (e: unknown) {
      setSubmitError(e instanceof Error ? e.message : "Erreur lors du refus.");
    } finally {
      setProcessing(null);
    }
  }

  function updateRavForm(dvId: string, patch: Partial<Omit<RavForm, "photos">>) {
    setRavForms((prev) => ({ ...prev, [dvId]: { ...prev[dvId], ...patch } }));
  }

  function updateRavPhoto(dvId: string, type: TypePhoto, file: File | null) {
    setRavForms((prev) => ({
      ...prev,
      [dvId]: {
        ...prev[dvId],
        photos: { ...prev[dvId]?.photos, [type]: file ?? undefined },
      },
    }));
  }

  // -------------------------------------------------------------------------
  // Signer le circuit
  // -------------------------------------------------------------------------

  const userCircuitRole = user ? getCircuitRole(user.role, user.circuit_role) : null;
  const qualiteDeblocage = getQualiteDeblocage(user?.role, user?.circuit_role);

  // Déblocage d'un signataire absent. En cas d'échec, recharge l'état (un autre
  // acteur a pu signer entre-temps) puis renvoie l'erreur à la fenêtre.
  async function handleDebloquer(role: string, choix: ChoixMotifDeblocage) {
    if (!demande) return;
    try {
      await debloquerSignature(demande.id, role, choix);
    } catch (e: unknown) {
      await fetchSignaturesSituation(demande.id).catch(() => undefined);
      throw new Error(
        (isAxiosError<{ error?: string }>(e) && e.response?.data?.error) ||
        (e instanceof Error ? e.message : "Erreur lors du déblocage.")
      );
    }
  }

  async function handleSignerDocuments() {
    if (!demande) return;
    setIsSigning(true);
    setSignError(null);
    try {
      await signerDocuments(demande.id);
    } catch (e: unknown) {
      setSignError(
        (isAxiosError<{ error?: string }>(e) && e.response?.data?.error) ||
        (e instanceof Error ? e.message : "Erreur lors de la signature.")
      );
      // L'état affiché peut être périmé (un autre acteur vient de signer).
      await fetchSignaturesSituation(demande.id).catch(() => undefined);
    } finally {
      setIsSigning(false);
    }
  }

  async function handleSoumettreSituation() {
    if (!demande) return;
    const vehiculesValides = (demande.demande_vehicules ?? []).filter((dv) => dv.statut === "valide");
    const count = vehiculesValides.length;
    if (!window.confirm(
      `Vous allez soumettre la situation avec ${count} véhicule(s) validé(s). ` +
      `Les véhicules non ravitaillés ne seront pas inclus. Continuer ?`
    )) return;

    setProcessing("soumettre_circuit");
    setCircuitSuccess(null);
    setSubmitError(null);
    try {
      await apiUpdateDemande(demande.id, { situation_soumise: true });
      await fetchDemande();
      setCircuitSuccess("Situation soumise pour signature !");
    } catch (e: unknown) {
      setSubmitError(e instanceof Error ? e.message : "Erreur lors de la soumission.");
    } finally {
      setProcessing(null);
    }
  }

  const preloadImages = (urls: string[]): Promise<void> =>
    Promise.all(
      urls.map(
        url =>
          new Promise<void>(resolve => {
            const img = new Image()
            img.onload = () => resolve()
            img.onerror = () => resolve()
            img.src = url
          })
      )
    ).then(() => {})

  // Helper : image de signature dans le HTML des impressions
  function sigImgHtml(sigs: SignatureSituation[], role: string): string {
    const url = sigs.find((s) => s.role === role)?.signature_url ?? null;
    if (url) {
      return `<img src="${url}" crossorigin="anonymous" class="sig-image" />`;
    }
    return `<div style="flex:1;"></div>`;
  }

  // Helper : lignes de déblocage (en gras, entre le logo et la date / le QR) dans le HTML des impressions
  function deblocagesHtml(lignes: string[]): string {
    if (lignes.length === 0) return "";
    return `<div class="doc-deblocages">${lignes
      .map((l) => `<p><strong>${escapeHtml(l)}</strong></p>`)
      .join("")}</div>`;
  }

  // Déblocages frais avant impression (l'état React ne serait à jour qu'au prochain rendu).
  async function deblocagesPourImpression(circuit: "situation" | "bons"): Promise<string[]> {
    if (!demande) return [];
    const liste = await fetchDeblocages(demande.id).catch(() => deblocages);
    return lignesDeblocage(liste, circuit);
  }

  // -------------------------------------------------------------------------
  // Print — Situation
  // -------------------------------------------------------------------------

  async function handlePrintSituation() {
    if (!demande) return;
    const items = (demande.demande_vehicules ?? []).filter((dv) => dv.statut === "valide");
    if (items.length === 0) {
      alert("Aucun véhicule validé pour le moment.");
      return;
    }

    // Signatures fraîches (l'état React ne serait à jour qu'au prochain rendu).
    const { situation: sigsSituation } = await fetchSignaturesSituation(demande.id);
    const urlsSituation = sigsSituation
      .map(s => s.signature_url)
      .filter((u): u is string => !!u)
    await preloadImages(urlsSituation)

    const logoUrl      = `${window.location.origin}/LOGO.webp`;
    const dept         = demande.departement;
    const today        = new Date().toLocaleDateString("fr-FR");
    const dateStr      = new Date(demande.created_at).toLocaleDateString("fr-FR");
    const totalMontant = sumBy(items, (dv) => dv.montant);

    const rowsHtml = items
      .map(
        (dv, index) => {
          const v = vehiculesMap[dv.vehicule_id];
          return `
            <tr>
              <td style="text-align:center;">${index + 1}</td>
              <td>${escapeHtml(v?.vehicule || "-")}<br/><small>${escapeHtml(v?.matricule || "-")}</small></td>
              <td>${formatNumber(dv.montant ?? 0)}</td>
              <td>${dateStr}</td>
              <td>${escapeHtml(v?.chauffeur_responsable || "-")}<br/><small>Nom :</small></td>
              <td>STATION</td>
            </tr>
          `;
        }
      )
      .join("");

    const headerInfoHtml = `<p><strong>Direction Technique</strong></p>
         <p>${escapeHtml(dept)}</p>
         ${deblocagesHtml(await deblocagesPourImpression("situation"))}`;

    const sigs = sigsSituation;
    const isDC = dept === "DC";
    const signaturesHtml = isDC
      ? `<div class="sig-block"><p class="sig-title">Directeur Commercial</p>${sigImgHtml(sigs,"directeur_commercial")}<div class="sig-line"></div></div>
         <div class="sig-block"><p class="sig-title">Directrice Financière</p>${sigImgHtml(sigs,"directrice_financiere")}<div class="sig-line"></div></div>
         <div class="sig-block"><p class="sig-title">Chef Cellule CSÉ</p>${sigImgHtml(sigs,"chef_cellule")}<div class="sig-line"></div></div>
         <div class="sig-block"><p class="sig-title">Directeur Général</p>${sigImgHtml(sigs,"directeur_general")}<div class="sig-line"></div></div>`
      : `<div class="sig-block"><p class="sig-title">Chef Département</p>${sigImgHtml(sigs,"chef_departement")}<div class="sig-line"></div></div>
         <div class="sig-block"><p class="sig-title">Directeur Technique</p>${sigImgHtml(sigs,"directeur_technique")}<div class="sig-line"></div></div>
         <div class="sig-block"><p class="sig-title">Directrice Financière</p>${sigImgHtml(sigs,"directrice_financiere")}<div class="sig-line"></div></div>
         <div class="sig-block"><p class="sig-title">Chef Cellule CSÉ</p>${sigImgHtml(sigs,"chef_cellule")}<div class="sig-line"></div></div>
         <div class="sig-block"><p class="sig-title">Directeur Général</p>${sigImgHtml(sigs,"directeur_general")}<div class="sig-line"></div></div>`;

    const html = `
      <!doctype html>
      <html lang="fr">
        <head>
          <meta charset="utf-8" />
          <title>Situation des Dépenses CARBURANT</title>
          <style>
            * { box-sizing: border-box; margin: 0; padding: 0; }
            body { font-family: Arial, sans-serif; color: #1f2937; font-size: 11px; }
            .doc-header { display: flex; align-items: center; justify-content: space-between;
                          gap: 16px; margin-bottom: 4px; }
            .doc-header img { width: 80px; height: 80px; object-fit: contain; flex-shrink: 0; border: 2px solid #166534; border-radius: 4px; padding: 4px; background: white; }
            .doc-header-info p { margin: 2px 0; font-size: 13px; }
            .doc-deblocages { margin-top: 6px; text-align: center; }
            .doc-deblocages p { font-size: 12px; margin: 2px 0; }
            .doc-date { font-size: 13px; text-align: right; white-space: nowrap; }
            .doc-title { text-align: center; font-size: 15px; font-weight: 700;
                          text-transform: uppercase; letter-spacing: 0.04em;
                          margin: 10px 0 12px; }
            table { width: 100%; border-collapse: collapse; table-layout: fixed; }
            thead th { background: #1f2937; color: white; font-weight: 700;
                        text-align: center; font-size: 11px;
                        border: 1px solid #374151; padding: 5px 4px; }
            tbody td { border: 1px solid #374151; padding: 5px 4px;
                        text-align: left; vertical-align: top; font-size: 11px; }
            .total-row td { border: 1px solid #374151; padding: 5px 4px;
                             font-size: 12px; font-weight: 700; }
            .signatures { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-top: 30px; }
            .sig-block { flex: 1; display: flex; flex-direction: column; align-items: center; min-height: 120px; }
            .sig-title { font-weight: bold; font-size: 11px; text-align: center; margin-bottom: auto; text-transform: uppercase; }
            .sig-image { max-width: 150px; max-height: 60px; object-fit: contain; margin-bottom: 4px; }
            .sig-line { width: 100%; border-bottom: 1px solid black; margin-top: 4px; }
            @media print {
              @page { size: A4 landscape; margin: 0mm; }
              body { margin: 10mm; padding: 0; width: calc(297mm - 20mm); box-sizing: border-box; font-size: 11px; }
              table { width: 100%; table-layout: fixed; border-collapse: collapse; }
              td, th { overflow: hidden; text-overflow: ellipsis; word-wrap: break-word; padding: 4px 6px; }
              thead { display: table-header-group; }
              tr { page-break-inside: avoid; }
            }
          </style>
        </head>
        <body>
          <div class="doc-header">
            <img src="${logoUrl}" alt="Logo RIMATEL" />
            <div class="doc-header-info">${headerInfoHtml}</div>
            <div class="doc-date">Date : ${today}</div>
          </div>
          <div class="doc-title">Situation des dépenses carburant</div>
          <p style="text-align: center; font-size: 13px; font-weight: bold; margin: 4px 0;">Centre d'appel : 28888882</p>
          <table>
            <thead>
              <tr>
                <th style="width:5%;">N°</th>
                <th style="width:28%;">Description</th>
                <th style="width:15%;">Montant</th>
                <th style="width:15%;">Date/Période</th>
                <th style="width:22%;">Responsable</th>
                <th style="width:15%;">Bénéficiaire</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
              <tr class="total-row">
                <td colspan="2" style="text-align:right;">Total</td>
                <td>${formatNumber(totalMontant)}</td>
                <td colspan="3"></td>
              </tr>
            </tbody>
          </table>
          <div class="signatures">${signaturesHtml}</div>
        </body>
      </html>
    `;

    printHtml(html);
  }

  // -------------------------------------------------------------------------
  // Print — Bons
  // -------------------------------------------------------------------------

  async function handlePrintBon() {
    if (!demande) return;
    const items = (demande.demande_vehicules ?? []).filter((dv) => dv.statut === "valide");
    if (items.length === 0) {
      alert("Aucun véhicule validé pour le moment.");
      return;
    }

    // Recharge les signatures fraîches avant impression (et utilise CELLES-CI,
    // l'état React ne serait à jour qu'au prochain rendu).
    const { bons: sigsBons } = await fetchSignaturesSituation(demande.id);
    const urlsBons = sigsBons
      .map(s => s.signature_url)
      .filter((u): u is string => !!u)
    await preloadImages(urlsBons)

    const logoUrl = `${window.location.origin}/LOGO.webp`;
    const dateStr = new Date(demande.created_at).toLocaleDateString("fr-FR");
    const dept    = demande.departement;
    const blocDeblocages = deblocagesHtml(await deblocagesPourImpression("bons"));

    const sorted = [...items].sort((a, b) =>
      (vehiculesMap[a.vehicule_id]?.zone ?? "").localeCompare(
        vehiculesMap[b.vehicule_id]?.zone ?? "", "fr"
      )
    );

    const qrMap: Record<string, string> = {};
    for (const dv of sorted) {
      const url = `${APP_URL}/bon/${dv.id}`;
      qrMap[dv.id] = await QRCode.toDataURL(url, { width: 100 });
    }

    function bonHtml(dv: DemandeVehicule, num: number) {
      const v          = vehiculesMap[dv.vehicule_id];
      const itemZone   = v?.zone ?? dept;
      const bonHeaderInfo = `<p><strong>Direction Technique</strong></p><p>${escapeHtml(itemZone)}</p><p style="text-align: center; font-size: 13px; font-weight: bold; margin: 4px 0;">Centre d'appel : 28888882</p>${blocDeblocages}`;
      const qrImg = qrMap[dv.id]
        ? `<img src="${qrMap[dv.id]}" alt="QR Code" class="bon-qr" />`
        : `<div style="width:80px;height:80px;flex-shrink:0;"></div>`;
      return `
        <div class="bon">
          <div class="bon-header">
            <img src="${logoUrl}" alt="Logo RIMATEL" />
            <div class="bon-header-info">${bonHeaderInfo}</div>
            ${qrImg}
          </div>
          <div class="bon-frame">
            <div class="dotted-line"></div>
            <div class="bon-title">BON DE CARBURANT N° : ${num}</div>
            <div class="dotted-line"></div>
            <div class="bon-fields">
              <div class="field-row">
                <span class="field-label">Date :</span>
                <span class="field-value">${dateStr}</span>
              </div>
              <div class="field-row">
                <span class="field-label">Matricule du véhicule :</span>
                <span class="field-value">${escapeHtml(v?.matricule || "")}</span>
              </div>
              <div class="field-row">
                <span class="field-label">Type de Voiture :</span>
                <span class="field-value">${escapeHtml(v?.vehicule || "")}</span>
              </div>
              <div class="field-row">
                <span class="field-label">Nom du conducteur :</span>
                <span class="field-value">${escapeHtml(v?.chauffeur_responsable || "")}</span>
              </div>
              <div class="field-row">
                <span class="field-label">Quantité de carburant (Litres) :</span>
                <span class="field-value">${formatNumber(dv.n_liter ?? 0)}</span>
              </div>
              <div class="field-row">
                <span class="field-label">Montant :</span>
                <span class="field-value">${formatNumber(dv.montant ?? 0)} MRU</span>
              </div>
              <div class="field-row">
                <span class="field-label">Montant en lettres :</span>
                <span class="field-value">${escapeHtml(numberToWordsFr(dv.montant ?? 0))}</span>
              </div>
            </div>
            <div class="bon-signatures">
              <div class="bon-sig">
                <p class="bon-sig-title">${dept === "DC" ? "Directeur Commercial" : "Signature Chef Département"}</p>
                ${dept === "DC" ? sigImgHtml(sigsBons, "directeur_commercial") : sigImgHtml(sigsBons, "chef_departement")}
                <div class="bon-sig-line"></div>
              </div>
              <div class="bon-sig">
                <p class="bon-sig-title">VISA Chef Cellule CSÉ</p>
                ${sigImgHtml(sigsBons, "chef_cellule")}
                <div class="bon-sig-line"></div>
              </div>
              <div class="bon-sig">
                <p class="bon-sig-title">VISA Directeur Général</p>
                ${sigImgHtml(sigsBons, "directeur_general")}
                <div class="bon-sig-line"></div>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    const emptyBon = `<div class="bon"></div>`;

    const pages: string[] = [];
    for (let i = 0; i < sorted.length; i += 2) {
      const first  = sorted[i];
      const second = sorted[i + 1];
      const isLast = i + 2 >= sorted.length;
      pages.push(`
        <div class="page${isLast ? "" : " page-break"}">
          ${bonHtml(first, i + 1)}
          <div class="separator"></div>
          ${second ? bonHtml(second, i + 2) : emptyBon}
        </div>
      `);
    }

    const html = `
      <!doctype html>
      <html lang="fr">
        <head>
          <meta charset="utf-8" />
          <title>Bons de Carburant</title>
          <style>
            * { box-sizing: border-box; }
            body { font-family: Arial, sans-serif; color: #1f2937; font-size: 12px; margin: 0; padding: 0; }
            .page { width: 100%; height: calc(297mm - 20mm); display: flex; flex-direction: column; overflow: hidden; }
            .page-break { page-break-after: always; }
            .bon { height: 138.5mm; display: flex; flex-direction: column; padding: 8mm 12mm; overflow: hidden; }
            .separator { height: 0; border-top: 2px dashed #9ca3af; width: 100%; }
            .bon-header { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 10px; }
            .bon-header img { width: 80px; height: 80px; object-fit: contain; flex-shrink: 0; border: 2px solid #166534; border-radius: 4px; padding: 4px; background: white; }
            .bon-qr { width: 80px; height: 80px; object-fit: contain; flex-shrink: 0; border: 2px solid #166534; border-radius: 4px; padding: 4px; background: white; }
            .bon-header-info { flex: 1; text-align: center; }
            .bon-header-info p { margin: 2px 0; font-size: 13px; }
            .doc-deblocages { margin-top: 4px; }
            .doc-deblocages p { font-size: 11px !important; margin: 2px 0; }
            .bon-frame { border: 2px solid #1f2937; padding: 8px 14px 12px; flex: 1; display: flex; flex-direction: column; overflow: hidden; }
            .dotted-line { border-top: 1px dashed #374151; margin: 5px 0; }
            .bon-title { text-align: center; font-size: 16px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; padding: 6px 0; }
            .bon-fields { margin-top: 8px; display: flex; flex-direction: column; gap: 5px; flex: 1; }
            .field-row { display: flex; align-items: baseline; gap: 6px; border-bottom: 1px solid #d1d5db; padding-bottom: 4px; }
            .field-label { white-space: nowrap; font-size: 14px; flex-shrink: 0; }
            .field-value { font-size: 14px; flex: 1; }
            .bon-signatures { display: flex; align-items: flex-end; justify-content: space-between; gap: 16px; margin-top: 12px; }
            .bon-sig { flex: 1; display: flex; flex-direction: column; align-items: center; min-height: 100px; }
            .bon-sig-title { font-weight: bold; font-size: 12px; text-align: center; margin-bottom: auto; text-transform: uppercase; }
            .sig-image { max-width: 150px; max-height: 60px; object-fit: contain; margin-bottom: 4px; }
            .bon-sig-line { width: 100%; border-bottom: 1px solid black; margin-top: 4px; }
            @media print {
              @page { size: A4 portrait; margin: 0mm; }
              body { margin: 10mm; padding: 0; }
            }
          </style>
        </head>
        <body>${pages.join("")}</body>
      </html>
    `;

    printHtml(html);
  }

  // -------------------------------------------------------------------------
  // Loading / error states
  // -------------------------------------------------------------------------

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[40vh] gap-3">
        <div className="animate-spin w-8 h-8 border-4 border-gray-200 border-t-green-500 rounded-full" />
        <span className="text-gray-500">Chargement...</span>
      </div>
    );
  }

  if (fetchError || !demande) {
    return (
      <div className="max-w-2xl mx-auto py-12 text-center">
        <p className="text-red-600 mb-4">{fetchError ?? "Demande introuvable."}</p>
        <Link to="/demandes" className="text-sm text-teal-600 hover:underline">
          ← Retour aux demandes
        </Link>
      </div>
    );
  }

  const statutCfg = STATUT_CONFIG[demande.statut];

  // -------------------------------------------------------------------------
  // Render
  // -------------------------------------------------------------------------

  return (
    <div className="max-w-4xl mx-auto py-4 sm:py-6 px-4 sm:px-0 space-y-6">
      {/* Back + header */}
      <div className="bg-white rounded-2xl shadow border border-gray-200 p-6">
        <div className="flex items-start gap-3 mb-4">
          <Link
            to="/demandes"
            className="mt-0.5 p-2 rounded-lg text-gray-500 hover:bg-gray-100 transition-colors flex-shrink-0"
            aria-label="Retour"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
          </Link>
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-2xl font-bold text-gray-900">{demande.departement}</h1>
              {demande.centre && (
                <span
                  className="inline-flex px-3 py-1 rounded-full text-xs font-semibold bg-teal-50 text-teal-800 border border-teal-200"
                  title="Centre de la demande"
                >
                  {libelleCentre(demande.centre)}
                </span>
              )}
              <StatutBadge statut={demande.statut} />
            </div>
            <p className="text-sm text-gray-500 mt-1">
              Créée le {new Date(demande.created_at).toLocaleDateString("fr-FR")}
              {" · "}
              {demande.demande_vehicules?.length ?? 0} véhicule(s)
            </p>
          </div>
        </div>

        {/* Action bar */}
        <div className="flex flex-col sm:flex-row flex-wrap gap-3 pt-4 border-t border-gray-100">
          {/* chef_de_cours : modifier si en_attente */}
          {isChefDeCours && demande.statut === "en_attente" && (
            <Link
              to={`/demandes/${id}/modifier`}
              className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-white border border-blue-300 text-blue-700 rounded-xl hover:bg-blue-50 transition-colors text-sm font-medium flex items-center justify-center gap-2"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
              </svg>
              Modifier la demande
            </Link>
          )}

          {/* chef_departement : valider + annuler (le retrait de véhicules se fait dans la liste ci-dessous) */}
          {isChefDept && demande.statut === "en_attente" && (
            <>
              <button
                onClick={handleValiderDept}
                disabled={processing === "valider_dept" || retraitIds.size > 0 || ajoutIds.size > 0}
                title={
                  retraitIds.size > 0
                    ? "Retirez d'abord les véhicules décochés, ou recochez-les."
                    : ajoutIds.size > 0
                      ? "Ajoutez d'abord les véhicules sélectionnés, ou désélectionnez-les."
                      : undefined
                }
                className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-gradient-to-r from-blue-500 to-blue-600 text-white rounded-xl hover:from-blue-600 hover:to-blue-700 transition-all shadow text-sm font-medium disabled:opacity-50"
              >
                {processing === "valider_dept" ? "Approbation…" : "Approuver la demande"}
              </button>
              <button
                onClick={handleAnnuler}
                disabled={processing === "annuler"}
                className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-white border border-red-300 text-red-700 rounded-xl hover:bg-red-50 transition-colors text-sm font-medium disabled:opacity-50"
              >
                {processing === "annuler" ? "Annulation…" : "Annuler la demande"}
              </button>
            </>
          )}

          {/* directeur_commercial : approuver + annuler + modifier (DC uniquement) */}
          {isDirecteurCommercial && demande.departement === "DC" && (
            <>
              {demande.statut === "en_attente" && (
                <>
                  <button
                    onClick={handleValiderDemandeCommercialClick}
                    disabled={processing === "valider_commercial"}
                    className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-gradient-to-r from-blue-500 to-blue-600 text-white rounded-xl hover:from-blue-600 hover:to-blue-700 transition-all shadow text-sm font-medium disabled:opacity-50"
                  >
                    {processing === "valider_commercial" ? "Approbation…" : "Approuver la demande"}
                  </button>
                  <button
                    onClick={handleAnnuler}
                    disabled={processing === "annuler"}
                    className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-white border border-red-300 text-red-700 rounded-xl hover:bg-red-50 transition-colors text-sm font-medium disabled:opacity-50"
                  >
                    {processing === "annuler" ? "Annulation…" : "Annuler la demande"}
                  </button>
                </>
              )}
              {(demande.statut === "en_attente" || demande.statut === "validee_dept") &&
                !demande.demande_vehicules?.some((dv) => dv.statut === "ravitaille" || dv.statut === "valide") && (
                  <Link
                    to={`/demandes/${id}/modifier`}
                    className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-white border border-blue-300 text-blue-700 rounded-xl hover:bg-blue-50 transition-colors text-sm font-medium flex items-center justify-center gap-2"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                    </svg>
                    Modifier la demande
                  </Link>
                )}
            </>
          )}

          {/* cellule : soumettre la situation finale pour signature */}
          {isCellule &&
            (demande.demande_vehicules ?? []).some((dv) => dv.statut === "valide") &&
            signaturesSituation.length === 0 && (
            <div className="w-full flex flex-col gap-2">
              <button
                onClick={handleSoumettreSituation}
                disabled={processing === "soumettre_circuit"}
                className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-gradient-to-r from-green-600 to-green-700 text-white rounded-xl hover:from-green-700 hover:to-green-800 transition-all shadow text-sm font-medium disabled:opacity-50"
              >
                {processing === "soumettre_circuit" ? "Envoi en cours…" : "Soumettre la situation finale"}
              </button>
              {circuitSuccess && (
                <p className="text-sm text-green-700 bg-green-50 border border-green-200 rounded-xl px-4 py-2.5">
                  {circuitSuccess}
                </p>
              )}
            </div>
          )}

          {voitSituations && (demande.demande_vehicules ?? []).some((dv) => dv.statut === "valide") && (
            <>
              {dgASigneSituation ? (
                <button
                  onClick={handlePrintSituation}
                  className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-white border border-gray-300 text-gray-700 rounded-xl hover:bg-gray-50 transition-colors text-sm font-medium flex items-center justify-center gap-2"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" />
                  </svg>
                  Imprimer situation
                </button>
              ) : (
                <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5">
                  Impression situation disponible après signature du Directeur Général
                </p>
              )}
              {dgASigneBons ? (
                <button
                  onClick={handlePrintBon}
                  className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-white border border-gray-300 text-gray-700 rounded-xl hover:bg-gray-50 transition-colors text-sm font-medium flex items-center justify-center gap-2"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                  Imprimer les bons
                </button>
              ) : (
                <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5">
                  Impression bons disponible après signature du Directeur Général
                </p>
              )}
            </>
          )}

          {demande.statut === "annulee" && (
            <span className={`px-4 py-2 rounded-xl text-sm font-medium border ${statutCfg.classes}`}>
              Demande annulée
            </span>
          )}
        </div>
      </div>

      {submitError && (
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
          {submitError}
        </p>
      )}

      {/* Rapport de consommation — écran « Rapport de consommation » (Cellule, DG par défaut), lecture seule */}
      {voitRapportConso && (
        <RapportConsommationSection
          demande={demande}
          centreLibelle={demande.centre ? libelleCentre(demande.centre) : null}
        />
      )}

      {/* Chef de département, avant approbation : liste des véhicules avec retrait partiel */}
      {isChefDept && demande.statut === "en_attente" && (
        <div className="bg-white rounded-2xl shadow border border-gray-200 overflow-hidden">
          <div className="px-6 py-4 border-b border-gray-200">
            <p className="text-sm font-semibold text-gray-700">
              Véhicules de la demande ({demande.demande_vehicules?.length ?? 0})
            </p>
            <p className="text-xs text-gray-500 mt-0.5">
              Décochez les véhicules à retirer, puis cliquez sur « Retirer la sélection » avant d'approuver.
              Au moins un véhicule doit rester dans la demande.
            </p>
          </div>
          <div className="divide-y divide-gray-100">
            {(demande.demande_vehicules ?? []).map((dv) => {
              const info = vehiculesMap[dv.vehicule_id];
              const garde = !retraitIds.has(dv.id);
              return (
                <label
                  key={dv.id}
                  className={`flex items-center gap-4 px-4 sm:px-6 min-h-[44px] py-3 cursor-pointer transition-colors ${
                    garde ? "hover:bg-gray-50" : "bg-red-50"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={garde}
                    onChange={() => toggleRetrait(dv.id)}
                    disabled={processing === "retrait_vehicules"}
                    className="w-5 h-5 rounded text-teal-600 border-gray-300 focus:ring-teal-500 flex-shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className={`font-medium truncate ${garde ? "text-gray-900" : "text-red-700 line-through"}`}>
                      {info?.vehicule ?? `Véhicule #${dv.vehicule_id}`}
                    </p>
                    <p className="text-xs text-gray-500 truncate">
                      {info?.matricule ?? "—"}
                      {info?.chauffeur_responsable ? ` · ${info.chauffeur_responsable}` : ""}
                    </p>
                  </div>
                  {!garde && <span className="text-xs font-medium text-red-700 flex-shrink-0">À retirer</span>}
                </label>
              );
            })}
          </div>
          <div className="px-6 py-4 border-t border-gray-200 flex flex-col sm:flex-row sm:items-center gap-3">
            <button
              type="button"
              onClick={handleRetirerVehicules}
              disabled={retraitIds.size === 0 || processing === "retrait_vehicules"}
              className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-white border border-red-300 text-red-700 rounded-xl hover:bg-red-50 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {processing === "retrait_vehicules"
                ? "Retrait…"
                : `Retirer la sélection${retraitIds.size > 0 ? ` (${retraitIds.size})` : ""}`}
            </button>
            {!ajoutOpen && user?.departement === demande.departement && (
              <button
                type="button"
                onClick={() => void ouvrirAjout()}
                disabled={processing === "retrait_vehicules" || processing === "ajout_vehicules"}
                className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-white border border-teal-300 text-teal-700 rounded-xl hover:bg-teal-50 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Ajouter des véhicules
              </button>
            )}
            {retraitError && <p className="text-sm text-red-600">{retraitError}</p>}
            {retraitSuccess && <p className="text-sm text-green-700">{retraitSuccess}</p>}
            {!ajoutOpen && ajoutSuccess && <p className="text-sm text-green-700">{ajoutSuccess}</p>}
          </div>

          {ajoutOpen && (
            <div className="border-t border-gray-200 bg-gray-50">
              <div className="px-6 py-4 space-y-3">
                <div>
                  <p className="text-sm font-semibold text-gray-700">Ajouter des véhicules</p>
                  <p className="text-xs text-gray-500 mt-0.5">
                    Véhicules du département {demande.departement}
                    {demande.centre ? ` et du centre ${libelleCentre(demande.centre)}` : ""} qui ne sont pas déjà dans la demande.
                  </p>
                </div>
                <input
                  type="search"
                  value={ajoutSearch}
                  onChange={(e) => setAjoutSearch(e.target.value)}
                  placeholder="Rechercher (matricule, véhicule, chauffeur)…"
                  className="w-full min-h-[44px] px-3 py-2 border border-gray-300 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-teal-500"
                />
                <div className="max-h-72 overflow-y-auto bg-white border border-gray-200 rounded-xl divide-y divide-gray-100">
                  {ajoutLoading ? (
                    <p className="px-4 py-6 text-center text-sm text-gray-400">Chargement des véhicules…</p>
                  ) : ajoutDisponibles.length === 0 ? (
                    <p className="px-4 py-6 text-center text-sm text-gray-400">
                      {ajoutSearch.trim() ? "Aucun véhicule ne correspond à la recherche." : "Aucun autre véhicule disponible pour ce département et ce centre."}
                    </p>
                  ) : (
                    ajoutDisponibles.map((v) => (
                      <label
                        key={v.id}
                        className={`flex items-center gap-4 px-4 min-h-[44px] py-3 cursor-pointer transition-colors ${
                          ajoutIds.has(v.id) ? "bg-teal-50" : "hover:bg-gray-50"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={ajoutIds.has(v.id)}
                          onChange={() => toggleAjout(v.id)}
                          disabled={processing === "ajout_vehicules"}
                          className="w-5 h-5 rounded text-teal-600 border-gray-300 focus:ring-teal-500 flex-shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <p className="font-medium text-gray-900 truncate">{v.vehicule}</p>
                          <p className="text-xs text-gray-500 truncate">
                            {v.matricule}
                            {v.chauffeur_responsable ? ` · ${v.chauffeur_responsable}` : ""}
                          </p>
                        </div>
                      </label>
                    ))
                  )}
                </div>
                <div className="flex flex-col sm:flex-row sm:items-center gap-3">
                  <button
                    type="button"
                    onClick={handleAjouterVehicules}
                    disabled={ajoutIds.size === 0 || processing === "ajout_vehicules"}
                    className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-teal-600 text-white rounded-xl hover:bg-teal-700 transition-colors text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {processing === "ajout_vehicules"
                      ? "Ajout…"
                      : `Ajouter la sélection${ajoutIds.size > 0 ? ` (${ajoutIds.size})` : ""}`}
                  </button>
                  <button
                    type="button"
                    onClick={fermerAjout}
                    disabled={processing === "ajout_vehicules"}
                    className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-white border border-gray-300 text-gray-700 rounded-xl hover:bg-gray-100 transition-colors text-sm font-medium disabled:opacity-50"
                  >
                    Fermer
                  </button>
                  {ajoutError && <p className="text-sm text-red-600">{ajoutError}</p>}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Chef de département, après approbation : liste des véhicules en lecture seule avec leur statut */}
      {isChefDept && demande.statut !== "en_attente" && (
        <div className="bg-white rounded-2xl shadow border border-gray-200 overflow-hidden">
          <div className="px-6 py-4 border-b border-gray-200">
            <p className="text-sm font-semibold text-gray-700">
              Véhicules de la demande ({demande.demande_vehicules?.length ?? 0})
            </p>
          </div>
          <div className="divide-y divide-gray-100">
            {(demande.demande_vehicules ?? []).map((dv) => {
              const info = vehiculesMap[dv.vehicule_id];
              return (
                <div key={dv.id} className="flex items-center gap-4 px-4 sm:px-6 min-h-[44px] py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium text-gray-900 truncate">
                      {info?.vehicule ?? `Véhicule #${dv.vehicule_id}`}
                    </p>
                    <p className="text-xs text-gray-500 truncate">
                      {info?.matricule ?? "—"}
                      {info?.chauffeur_responsable ? ` · ${info.chauffeur_responsable}` : ""}
                    </p>
                  </div>
                  <div className="flex-shrink-0">
                    <DvStatutBadge statut={dv.statut} demandeStatut={demande.statut} />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Vehicles list — pour non-acteurs du circuit, pour cellule (actions), DG et directeur_commercial (lecture seule) */}
      {(!isCircuitActor || isCellule || isDG || isDirecteurCommercial) && (
        <div className="space-y-4">
          {(demande.demande_vehicules ?? []).map((dv) => (
            <VehiculeCard
              key={dv.id}
              dv={dv}
              demande={demande}
              isStation={isStation}
              isStationViewer={isStationViewer}
              isCellule={isCellule}
              isChefDept={isChefDept || isDirecteurCommercial}
              isChefDeCours={isChefDeCours}
              isReadOnly={isDG}
              vehiculeInfo={vehiculesMap[dv.vehicule_id]}
              photos={photosMap[dv.id]}
              ravForm={ravForms[dv.id]}
              processing={processing}
              successMessage={successMap[dv.id]}
              onUpdateForm={(patch) => updateRavForm(dv.id, patch)}
              onUpdatePhoto={(type, file) => updateRavPhoto(dv.id, type, file)}
              onEnvoyer={() => handleEnvoyerRavitaillement(dv)}
              onValider={() => handleValiderVehicule(dv)}
              onRefuser={() => handleRefuserVehicule(dv)}
              onRetourner={() => handleRetournerRavitaillement(dv)}
            />
          ))}
        </div>
      )}

      {/* Placeholder pour chef_dept / signataires non-DG en attente de validation */}
      {(isChefDept || (isSignataire && !isDG) || isAuditeur) &&
        !(isChefDept && demande.statut === "en_attente") &&
        !(demande.demande_vehicules ?? []).some((dv) => dv.statut === "valide") && (
        <div className="bg-white rounded-2xl shadow border border-gray-200 p-8 text-center text-gray-400 text-sm">
          Les aperçus seront disponibles après validation des ravitaillements par la cellule.
        </div>
      )}

      {/* Aperçus situation + bons — écran « Situations » (acteurs du circuit, chef de centre, auditeur par défaut) */}
      {voitSituations &&
       (demande.demande_vehicules ?? []).some((dv) => dv.statut === "valide") && (
        <>
          <SignatureAction
            demande={demande}
            signatures={[...signaturesSituation, ...signaturesBons]}
            userCircuitRole={userCircuitRole}
            isLoadingSignatures={isLoadingSignatures}
            isSigning={isSigning}
            signError={signError}
            onSigner={handleSignerDocuments}
          />
          {qualiteDeblocage && (
            <DeblocageAction
              demande={demande}
              signatures={[...signaturesSituation, ...signaturesBons]}
              qualite={qualiteDeblocage}
              isLoadingSignatures={isLoadingSignatures}
              onDebloquer={handleDebloquer}
            />
          )}
          <SituationApercu
            demande={demande}
            vehiculesMap={vehiculesMap}
            signatures={signaturesSituation}
            userCircuitRole={userCircuitRole}
            isLoadingSignatures={isLoadingSignatures}
            deblocages={lignesDeblocage(deblocages, "situation")}
          />
          <BonsApercu
            demande={demande}
            vehiculesMap={vehiculesMap}
            signatures={signaturesBons}
            userCircuitRole={userCircuitRole}
            isLoadingSignatures={isLoadingSignatures}
            deblocages={lignesDeblocage(deblocages, "bons")}
          />
        </>
      )}

      {/* Circuit de signatures (avancement) — comptes sans l'écran « Situations » (ex : station) */}
      {!voitSituations && (demande.demande_vehicules ?? []).some((dv) => dv.statut === "valide") && (
        <SignaturesSection
          signaturesSituation={signaturesSituation}
          signaturesBons={signaturesBons}
        />
      )}

      <div className="w-full h-1 bg-gradient-to-r from-amber-400 via-orange-500 to-green-600 rounded-full opacity-80" />
    </div>
  );
}

// ---------------------------------------------------------------------------
// RapportConsommationSection — aide à la décision pour la Cellule et le DG
// ---------------------------------------------------------------------------
//
// Affiche, par véhicule, la consommation calculée à partir du ravitaillement
// précédent. AUCUN jugement automatique (pas de "normal"/"anormal") : on montre
// seulement les chiffres, la Cellule juge elle-même. Lecture seule.

type StatutCalcul = "ok" | "pas_historique" | "km_manquant" | "km_incoherent";

interface HistoriqueVehicule {
  vehicule_id: number;
  matricule: string | null;
  /** Statut de la ligne de demande (en_attente, ravitaille, valide, refuse). */
  statut?: string;
  date_precedent: string | null;
  km_precedent: number | null;
  km_actuel: number | null;
  distance: number | null;
  litres: number | null;
  consommation: number | null;
  statut_calcul: StatutCalcul;
}

function fmtKm(v: number | null): string {
  return v != null ? `${formatNumber(v)} km` : "—";
}

// Vrai uniquement quand le calcul a abouti et depasse le seuil.
function isSurconsommation(row: HistoriqueVehicule): boolean {
  return (
    row.statut_calcul === "ok" &&
    row.consommation != null &&
    row.consommation > SEUIL_CONSOMMATION
  );
}

// Compteur disponible = kilométrage saisi. Seulement pour une ligne ravitaillée
// ou validée : avant, l'absence de kilométrage ne veut rien dire.
type EtatCompteur = "disponible" | "non_disponible" | null;

function etatCompteur(row: HistoriqueVehicule): EtatCompteur {
  if (row.statut !== "ravitaille" && row.statut !== "valide") return null;
  return row.km_actuel != null ? "disponible" : "non_disponible";
}

function CompteurBadge({ etat }: { etat: EtatCompteur }) {
  if (etat === null) return <span className="text-gray-400">—</span>;
  return etat === "disponible" ? (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-800 border border-green-200 whitespace-nowrap">
      Disponible
    </span>
  ) : (
    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-700 border border-gray-200 whitespace-nowrap">
      Non disponible
    </span>
  );
}

function libelleCompteurHtml(etat: EtatCompteur): string {
  if (etat === null) return "—";
  return etat === "disponible" ? "Disponible" : "Non disponible";
}

/** Texte de la colonne « Consommation » pour l'impression (mêmes règles que RapportRow). */
function consommationHtml(row: HistoriqueVehicule): string {
  switch (row.statut_calcul) {
    case "pas_historique":
      return "<em>Premier ravitaillement enregistré</em>";
    case "km_manquant":
      return "<em>Compteur non disponible</em>";
    case "km_incoherent":
      return "<strong>Kilométrage incohérent</strong>";
    default:
      if (row.consommation == null) return "—";
      return isSurconsommation(row)
        ? `<strong>${formatNumber(row.consommation)} L/100km — Surconsommation</strong>`
        : `${formatNumber(row.consommation)} L/100km`;
  }
}

function printRapportConsommation(
  demande: DemandeRavitaillement,
  centreLibelle: string | null,
  rows: HistoriqueVehicule[]
) {
  const logoUrl = `${window.location.origin}/LOGO.webp`;
  const today = new Date().toLocaleDateString("fr-FR");
  const dateDemande = new Date(demande.created_at).toLocaleDateString("fr-FR");
  const nbSurconsommation = rows.filter(isSurconsommation).length;
  const sansCalcul = (r: HistoriqueVehicule) =>
    r.statut_calcul === "pas_historique" || r.statut_calcul === "km_manquant";

  const rowsHtml = rows
    .map((r) => {
      const incoherent = r.statut_calcul === "km_incoherent";
      const classe = incoherent ? "incoherent" : isSurconsommation(r) ? "surconso" : "";
      return `
        <tr class="${classe}">
          <td>${escapeHtml(r.matricule ?? "—")}</td>
          <td style="text-align:center;">${libelleCompteurHtml(etatCompteur(r))}</td>
          <td>${!sansCalcul(r) && r.date_precedent ? new Date(r.date_precedent).toLocaleDateString("fr-FR") : "—"}</td>
          <td class="num">${!sansCalcul(r) ? fmtKm(r.km_precedent) : "—"}</td>
          <td class="num">${!sansCalcul(r) ? fmtKm(r.km_actuel) : "—"}</td>
          <td class="num">${!sansCalcul(r) && !incoherent ? fmtKm(r.distance) : "—"}</td>
          <td class="num">${r.litres != null ? `${formatNumber(r.litres)} L` : "—"}</td>
          <td class="num">${consommationHtml(r)}</td>
        </tr>`;
    })
    .join("");

  const alerteHtml =
    nbSurconsommation > 0
      ? `<p class="alerte">⚠ ${nbSurconsommation > 1
          ? `${nbSurconsommation} véhicules dépassent le seuil de ${SEUIL_CONSOMMATION} L/100km`
          : `1 véhicule dépasse le seuil de ${SEUIL_CONSOMMATION} L/100km`}</p>`
      : "";

  const html = `
    <!doctype html>
    <html lang="fr">
      <head>
        <meta charset="utf-8" />
        <title>Rapport de consommation</title>
        <style>
          * { box-sizing: border-box; margin: 0; padding: 0; }
          body { font-family: Arial, sans-serif; color: #1f2937; font-size: 11px; }
          .doc-header { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 4px; }
          .doc-header img { width: 80px; height: 80px; object-fit: contain; flex-shrink: 0; border: 2px solid #166534; border-radius: 4px; padding: 4px; background: white; }
          .doc-header-info p { margin: 2px 0; font-size: 13px; }
          .doc-date { font-size: 13px; text-align: right; white-space: nowrap; }
          .doc-title { text-align: center; font-size: 15px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.04em; margin: 10px 0 6px; }
          .doc-subtitle { text-align: center; font-size: 11px; color: #4b5563; margin-bottom: 10px; }
          .alerte { border: 1px solid #b91c1c; color: #b91c1c; font-weight: 700; padding: 6px 8px; margin-bottom: 8px; }
          table { width: 100%; border-collapse: collapse; table-layout: fixed; }
          thead th { background: #1f2937; color: white; font-weight: 700; text-align: center; font-size: 11px; border: 1px solid #374151; padding: 5px 4px; }
          tbody td { border: 1px solid #374151; padding: 5px 4px; text-align: left; vertical-align: top; font-size: 11px; }
          td.num { text-align: right; }
          tr.surconso td { background: #fef2f2; }
          tr.incoherent td { background: #fffbeb; }
          @media print {
            @page { size: A4 landscape; margin: 0mm; }
            body { margin: 10mm; padding: 0; width: calc(297mm - 20mm); }
            thead { display: table-header-group; }
            tr { page-break-inside: avoid; }
            tr.surconso td, tr.incoherent td { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
          }
        </style>
      </head>
      <body>
        <div class="doc-header">
          <img src="${logoUrl}" alt="Logo RIMATEL" />
          <div class="doc-header-info">
            <p><strong>Direction Technique</strong></p>
            <p>Département : ${escapeHtml(demande.departement)}</p>
            ${centreLibelle ? `<p>Centre : ${escapeHtml(centreLibelle)}</p>` : ""}
            <p>Demande du ${dateDemande}</p>
          </div>
          <div class="doc-date">Édité le : ${today}</div>
        </div>
        <div class="doc-title">Rapport de consommation</div>
        <p class="doc-subtitle">Consommation comparée au ravitaillement précédent de chaque véhicule — aucun jugement automatique. Seuil indicatif : ${SEUIL_CONSOMMATION} L/100km.</p>
        ${alerteHtml}
        <table>
          <thead>
            <tr>
              <th style="width:13%;">Matricule</th>
              <th style="width:11%;">Compteur</th>
              <th style="width:12%;">Dernier ravitaillement</th>
              <th style="width:11%;">Km précédent</th>
              <th style="width:11%;">Km actuel</th>
              <th style="width:10%;">Distance</th>
              <th style="width:9%;">Litres</th>
              <th style="width:23%;">Consommation</th>
            </tr>
          </thead>
          <tbody>${rowsHtml || '<tr><td colspan="8" style="text-align:center;">Aucun véhicule à analyser.</td></tr>'}</tbody>
        </table>
      </body>
    </html>
  `;

  printHtml(html);
}

function RapportConsommationSection({
  demande,
  centreLibelle,
}: {
  demande: DemandeRavitaillement;
  centreLibelle: string | null;
}) {
  const demandeId = demande.id;
  const [rows, setRows] = useState<HistoriqueVehicule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    apiGetHistoriqueVehicules(demandeId)
      .then((data: { vehicules?: HistoriqueVehicule[] }) => {
        if (alive) setRows(data.vehicules ?? []);
      })
      .catch((e: unknown) => {
        if (alive) setError(e instanceof Error ? e.message : "Erreur de chargement.");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [demandeId]);

  const nbSurconsommation = rows.filter(isSurconsommation).length;

  return (
    <div className="bg-white rounded-2xl shadow border border-gray-200 overflow-hidden">
      <div className="px-6 py-4 border-b border-gray-100">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-gray-900">Rapport de consommation</h2>
            <p className="text-xs text-gray-500 mt-0.5">
              Consommation comparée au ravitaillement précédent de chaque véhicule —
              aucun jugement automatique.
            </p>
          </div>
          <button
            onClick={() => printRapportConsommation(demande, centreLibelle, rows)}
            disabled={loading || !!error || rows.length === 0}
            className="w-full sm:w-auto min-h-[44px] px-4 py-2 bg-white border border-gray-300 text-gray-700 rounded-xl hover:bg-gray-50 transition-colors text-sm font-medium flex items-center justify-center gap-2 disabled:opacity-50 flex-shrink-0"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 17h2a2 2 0 002-2v-4a2 2 0 00-2-2H5a2 2 0 00-2 2v4a2 2 0 002 2h2m2 4h6a2 2 0 002-2v-4a2 2 0 00-2-2H9a2 2 0 00-2 2v4a2 2 0 002 2zm8-12V5a2 2 0 00-2-2H9a2 2 0 00-2 2v4h10z" />
            </svg>
            Imprimer / PDF
          </button>
        </div>
      </div>

      {loading ? (
        <div className="px-6 py-8 flex items-center gap-3 text-gray-500 text-sm">
          <div className="animate-spin w-5 h-5 border-2 border-gray-200 border-t-green-500 rounded-full" />
          Chargement du rapport…
        </div>
      ) : error ? (
        <p className="px-6 py-6 text-sm text-red-600">{error}</p>
      ) : rows.length === 0 ? (
        <p className="px-6 py-6 text-sm text-gray-400">Aucun véhicule à analyser.</p>
      ) : (
        <>
          {nbSurconsommation > 0 && (
            <div className="mx-4 mt-4 px-4 py-3 rounded-xl bg-red-50 border border-red-200 flex items-center gap-2">
              <span className="text-red-600 text-base leading-none">⚠</span>
              <p className="text-sm font-medium text-red-700">
                {nbSurconsommation > 1
                  ? `${nbSurconsommation} véhicules dépassent le seuil de ${SEUIL_CONSOMMATION} L/100km`
                  : `1 véhicule dépasse le seuil de ${SEUIL_CONSOMMATION} L/100km`}
              </p>
            </div>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-green-50 text-green-800 text-xs uppercase tracking-wider">
                  <th className="px-4 py-3 text-left font-semibold">Matricule</th>
                  <th className="px-4 py-3 text-left font-semibold">Compteur</th>
                  <th className="px-4 py-3 text-left font-semibold">Dernier ravitaillement</th>
                  <th className="px-4 py-3 text-right font-semibold">Km précédent</th>
                  <th className="px-4 py-3 text-right font-semibold">Km actuel</th>
                  <th className="px-4 py-3 text-right font-semibold">Distance</th>
                  <th className="px-4 py-3 text-right font-semibold">Litres</th>
                  <th className="px-4 py-3 text-right font-semibold">Consommation</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-100">
                {rows.map((r) => (
                  <RapportRow key={r.vehicule_id} row={r} />
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function RapportRow({ row }: { row: HistoriqueVehicule }) {
  const incoherent = row.statut_calcul === "km_incoherent";
  const surconso = isSurconsommation(row);

  // Cellules "état" fusionnées quand il n'y a pas de calcul possible.
  function statusCell() {
    switch (row.statut_calcul) {
      case "pas_historique":
        return (
          <td colSpan={5} className="px-4 py-3 text-center text-gray-500 italic">
            Premier ravitaillement enregistré
          </td>
        );
      case "km_manquant":
        return (
          <td colSpan={5} className="px-4 py-3 text-center text-gray-500 italic">
            Compteur non disponible
          </td>
        );
      default:
        return null;
    }
  }

  if (row.statut_calcul === "pas_historique" || row.statut_calcul === "km_manquant") {
    return (
      <tr>
        <td className="px-4 py-3 font-medium text-gray-900">{row.matricule ?? "—"}</td>
        <td className="px-4 py-3"><CompteurBadge etat={etatCompteur(row)} /></td>
        {statusCell()}
        <td className="px-4 py-3 text-right text-gray-700">
          {row.litres != null ? `${formatNumber(row.litres)} L` : "—"}
        </td>
      </tr>
    );
  }

  return (
    <tr className={incoherent ? "bg-amber-50" : surconso ? "bg-red-50" : undefined}>
      <td className="px-4 py-3 font-medium text-gray-900">{row.matricule ?? "—"}</td>
      <td className="px-4 py-3"><CompteurBadge etat={etatCompteur(row)} /></td>
      <td className="px-4 py-3 text-gray-700">
        {row.date_precedent
          ? new Date(row.date_precedent).toLocaleDateString("fr-FR")
          : "—"}
      </td>
      <td className="px-4 py-3 text-right text-gray-700">{fmtKm(row.km_precedent)}</td>
      <td className="px-4 py-3 text-right text-gray-700">{fmtKm(row.km_actuel)}</td>
      <td className="px-4 py-3 text-right text-gray-700">
        {incoherent ? "—" : fmtKm(row.distance)}
      </td>
      <td className="px-4 py-3 text-right text-gray-700">
        {row.litres != null ? `${formatNumber(row.litres)} L` : "—"}
      </td>
      <td className="px-4 py-3 text-right">
        {incoherent ? (
          <span className="inline-flex items-center gap-1 text-amber-700 font-medium">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
            </svg>
            Kilométrage incohérent
          </span>
        ) : row.consommation != null ? (
          surconso ? (
            <span className="inline-flex items-center gap-1.5 font-semibold text-red-700">
              <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
              </svg>
              {formatNumber(row.consommation)} L/100km
              <span className="text-xs font-medium">Surconsommation</span>
            </span>
          ) : (
            <span className="font-semibold text-green-700">
              {formatNumber(row.consommation)} L/100km
            </span>
          )
        ) : (
          "—"
        )}
      </td>
    </tr>
  );
}

// ---------------------------------------------------------------------------
// SignaturesSection
// ---------------------------------------------------------------------------

interface SignaturesSectionProps {
  signaturesSituation: SignatureSituation[];
  signaturesBons: SignatureSituation[];
}

function SignaturesSection({ signaturesSituation, signaturesBons }: SignaturesSectionProps) {
  function StepRow({ step, sigs }: { step: CircuitStep; sigs: SignatureSituation[] }) {
    const sig      = sigs.find((s) => s.role === step.role);
    const isSigned = !!sig;
    return (
      <div className="flex items-center gap-3 py-2.5 border-b border-gray-100 last:border-0">
        <span className={`flex-shrink-0 text-lg ${isSigned ? "text-green-500" : "text-gray-300"}`}>
          {isSigned ? "✅" : "⏳"}
        </span>
        <div className="flex-1 min-w-0">
          <p className={`text-sm font-medium ${isSigned ? "text-gray-900" : "text-gray-400"}`}>
            {step.label}
          </p>
          {sig && (
            <p className="text-xs text-gray-400">
              Signé le {new Date(sig.signe_le).toLocaleDateString("fr-FR", {
                day: "2-digit", month: "2-digit", year: "numeric",
                hour: "2-digit", minute: "2-digit",
              })}
            </p>
          )}
        </div>
        {sig?.signature_url && (
          <img src={sig.signature_url} alt="sig" className="h-8 w-16 object-contain opacity-70" />
        )}
      </div>
    );
  }

  return (
    <div className="bg-white rounded-2xl shadow border border-gray-200 overflow-hidden">
      <div className="px-6 py-4 border-b border-gray-100">
        <h2 className="text-base font-semibold text-gray-900">Circuit de signatures</h2>
        <p className="text-xs text-gray-500 mt-0.5">
          Situation des dépenses et bons de carburant — circuits indépendants.
        </p>
      </div>

      <div className="grid sm:grid-cols-2 gap-0 divide-y sm:divide-y-0 sm:divide-x divide-gray-100">
        <div className="px-6 py-4">
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">
            Situation des dépenses (5 signataires)
          </p>
          {CIRCUIT_SITUATION.map((step) => (
            <StepRow key={step.role} step={step} sigs={signaturesSituation} />
          ))}
        </div>
        <div className="px-6 py-4">
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">
            Bons de carburant (3 signataires)
          </p>
          {CIRCUIT_BONS.map((step) => (
            <StepRow key={step.role} step={step} sigs={signaturesBons} />
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// SignatureAction — bouton unique : signe tout ce qui reste à l'acteur
// ---------------------------------------------------------------------------

interface SignatureActionProps {
  demande: DemandeRavitaillement;
  signatures: SignatureSituation[];       // les deux circuits
  userCircuitRole: string | null;
  isLoadingSignatures: boolean;
  isSigning: boolean;
  signError: string | null;
  onSigner: () => void;
}

function SignatureAction({
  demande,
  signatures,
  userCircuitRole,
  isLoadingSignatures,
  isSigning,
  signError,
  onSigner,
}: SignatureActionProps) {
  if (isLoadingSignatures || demande.situation_soumise !== true || demande.statut === "annulee") return null;

  const { manquants, peutSigner, attenteDe } = getEtatSignature(signatures, demande.departement, userCircuitRole);
  if (manquants.length === 0 && !signError) return null;

  const libelle =
    manquants.length === 2
      ? "Signer la situation et les bons"
      : manquants[0] === "bons" ? "Signer les bons" : "Signer la situation";

  return (
    <div className="bg-white rounded-2xl shadow border border-gray-200 p-5 space-y-3">
      {peutSigner && (
        <>
          <button
            onClick={onSigner}
            disabled={isSigning}
            className="w-full min-h-[44px] px-4 py-2.5 bg-gradient-to-r from-blue-500 to-blue-600 text-white rounded-xl hover:from-blue-600 hover:to-blue-700 transition-all shadow text-sm font-medium disabled:opacity-50"
          >
            {isSigning ? "Signature en cours…" : libelle}
          </button>
          <p className="text-xs text-center text-gray-400">
            Pas encore de signature enregistrée ?{" "}
            <Link to="/signature/upload" className="text-teal-600 hover:underline font-medium">
              Enregistrer ma signature
            </Link>
          </p>
        </>
      )}

      {!peutSigner && attenteDe.length > 0 && (
        <p className="text-sm text-amber-700 bg-amber-50 border border-amber-200 rounded-xl px-4 py-2.5 text-center">
          En attente de la signature {attenteDe.map((label) => `du ${label}`).join(" et ")}
        </p>
      )}

      {signError && (
        <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-3">
          {signError}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// DeblocageAction — DG et Cellule : poser la signature d'un signataire absent
// ---------------------------------------------------------------------------
//
// Ne propose que les cases attendues maintenant (même règle que le serveur,
// qui revérifie tout). La signature posée est la signature enregistrée de
// l'absent : rien ne distingue la case sur les documents.

interface DeblocageActionProps {
  demande: DemandeRavitaillement;
  signatures: SignatureSituation[];       // les deux circuits
  qualite: QualiteDeblocage;
  isLoadingSignatures: boolean;
  onDebloquer: (role: string, choix: ChoixMotifDeblocage) => Promise<void>;
}

const LIBELLES_CIRCUITS: Record<string, string> = { situation: "situation", bons: "bons" };

function DeblocageAction({
  demande,
  signatures,
  qualite,
  isLoadingSignatures,
  onDebloquer,
}: DeblocageActionProps) {
  const [roleCible, setRoleCible] = useState<string | null>(null);
  const [typeMotif, setTypeMotif] = useState<"DEFAUT" | "AUTRE">("DEFAUT");
  const [motif, setMotif] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  if (isLoadingSignatures || demande.situation_soumise !== true || demande.statut === "annulee") return null;

  const deblocables = getRolesDeblocables(signatures, demande.departement, qualite);
  if (deblocables.length === 0 && !success) return null;

  function ouvrir(role: string) {
    setRoleCible(role);
    setTypeMotif("DEFAUT");
    setMotif("");
    setError(null);
    setSuccess(null);
  }

  function fermer() {
    if (submitting) return;
    setRoleCible(null);
    setError(null);
  }

  async function confirmer() {
    if (!roleCible) return;
    if (typeMotif === "AUTRE" && !motif.trim()) {
      setError("Précisez le motif.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await onDebloquer(roleCible, typeMotif === "DEFAUT" ? { type: "DEFAUT" } : { type: "AUTRE", texte: motif.trim() });
      setSuccess(`La case « ${libelleRoleCircuit(roleCible)} » a été débloquée.`);
      setRoleCible(null);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Erreur lors du déblocage.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="bg-white rounded-2xl shadow border border-amber-200 p-5 space-y-3">
      <div>
        <h2 className="text-base font-semibold text-gray-900">Déblocage de signature</h2>
        <p className="text-xs text-gray-500 mt-0.5">
          {qualite === "DG"
            ? "En cas d'absence d'un signataire avant vous, vous pouvez poser sa signature enregistrée pour faire avancer le circuit."
            : "En cas d'absence d'un signataire (y compris le Directeur Général), vous pouvez poser sa signature enregistrée pour faire avancer le circuit."}
        </p>
      </div>

      {deblocables.length > 0 && (
        <div className="flex flex-col sm:flex-row flex-wrap gap-2">
          {deblocables.map(({ role, manquants }) => (
            <button
              key={role}
              onClick={() => ouvrir(role)}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 bg-white border border-amber-300 text-amber-800 rounded-xl hover:bg-amber-50 transition-colors text-sm font-medium"
            >
              Débloquer la case « {libelleRoleCircuit(role)} »
              <span className="text-xs text-amber-600"> ({manquants.map((c) => LIBELLES_CIRCUITS[c] ?? c).join(" + ")})</span>
            </button>
          ))}
        </div>
      )}

      {success && (
        <p className="text-sm text-green-700 bg-green-50 border border-green-200 rounded-xl px-4 py-2.5">
          {success}
        </p>
      )}

      {roleCible && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          role="dialog"
          aria-modal="true"
          onClick={fermer}
        >
          <div
            className="w-full max-w-md bg-white rounded-2xl shadow-xl p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-semibold text-gray-900">
              Débloquer la case « {libelleRoleCircuit(roleCible)} »
            </h3>
            <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
              Action définitive : la signature de {libelleRoleCircuit(roleCible)} sera posée en son absence.
            </p>
            <fieldset className="space-y-2">
              <legend className="block text-sm font-medium text-gray-700 mb-1">
                Motif <span className="text-red-600">*</span>
              </legend>
              <label className="flex items-start gap-2 text-sm text-gray-800 border border-gray-200 rounded-xl px-3 py-2 cursor-pointer hover:bg-gray-50">
                <input
                  type="radio"
                  name="type-motif-deblocage"
                  checked={typeMotif === "DEFAUT"}
                  onChange={() => setTypeMotif("DEFAUT")}
                  className="mt-0.5 accent-amber-600"
                />
                <span>{MOTIF_DEBLOCAGE_PAR_DEFAUT[qualite]}</span>
              </label>
              <label className="flex items-start gap-2 text-sm text-gray-800 border border-gray-200 rounded-xl px-3 py-2 cursor-pointer hover:bg-gray-50">
                <input
                  type="radio"
                  name="type-motif-deblocage"
                  checked={typeMotif === "AUTRE"}
                  onChange={() => setTypeMotif("AUTRE")}
                  className="mt-0.5 accent-amber-600"
                />
                <span>Autre (à préciser)</span>
              </label>
              {typeMotif === "AUTRE" && (
                <textarea
                  id="motif-deblocage"
                  aria-label="Motif du déblocage"
                  value={motif}
                  onChange={(e) => setMotif(e.target.value)}
                  maxLength={500}
                  rows={3}
                  autoFocus
                  className="w-full px-3 py-2 border border-gray-300 rounded-xl focus:ring-2 focus:ring-amber-500 focus:border-amber-500 outline-none text-sm"
                  placeholder="Ex. : absent pour mission jusqu'au …"
                />
              )}
            </fieldset>
            {error && (
              <p className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-xl px-4 py-3">{error}</p>
            )}
            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2">
              <button
                onClick={fermer}
                disabled={submitting}
                className="min-h-[44px] px-4 py-2.5 bg-white border border-gray-300 text-gray-700 rounded-xl hover:bg-gray-50 text-sm font-medium disabled:opacity-50"
              >
                Annuler
              </button>
              <button
                onClick={confirmer}
                disabled={submitting || (typeMotif === "AUTRE" && !motif.trim())}
                className="min-h-[44px] px-4 py-2.5 bg-gradient-to-r from-amber-500 to-amber-600 text-white rounded-xl hover:from-amber-600 hover:to-amber-700 shadow text-sm font-medium disabled:opacity-50"
              >
                {submitting ? "Déblocage en cours…" : "Confirmer le déblocage"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// LignesDeblocage — « Signature … débloquée par … le … à … – motif », en gras
// ---------------------------------------------------------------------------

function LignesDeblocage({ lignes, className = "" }: { lignes: string[]; className?: string }) {
  if (lignes.length === 0) return null;
  return (
    <div className={`space-y-0.5 text-center ${className}`}>
      {lignes.map((ligne, i) => (
        <p key={i} className="font-bold text-gray-900">{ligne}</p>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// SituationApercu — vue en lecture pour les signataires
// ---------------------------------------------------------------------------

interface SituationApercuProps {
  demande: DemandeRavitaillement;
  vehiculesMap: Record<number, VehiculeInfo>;
  signatures: SignatureSituation[];       // circuit='situation' uniquement
  userCircuitRole: string | null;
  isLoadingSignatures: boolean;
  /** Lignes de déblocage à afficher en tête (en gras). */
  deblocages: string[];
}

function SituationApercu({
  demande,
  vehiculesMap,
  signatures,
  userCircuitRole,
  isLoadingSignatures,
  deblocages,
}: SituationApercuProps) {
  const items      = (demande.demande_vehicules ?? []).filter((dv) => dv.statut === "valide");
  const dept       = demande.departement;
  const isDC       = dept === "DC";
  const today      = new Date().toLocaleDateString("fr-FR");
  const dateStr    = new Date(demande.created_at).toLocaleDateString("fr-FR");
  const totalMontant = sumBy(items, (dv) => dv.montant);
  const totalLitres  = sumBy(items, (dv) => dv.n_liter);

  const alreadySigned = userCircuitRole ? hasAlreadySigned(signatures, userCircuitRole) : false;

  const sigBlocks = isDC
    ? [
        { role: "directeur_commercial",  label: "Directeur Commercial" },
        { role: "directrice_financiere", label: "Directrice Financière" },
        { role: "chef_cellule",          label: "Chef Cellule CSÉ" },
        { role: "directeur_general",     label: "Directeur Général" },
      ]
    : [
        { role: "chef_departement",      label: "Chef Département" },
        { role: "directeur_technique",   label: "Directeur Technique" },
        { role: "directrice_financiere", label: "Directrice Financière" },
        { role: "chef_cellule",          label: "Chef Cellule CSÉ" },
        { role: "directeur_general",     label: "Directeur Général" },
      ];

  return (
    <div className="bg-white rounded-2xl shadow border border-gray-200 overflow-hidden">
      <div className="px-6 py-4 border-b border-gray-100">
        <h2 className="text-base font-semibold text-gray-900">Aperçu de la situation</h2>
        <p className="text-xs text-gray-500 mt-0.5">Situation des dépenses carburant — lecture seule</p>
      </div>

      <div className="px-6 py-5 space-y-6">
        {/* En-tête document */}
        <div className="flex items-center gap-4">
          <img
            src="/LOGO.webp"
            alt="Logo RIMATEL"
            className="w-16 h-16 object-contain flex-shrink-0"
          />
          <div className="flex-1">
            <p className="font-bold text-sm text-gray-900">Direction Technique</p>
            <p className="text-sm text-gray-600">{dept}</p>
            <LignesDeblocage lignes={deblocages} className="text-sm mt-2" />
          </div>
          <div className="text-sm text-gray-700 text-right whitespace-nowrap flex-shrink-0">
            Date : {today}
          </div>
        </div>

        {/* Titre */}
        <p className="text-center text-sm font-bold uppercase tracking-widest text-gray-900">
          Situation des dépenses carburant
        </p>

        {/* Tableau */}
        {items.length === 0 ? (
          <p className="text-center text-gray-400 py-6">Aucun véhicule validé pour le moment.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-gray-200">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="bg-gray-800 text-white">
                  <th className="px-3 py-2 text-center border border-gray-600">N°</th>
                  <th className="px-3 py-2 text-left border border-gray-600">Type · Matricule</th>
                  <th className="px-3 py-2 text-right border border-gray-600">Montant (MRU)</th>
                  <th className="px-3 py-2 text-right border border-gray-600">Litres (L)</th>
                  <th className="px-3 py-2 text-center border border-gray-600">Date</th>
                  <th className="px-3 py-2 text-left border border-gray-600">Responsable</th>
                </tr>
              </thead>
              <tbody>
                {items.map((dv, index) => {
                  const v = vehiculesMap[dv.vehicule_id];
                  return (
                    <tr key={dv.id} className={index % 2 === 0 ? "bg-white" : "bg-gray-50"}>
                      <td className="px-3 py-2 border border-gray-200 text-center">{index + 1}</td>
                      <td className="px-3 py-2 border border-gray-200">
                        <span className="font-medium">{v?.vehicule || "—"}</span>
                        {v?.matricule && (
                          <span className="block text-gray-500">{v.matricule}</span>
                        )}
                      </td>
                      <td className="px-3 py-2 border border-gray-200 text-right font-medium">
                        {formatNumber(dv.montant ?? 0)}
                      </td>
                      <td className="px-3 py-2 border border-gray-200 text-right">
                        {formatNumber(dv.n_liter ?? 0)}
                      </td>
                      <td className="px-3 py-2 border border-gray-200 text-center">{dateStr}</td>
                      <td className="px-3 py-2 border border-gray-200">
                        {v?.chauffeur_responsable || "—"}
                      </td>
                    </tr>
                  );
                })}
                <tr className="bg-gray-100 font-bold">
                  <td className="px-3 py-2 border border-gray-200 text-right" colSpan={2}>
                    Total
                  </td>
                  <td className="px-3 py-2 border border-gray-200 text-right">
                    {formatNumber(totalMontant)}
                  </td>
                  <td className="px-3 py-2 border border-gray-200 text-right">
                    {formatNumber(totalLitres)}
                  </td>
                  <td className="px-3 py-2 border border-gray-200" colSpan={2} />
                </tr>
              </tbody>
            </table>
          </div>
        )}

        {/* Blocs de signatures */}
        {isLoadingSignatures ? (
          <div className="flex justify-center py-4">
            <div className="animate-spin w-6 h-6 border-4 border-gray-200 border-t-teal-500 rounded-full" />
          </div>
        ) : (
          <div
            className="grid gap-3 pt-2"
            style={{ gridTemplateColumns: `repeat(${sigBlocks.length}, minmax(0, 1fr))` }}
          >
            {sigBlocks.map((block, i) => {
              const sig = signatures.find((s) => s.role === block.role);
              return (
                <div key={i} className="text-center">
                  <p className="text-xs font-bold uppercase tracking-tight mb-2 text-gray-700 leading-tight">
                    {block.label}
                  </p>
                  <div className="h-12 flex items-end justify-center mb-1">
                    {sig?.signature_url && (
                      <img
                        src={sig.signature_url}
                        alt={block.label}
                        className="max-h-12 max-w-full object-contain"
                      />
                    )}
                  </div>
                  <div className="border-b border-gray-400" />
                </div>
              );
            })}
          </div>
        )}

        {alreadySigned && (
          <p className="text-sm text-green-700 bg-green-50 border border-green-200 rounded-xl px-4 py-2.5 text-center">
            Vous avez signé cette situation.
          </p>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// BonsApercu — aperçu en lecture des bons de carburant
// ---------------------------------------------------------------------------

interface BonsApercuProps {
  demande: DemandeRavitaillement;
  vehiculesMap: Record<number, VehiculeInfo>;
  signatures: SignatureSituation[];       // circuit='bons' uniquement
  userCircuitRole: string | null;
  isLoadingSignatures: boolean;
  /** Lignes de déblocage à afficher en tête (en gras). */
  deblocages: string[];
}

function BonsApercu({
  demande,
  vehiculesMap,
  signatures,
  userCircuitRole,
  isLoadingSignatures,
  deblocages,
}: BonsApercuProps) {
  const items   = (demande.demande_vehicules ?? []).filter((dv) => dv.statut === "valide");
  const dept    = demande.departement;
  const isDC    = dept === "DC";
  const dateStr = new Date(demande.created_at).toLocaleDateString("fr-FR");

  const [qrUrls, setQrUrls] = useState<Record<string, string>>({});
  const itemIds = useMemo(() => items.map((dv) => dv.id).join(","), [items]);
  useEffect(() => {
    if (items.length === 0) return;
    async function gen() {
      const map: Record<string, string> = {};
      for (const dv of items) {
        map[dv.id] = await QRCode.toDataURL(
          `${APP_URL}/bon/${dv.id}`,
          { width: 100 }
        );
      }
      setQrUrls(map);
    }
    void gen();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemIds]);

  const alreadySigned = userCircuitRole ? hasAlreadySigned(signatures, userCircuitRole) : false;

  const bonSigBlocks = isDC
    ? [
        { role: "directeur_commercial", label: "Directeur Commercial" },
        { role: "chef_cellule",         label: "VISA Chef Cellule CSÉ" },
        { role: "directeur_general",    label: "VISA Directeur Général" },
      ]
    : [
        { role: "chef_departement",  label: "Signature Chef Département" },
        { role: "chef_cellule",      label: "VISA Chef Cellule CSÉ" },
        { role: "directeur_general", label: "VISA Directeur Général" },
      ];

  if (items.length === 0) return null;

  return (
    <div className="bg-white rounded-2xl shadow border border-gray-200 overflow-hidden">
      <div className="px-6 py-4 border-b border-gray-100">
        <h2 className="text-base font-semibold text-gray-900">Aperçu des bons de carburant</h2>
        <p className="text-xs text-gray-500 mt-0.5">Bons de carburant — lecture seule</p>
      </div>

      <div className="px-6 py-5 space-y-5">
        {/* Grille de bons — 2 par ligne sur grands écrans */}
        <div className="grid sm:grid-cols-2 gap-4">
          {items.map((dv, index) => {
            const v        = vehiculesMap[dv.vehicule_id];
            const bonZone  = v?.zone ?? dept;
            return (
              <div key={dv.id} className="border-2 border-gray-800 rounded-xl overflow-hidden text-xs">
                {/* En-tête du bon */}
                <div className="flex items-start gap-3 p-3 border-b border-gray-300 bg-gray-50">
                  <img
                    src="/LOGO.webp"
                    alt="Logo RIMATEL"
                    className="w-10 h-10 object-contain flex-shrink-0"
                  />
                  <div className="flex-1">
                    <p className="font-bold">Direction Technique</p>
                    <p className="text-gray-600">{bonZone}</p>
                    <LignesDeblocage lignes={deblocages} className="mt-1" />
                  </div>
                  {qrUrls[dv.id] && (
                    <div className="flex-shrink-0 text-center">
                      <img
                        src={qrUrls[dv.id]}
                        alt="QR Code"
                        className="w-12 h-12"
                      />
                      <p className="text-gray-500 mt-0.5" style={{ fontSize: "0.55rem" }}>
                        Scannez pour vérifier
                      </p>
                    </div>
                  )}
                </div>

                {/* Corps du bon */}
                <div className="p-3">
                  <div className="border-t border-dashed border-gray-400 my-2" />
                  <p className="text-center text-sm font-bold uppercase tracking-wide py-0.5">
                    BON DE CARBURANT N° : {index + 1}
                  </p>
                  <div className="border-t border-dashed border-gray-400 my-2" />

                  {/* Champs */}
                  <div className="space-y-1">
                    {[
                      ["Date :",                          dateStr],
                      ["Matricule du véhicule :",         v?.matricule || "—"],
                      ["Type de Voiture :",               v?.vehicule  || "—"],
                      ["Nom du conducteur :",             v?.chauffeur_responsable || "—"],
                      ["Quantité de carburant (L) :",     formatNumber(dv.n_liter ?? 0)],
                      ["Montant :",                       `${formatNumber(dv.montant ?? 0)} MRU`],
                      ["Montant en lettres :",            numberToWordsFr(dv.montant ?? 0)],
                      ["Station-service :",               ""],
                    ].map(([label, value]) => (
                      <div key={label} className="flex gap-1 border-b border-gray-200 pb-0.5">
                        <span className="font-semibold whitespace-nowrap text-gray-700">{label}</span>
                        <span className="flex-1 text-gray-900">{value}</span>
                      </div>
                    ))}
                  </div>

                  {/* Blocs de signatures */}
                  {isLoadingSignatures ? (
                    <div className="flex justify-center py-3 mt-3">
                      <div className="animate-spin w-5 h-5 border-4 border-gray-200 border-t-teal-500 rounded-full" />
                    </div>
                  ) : (
                    <div className="grid grid-cols-3 gap-2 mt-3">
                      {bonSigBlocks.map((block) => {
                        const sig = signatures.find((s) => s.role === block.role);
                        return (
                          <div key={block.role} className="text-center">
                            <p className="font-bold uppercase leading-tight mb-1" style={{ fontSize: "0.6rem" }}>
                              {block.label}
                            </p>
                            <div className="h-8 flex items-end justify-center mb-0.5">
                              {sig?.signature_url && (
                                <img
                                  src={sig.signature_url}
                                  alt={block.label}
                                  className="max-h-8 max-w-full object-contain"
                                />
                              )}
                            </div>
                            <div className="border-b border-gray-600" />
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {alreadySigned && (
          <p className="text-sm text-green-700 bg-green-50 border border-green-200 rounded-xl px-4 py-2.5 text-center">
            Vous avez signé les bons.
          </p>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// VehiculeCard
// ---------------------------------------------------------------------------

interface VehiculeCardProps {
  dv: DemandeVehicule;
  demande: DemandeRavitaillement;
  isStation: boolean;
  isStationViewer: boolean;
  isCellule: boolean;
  isChefDept: boolean;
  isChefDeCours: boolean;
  isReadOnly?: boolean;
  vehiculeInfo?: VehiculeInfo;
  photos?: PhotoJustification[];
  ravForm: RavForm | undefined;
  processing: string | null;
  successMessage?: string;
  onUpdateForm: (patch: Partial<Omit<RavForm, "photos">>) => void;
  onUpdatePhoto: (type: TypePhoto, file: File | null) => void;
  onEnvoyer: () => void;
  onValider: () => void;
  onRefuser: () => void;
  onRetourner: () => void;
}

function VehiculeCard({
  dv,
  demande,
  isStation,
  isStationViewer,
  isCellule,
  isChefDept,
  isChefDeCours,
  isReadOnly = false,
  vehiculeInfo,
  photos,
  ravForm,
  processing,
  successMessage,
  onUpdateForm,
  onUpdatePhoto,
  onEnvoyer,
  onValider,
  onRefuser,
  onRetourner,
}: VehiculeCardProps) {
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const showStationSent     = isStation && dv.statut === "ravitaille";
  const showStationReadOnly = isStation && (dv.statut === "ravitaille" || dv.statut === "valide");
  const showForm            = isStation && dv.statut === "en_attente";
  const showAmounts         = (isCellule || isChefDept || isStationViewer || isChefDeCours || showStationReadOnly || isReadOnly) && dv.statut !== "en_attente";
  const showPhotos          = (isCellule || isStationViewer || isChefDeCours || showStationReadOnly || isReadOnly) && (photos?.length ?? 0) > 0;
  const showCelluleActions = isCellule && dv.statut === "ravitaille";
  const isSaving           = processing === `rav_${dv.id}`;
  const isValidating       = processing === `valider_${dv.id}`;
  const isRefusing         = processing === `refuser_${dv.id}`;
  const isReturning        = processing === `retourner_${dv.id}`;

  const hasAnyPhoto =
    Object.values(ravForm?.photos ?? {}).some(Boolean) ||
    (photos ?? []).some((p) => (["vehicule_avant", "vehicule_apres", "pompe"] as TypePhoto[]).includes(p.type as TypePhoto));

  const canEnvoyer =
    ravForm != null &&
    parseFloat(ravForm.montant) > 0 &&
    parseFloat(ravForm.n_liter) > 0 &&
    hasAnyPhoto;

  const vehiculeLabel = vehiculeInfo
    ? `${vehiculeInfo.matricule} · ${vehiculeInfo.vehicule}`
    : `Véhicule #${dv.vehicule_id}`;

  const vehiculeSubLabel = vehiculeInfo
    ? [vehiculeInfo.chauffeur_responsable, vehiculeInfo.zone].filter(Boolean).join(" · ")
    : "";

  return (
    <div className="bg-white rounded-2xl shadow border border-gray-200 overflow-hidden">
      {lightboxUrl && <Lightbox url={lightboxUrl} onClose={() => setLightboxUrl(null)} />}

      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
        <div className="min-w-0">
          <p className="font-semibold text-gray-900 truncate">{vehiculeLabel}</p>
          {vehiculeSubLabel && (
            <p className="text-xs text-gray-500 mt-0.5">{vehiculeSubLabel}</p>
          )}
        </div>
        <DvStatutBadge statut={dv.statut} demandeStatut={demande.statut} />
      </div>

      {/* Success message */}
      {successMessage && (
        <div className="px-6 py-3 bg-green-50 border-b border-green-100">
          <p className="text-sm text-green-700 font-medium">{successMessage}</p>
        </div>
      )}

      {/* Badge envoyé — station après envoi */}
      {showStationSent && (
        <div className="px-6 py-3 bg-blue-50 border-b border-blue-100 flex items-center gap-2">
          <svg className="w-4 h-4 text-blue-600 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
          </svg>
          <span className="text-sm font-medium text-blue-700">Envoyé — en attente de validation</span>
        </div>
      )}

      {/* Amounts (cellule / chef / station après envoi) */}
      {showAmounts && (dv.montant != null || dv.n_liter != null || dv.kilometrage != null) && (
        <div className="px-6 py-4 grid grid-cols-3 gap-4 bg-gray-50 border-b border-gray-100">
          <AmountCell label="Montant" value={dv.montant} unit="MRU" />
          <AmountCell label="Litres"  value={dv.n_liter}  unit="L" />
          <AmountCell label="Kilométrage" value={dv.kilometrage} unit="km" />
        </div>
      )}

      {/* Photos lecture seule (cellule / viewer / chef / station après envoi) */}
      {showPhotos && (
        <div className="px-6 py-4 border-b border-gray-100">
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">
            Photos justificatives
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(["vehicule_avant", "vehicule_apres", "pompe"] as TypePhoto[]).map((type) => {
              const photo = photos?.find((p) => p.type === type);
              return (
                <div key={type} className="space-y-1">
                  {photo ? (
                    <button
                      type="button"
                      onClick={() => setLightboxUrl(photo.url)}
                      className="block w-full rounded-xl overflow-hidden border border-gray-200 hover:opacity-90 transition-opacity cursor-zoom-in"
                    >
                      <img
                        src={photo.url}
                        alt={PHOTO_LABELS[type]}
                        className="w-full h-32 object-cover"
                      />
                    </button>
                  ) : (
                    <div className="w-full h-32 rounded-xl border border-dashed border-gray-300 bg-gray-50 flex items-center justify-center">
                      <span className="text-xs text-gray-400">Pas de photo</span>
                    </div>
                  )}
                  <p className="text-xs text-center text-gray-500">{PHOTO_LABELS[type]}</p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Cellule — valider / refuser / retourner par véhicule */}
      {showCelluleActions && (
        <div className="px-4 sm:px-6 py-4 flex flex-col sm:flex-row gap-3 border-b border-gray-100">
          <button
            onClick={onValider}
            disabled={isValidating || isRefusing || isReturning}
            className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-gradient-to-r from-green-500 to-teal-600 text-white rounded-xl hover:from-green-600 hover:to-teal-700 transition-all shadow text-sm font-medium disabled:opacity-50"
          >
            {isValidating ? "Validation…" : "Valider ce véhicule"}
          </button>
          <button
            onClick={onRetourner}
            disabled={isValidating || isRefusing || isReturning}
            className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-white border border-orange-300 text-orange-700 rounded-xl hover:bg-orange-50 transition-colors text-sm font-medium disabled:opacity-50"
          >
            {isReturning ? "Retour…" : "Retourner à la station"}
          </button>
          <button
            onClick={onRefuser}
            disabled={isValidating || isRefusing || isReturning}
            className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 bg-white border border-red-300 text-red-700 rounded-xl hover:bg-red-50 transition-colors text-sm font-medium disabled:opacity-50"
          >
            {isRefusing ? "Refus…" : "Refuser ce véhicule"}
          </button>
        </div>
      )}

      {/* Saisie form (responsable station) */}
      {showForm && ravForm && (
        <div className="px-6 py-5 space-y-5">
          <p className="text-sm font-semibold text-gray-700">Saisir le ravitaillement</p>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <NumericField
              id={`montant-${dv.id}`}
              label="Montant (MRU)"
              required
              value={ravForm.montant}
              onChange={(v) => onUpdateForm({ montant: v })}
            />
            <NumericField
              id={`n_liter-${dv.id}`}
              label="Litres (L)"
              required
              value={ravForm.n_liter}
              onChange={(v) => onUpdateForm({ n_liter: v })}
            />
            <NumericField
              id={`kilometrage-${dv.id}`}
              label="Kilométrage (km)"
              value={ravForm.kilometrage}
              onChange={(v) => onUpdateForm({ kilometrage: v })}
            />
          </div>

          <div>
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">
              Photos ({(["vehicule_avant", "vehicule_apres", "pompe"] as TypePhoto[]).filter((t) =>
                ravForm.photos[t] != null || photos?.some((p) => p.type === t)
              ).length}/3)
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {(["vehicule_avant", "vehicule_apres", "pompe"] as TypePhoto[]).map((type) => (
                <PhotoInput
                  key={type}
                  dvId={dv.id}
                  type={type}
                  file={ravForm.photos[type] ?? null}
                  existingUrl={photos?.find((p) => p.type === type)?.url ?? null}
                  onChange={(file) => onUpdatePhoto(type, file)}
                />
              ))}
            </div>
          </div>

          <div className="pt-2">
            <button
              onClick={onEnvoyer}
              disabled={isSaving || !canEnvoyer}
              title={!canEnvoyer ? "Saisissez le montant, les litres (L) et au moins une photo" : undefined}
              className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 bg-gradient-to-r from-green-500 to-teal-600 text-white rounded-xl hover:from-green-600 hover:to-teal-700 transition-all shadow text-sm font-medium disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isSaving ? "Envoi en cours…" : "Envoyer ce ravitaillement"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Small presentational helpers
// ---------------------------------------------------------------------------

function AmountCell({ label, value, unit }: { label: string; value?: number; unit: string }) {
  return (
    <div>
      <p className="text-xs text-gray-400">{label}</p>
      <p className="font-semibold text-gray-900">
        {value != null ? `${toNumber(value).toLocaleString("fr-FR")} ${unit}` : "—"}
      </p>
    </div>
  );
}

function NumericField({
  id,
  label,
  value,
  onChange,
  required,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium text-gray-600 mb-1">
        {label}{required && <span className="text-red-500 ml-0.5">*</span>}
      </label>
      <input
        id={id}
        type="number"
        min="0"
        step="any"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="0"
        className="w-full px-3 py-2.5 border border-gray-300 rounded-xl text-sm focus:ring-2 focus:ring-teal-500 focus:border-teal-500 outline-none transition-all"
      />
    </div>
  );
}

function PhotoInput({
  dvId,
  type,
  file,
  existingUrl,
  onChange,
}: {
  dvId: string;
  type: TypePhoto;
  file: File | null;
  existingUrl?: string | null;
  onChange: (f: File | null) => void;
}) {
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const label      = PHOTO_LABELS[type];
  const previewUrl = file ? URL.createObjectURL(file) : null;
  const displayUrl = previewUrl ?? existingUrl ?? null;
  const isExisting = !previewUrl && !!existingUrl;
  const inputId    = `photo-${dvId}-${type}`;

  return (
    <div>
      {lightboxUrl && <Lightbox url={lightboxUrl} onClose={() => setLightboxUrl(null)} />}
      <label className="block text-xs font-medium text-gray-600 mb-1">{label}</label>
      {displayUrl ? (
        <>
          <button
            type="button"
            onClick={() => setLightboxUrl(displayUrl)}
            className={`block w-full h-28 rounded-xl overflow-hidden cursor-zoom-in ${
              isExisting ? "border border-gray-200" : "border border-teal-400 bg-teal-50"
            }`}
          >
            <img src={displayUrl} alt={label} className="w-full h-full object-cover" />
          </button>
          <div className="flex mt-1">
            <label
              htmlFor={inputId}
              className="flex-1 text-xs text-center text-teal-600 hover:text-teal-800 cursor-pointer"
            >
              {isExisting ? "Remplacer" : "Modifier"}
            </label>
            {!isExisting && (
              <button
                type="button"
                onClick={() => onChange(null)}
                className="flex-1 text-xs text-center text-red-500 hover:text-red-700"
              >
                Supprimer
              </button>
            )}
          </div>
          {isExisting && (
            <p className="text-xs text-center text-gray-400 mt-0.5">Photo existante — conservée</p>
          )}
        </>
      ) : (
        <label
          htmlFor={inputId}
          className="flex flex-col items-center justify-center w-full h-28 rounded-xl border-2 border-dashed border-gray-300 bg-gray-50 hover:border-teal-400 hover:bg-teal-50 cursor-pointer transition-colors"
        >
          <div className="flex flex-col items-center gap-1 text-gray-400">
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
            <span className="text-xs">Ajouter</span>
          </div>
        </label>
      )}
      <input
        id={inputId}
        type="file"
        accept="image/*"
        className="sr-only"
        onChange={(e) => onChange(e.target.files?.[0] ?? null)}
      />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Lightbox
// ---------------------------------------------------------------------------

function Lightbox({ url, onClose }: { url: string; onClose: () => void }) {
  // Keyboard: Escape ferme
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  // Android back button: pousse un état history pour intercepter le retour
  useEffect(() => {
    window.history.pushState({ photo: true }, "");
    const handlePop = () => onClose();
    window.addEventListener("popstate", handlePop);
    return () => window.removeEventListener("popstate", handlePop);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 bg-black/90 flex items-center justify-center"
      style={{ zIndex: 9998 }}
      onClick={onClose}
    >
      {/* Bouton X — fixed pour rester visible même si l'image est grande */}
      <button
        type="button"
        onClick={onClose}
        className="fixed top-2.5 right-2.5 flex items-center justify-center rounded-full bg-white/20 hover:bg-white/35 active:bg-white/50 transition-colors text-white"
        style={{ zIndex: 9999, width: 44, height: 44 }}
        aria-label="Fermer"
      >
        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
      <img
        src={url}
        alt="Photo agrandie"
        className="max-w-full max-h-full object-contain"
        style={{ touchAction: "pinch-zoom", userSelect: "none", transform: "scale(1)" }}
        onClick={(e) => e.stopPropagation()}
      />
    </div>
  );
}
