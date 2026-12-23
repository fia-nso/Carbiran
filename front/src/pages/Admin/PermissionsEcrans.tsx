import { useState } from "react";
import { ECRANS, LIBELLES_ECRANS, voitToutParRole } from "@/lib/ecrans";
import type { Ecran } from "@/lib/ecrans";

/**
 * Bloc « Permissions » des fenêtres de création / modification d'un compte
 * (Admin uniquement) : une case par écran visible. Les actions (signer,
 * valider, approuver, saisie station) restent liées au rôle ; le périmètre
 * département / centre du rôle s'applique toujours.
 */
export default function PermissionsEcrans({
  role,
  value,
  onChange,
  defautOuvert = false,
}: {
  role: string;
  value: Ecran[];
  onChange: (ecrans: Ecran[]) => void;
  defautOuvert?: boolean;
}) {
  const [ouvert, setOuvert] = useState(defautOuvert);
  const toutParRole = voitToutParRole(role);
  const coches = toutParRole ? [...ECRANS] : value;

  function basculer(ecran: Ecran) {
    const set = new Set(value);
    if (set.has(ecran)) set.delete(ecran);
    else set.add(ecran);
    onChange(ECRANS.filter((e) => set.has(e)));
  }

  return (
    <div className="border border-gray-200 rounded-xl">
      <button
        type="button"
        onClick={() => setOuvert((o) => !o)}
        aria-expanded={ouvert}
        className="w-full flex items-center justify-between px-4 py-3 text-sm font-medium text-gray-800 hover:bg-gray-50 rounded-xl"
      >
        <span>
          Permissions — écrans visibles{" "}
          <span className="text-gray-500 font-normal">({coches.length}/{ECRANS.length})</span>
        </span>
        <span aria-hidden="true">{ouvert ? "▲" : "▼"}</span>
      </button>

      {ouvert && (
        <div className="px-4 pb-4 space-y-3">
          {toutParRole ? (
            <p className="text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded-lg px-3 py-2">
              Admin et MENAGER voient toujours tous les écrans (non modifiable).
            </p>
          ) : (
            <p className="text-xs text-gray-600">
              Cases pré-cochées selon le rôle. Un écran décoché disparaît du menu et ses données sont refusées
              par le serveur. Le périmètre du rôle (département, centre) s'applique toujours.
            </p>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {ECRANS.map((ecran) => (
              <label
                key={ecran}
                className={`flex items-center gap-2 text-sm px-3 py-2 rounded-lg border ${
                  toutParRole ? "border-gray-100 bg-gray-50 text-gray-500" : "border-gray-200 hover:bg-gray-50 cursor-pointer"
                }`}
              >
                <input
                  type="checkbox"
                  checked={coches.includes(ecran)}
                  disabled={toutParRole}
                  onChange={() => basculer(ecran)}
                  className="h-4 w-4 accent-green-600"
                />
                {LIBELLES_ECRANS[ecran]}
              </label>
            ))}
          </div>

          <p className="text-xs text-gray-500">
            Users, Logs, Centres et la page Permissions restent réservés à Admin. Signer, valider, approuver et
            la saisie station dépendent du rôle, pas de ces cases.
          </p>
        </div>
      )}
    </div>
  );
}
