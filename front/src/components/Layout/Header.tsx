import { useState, useEffect } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuthContext } from "@/context/AuthProvider";
import NotificationBell from "@/components/NotificationBell";
import { useWebNotifications } from "@/hooks/useWebNotifications";
import { isAuditeur as isAuditeurUser, isDMG as isDMGUser, peutEnregistrerSignature } from "@/lib/roles";
import { hasEcran } from "@/lib/ecrans";

const NAV_LINK =
  "bg-white/15 px-4 py-2 rounded-lg hover:bg-white/25 transition-all duration-200 hover:shadow-lg border border-white/10 hover:border-white/20 font-medium text-white/90 hover:text-white text-sm";

const MOBILE_NAV_LINK =
  "flex items-center px-4 py-3 min-h-[44px] rounded-lg hover:bg-white/15 transition-colors font-medium text-white text-base";

function getRoleLabel(
  role: string,
  departement?: string | null,
  circuitRole?: string | null,
  centre?: string | null
): string {
  if (role === "Admin" || role === "MENAGER")  return "Cellule CSÉ";
  if (role === "chef_de_cours") {
    const base = centre ? `Chef de centre ${centre}` : "Chef de centre";
    return departement ? `${base} — ${departement}` : base;
  }
  if (role === "responsable_station")          return centre ? `Superviseur/Station ${centre}` : "Superviseur/Station";
  if (role === "responsable_station_viewer")   return "Chef Département Achat";
  if (role === "signataire") {
    if (circuitRole === "directeur_technique")   return "Directeur Technique";
    if (circuitRole === "directeur_general")     return "Directeur Général";
    if (circuitRole === "directrice_financiere") return "Directrice Financière";
    if (circuitRole === "directeur_commercial")  return "Directeur Commercial";
    return "Signataire";
  }
  if (role === "chef_departement")
    return departement ? `Chef Département ${departement}` : "Chef Département";
  if (role === "dmg")                          return "DMG";
  if (role === "auditeur")                     return "Chef Département Audit et contrôle interne";
  return role;
}

export default function Header() {
  const { logout, user } = useAuthContext();
  const navigate = useNavigate();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const isAdminOrManager = user?.role === "Admin" || user?.role === "MENAGER";
  const isAdmin          = user?.role === "Admin";

  const { requestPermission } = useWebNotifications();
  useEffect(() => { if (isAdminOrManager) void requestPermission(); }, []);
  const isDG             = user?.role === "signataire" && user?.circuit_role === "directeur_general";
  const isDMG            = isDMGUser(user);
  // Ni le DMG ni l'auditeur ne reçoivent de notifications.
  const showBell         = !isDMG && !isAuditeurUser(user);
  const canCreateDemande = user?.role === "chef_de_cours" || user?.role === "chef_departement";

  // Menu : écrans cochés dans la page Permissions ; Users / Logs / Centres réservés à Admin ;
  // Nouvelle demande et Ma signature restent liés au rôle.
  const navLinks = (className: string, onClick?: () => void) => (
    <>
      {hasEcran(user, "dashboard") && (
        <Link to="/dashboard" className={className} onClick={onClick}>{isDG ? "Tableau de bord" : "Dashboard"}</Link>
      )}
      {hasEcran(user, "ravitaillements") && (
        <Link to="/ravitaillements" className={className} onClick={onClick}>Ravitaillements</Link>
      )}
      {hasEcran(user, "vehicules") && (
        <Link to="/vehicules" className={className} onClick={onClick}>Véhicules</Link>
      )}
      {isAdmin && (
        <>
          <Link to="/users"   className={className} onClick={onClick}>Users</Link>
          <Link to="/logs"    className={className} onClick={onClick}>Logs</Link>
          <Link to="/centres" className={className} onClick={onClick}>Centres</Link>
        </>
      )}
      {hasEcran(user, "demandes") && (
        <Link to="/demandes" className={className} onClick={onClick}>Demandes</Link>
      )}
      {canCreateDemande && hasEcran(user, "demandes") && (
        <Link to="/demandes/nouvelle" className={className} onClick={onClick}>Nouvelle demande</Link>
      )}
      {peutEnregistrerSignature(user) && (
        <Link to="/signature/upload" className={className} onClick={onClick}>Ma signature</Link>
      )}
      <Link to="/chpass" className={className} onClick={onClick}>Changer mot de passe</Link>
    </>
  );
  const roleLabel        = user ? getRoleLabel(user.role, user.departement, user.circuit_role, user.centre) : "";

  const handleLogout = async () => {
    try {
      await logout();
      navigate("/login");
    } catch (err) {
      console.error("Erreur lors de la deconnexion :", err);
    }
  };

  const closeMenu = () => setMobileMenuOpen(false);

  return (
    <header className="bg-gradient-to-r from-green-600 to-teal-700 text-white shadow-xl border-b border-green-500">
      <div className="container mx-auto px-4 py-3">
        <div className="flex justify-between items-center gap-3">
          {/* Logo */}
          <Link to="/" className="hover:opacity-90 transition-opacity min-w-0">
            <h1 className="text-lg sm:text-2xl font-bold tracking-tight leading-tight">Gestion Carburant</h1>
            <p className="hidden sm:block text-teal-100 text-sm font-medium">Parc vehicule et ravitaillement</p>
          </Link>

          {/* Desktop nav */}
          <div className="hidden lg:flex items-center space-x-3">
            <nav className="flex space-x-2">
              {navLinks(NAV_LINK)}
            </nav>

            {showBell && <NotificationBell />}

            <div className="h-8 w-px bg-white/20 mx-1" />

            {/* User info */}
            {user && (
              <div className="text-right hidden xl:block max-w-[13rem]">
                {/* Titre complet, passé à la ligne entre les mots si la place manque (jamais coupé par « … ») */}
                <p className="text-xs font-semibold text-teal-100 leading-tight">{roleLabel}</p>
              </div>
            )}

            <button
              onClick={handleLogout}
              className="bg-gradient-to-r from-green-700 to-teal-800 hover:from-green-600 hover:to-teal-700 text-white font-semibold px-4 py-2 rounded-lg transition-all duration-200 shadow-lg border border-white/10 flex items-center space-x-2 text-sm flex-shrink-0"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
              </svg>
              <span>Deconnexion</span>
            </button>
          </div>

          {/* Mobile : notification + hamburger */}
          <div className="flex lg:hidden items-center gap-2 flex-shrink-0">
            {showBell && <NotificationBell />}
            <button
              onClick={() => setMobileMenuOpen((prev) => !prev)}
              className="p-2 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 transition-colors"
              aria-label={mobileMenuOpen ? "Fermer le menu" : "Ouvrir le menu"}
              aria-expanded={mobileMenuOpen}
            >
              {mobileMenuOpen ? (
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              ) : (
                <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                </svg>
              )}
            </button>
          </div>
        </div>

        <div className="mt-3 w-full h-1 bg-gradient-to-r from-emerald-400 via-teal-500 to-green-600 rounded-full opacity-80" />
      </div>

      {/* Mobile menu */}
      {mobileMenuOpen && (
        <div className="lg:hidden border-t border-white/10 bg-gradient-to-b from-green-700 to-teal-800 px-4 py-2 space-y-0.5">
          {/* User info */}
          {user && (
            <div className="px-4 py-3 border-b border-white/10 mb-1">
              <p className="text-sm font-semibold text-teal-100">{roleLabel}</p>
            </div>
          )}

          {navLinks(MOBILE_NAV_LINK, closeMenu)}
          <div className="pt-2 border-t border-white/10">
            <button
              onClick={handleLogout}
              className="w-full flex items-center gap-2 px-4 py-3 min-h-[44px] rounded-lg bg-white/10 hover:bg-white/20 transition-colors font-medium text-white text-base"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
              </svg>
              Deconnexion
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
