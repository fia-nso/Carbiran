-- =====================================================================
-- Carbiran — Migration « motif de déblocage, permissions, auditeur »
-- Base : MySQL 8.0, schéma `carbiran`
-- Correspond aux entités : DeblocageSignature, UserEcran, Notification.message (TEXT).
--
-- QUAND : application ARRÊTÉE, APRÈS sauvegarde, AVANT de démarrer la
--         nouvelle version du backend.
--   /!\ Démarrer le nouveau backend AVANT ce script ferait SUPPRIMER puis
--       recréer la colonne notifications.message par `synchronize`
--       (tous les textes des notifications seraient perdus). L'étape 3
--       ci-dessous fait la même modification SANS perte (MODIFY).
-- RÉ-EXÉCUTABLE : oui. Chaque étape vérifie si elle a déjà été faite ;
--   les écrans ne sont initialisés qu'une seule fois (table vide), donc un
--   nouveau passage n'écrase jamais des permissions modifiées depuis.
-- APRÈS : `npm run schema:check` dans backend doit afficher « 0 requête ».
--
-- Lancer sous Windows (cmd), depuis le dossier de ce fichier :
--   mysql -u <user> -p --default-character-set=utf8mb4 carbiran < migration_2026-12_deblocages_permissions.sql
-- ou phpMyAdmin : base carbiran > Importer > ce fichier (jeu de caractères utf-8).
--
-- 0. Sauvegarde (cmd, pas dans ce script) :
--    mysqldump --single-transaction --routines --triggers -u <user> -p carbiran > carbiran_avant_permissions.sql
-- =====================================================================

SET NAMES utf8mb4;

-- ---------------------------------------------------------------------
-- 1. Déblocages de signature (qui, quand, quelle case, signature de qui,
--    circuits, motif). Types IDENTIQUES à l'entité DeblocageSignature,
--    noms d'index compris (sinon synchronize les recrée).
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `deblocages_signature` (
  `id`                 varchar(36)  NOT NULL,
  `demande_id`         varchar(36)  NOT NULL,
  `role_debloque`      varchar(50)  NOT NULL,
  `signataire_id`      varchar(36)  NULL,
  `signataire_email`   varchar(255) NULL,
  `debloque_par_id`    varchar(36)  NULL,
  `debloque_par_email` varchar(255) NULL,
  `qualite`            varchar(10)  NOT NULL,
  `circuits`           json         NOT NULL,
  `motif`              varchar(500) NOT NULL,
  `source_log_id`      int          NULL,
  `created_at`         datetime(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX `IDX_4d381ff23d829daec0373ea274` (`demande_id`),
  UNIQUE INDEX `IDX_9b374260a189e167e9d5cc50a8` (`source_log_id`),
  PRIMARY KEY (`id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- 1 bis. Reprise des déblocages déjà faits (journal activity_logs, action DEBLOCAGE).
--   La date affichée est celle du journal. source_log_id (unique) empêche
--   tout doublon si le script est relancé.
INSERT IGNORE INTO `deblocages_signature`
  (`id`, `demande_id`, `role_debloque`, `signataire_id`, `signataire_email`,
   `debloque_par_id`, `debloque_par_email`, `qualite`, `circuits`, `motif`,
   `source_log_id`, `created_at`)
SELECT
  UUID(),
  COALESCE(l.`metadata`->>'$.demande_id', l.`target_id`),
  l.`metadata`->>'$.role_debloque',
  l.`metadata`->>'$.signataire_absent.id',
  l.`metadata`->>'$.signataire_absent.email',
  COALESCE(l.`metadata`->>'$.debloque_par.id', l.`user_id`),
  COALESCE(l.`metadata`->>'$.debloque_par.email', l.`user_email`),
  l.`metadata`->>'$.qualite',
  COALESCE(JSON_EXTRACT(l.`metadata`, '$.circuits'), JSON_ARRAY('situation', 'bons')),
  LEFT(COALESCE(l.`metadata`->>'$.motif', ''), 500),
  l.`id`,
  l.`created_at`
FROM `activity_logs` l
WHERE l.`action` = 'DEBLOCAGE'
  AND l.`metadata`->>'$.role_debloque' IS NOT NULL
  AND l.`metadata`->>'$.qualite' IS NOT NULL;

-- ---------------------------------------------------------------------
-- 2. Écrans visibles par compte (page Permissions).
--    Admin et MENAGER : aucune ligne, ils voient toujours tout.
-- ---------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `user_ecrans` (
  `user_id` varchar(36) NOT NULL,
  `ecran`   varchar(30) NOT NULL,
  PRIMARY KEY (`user_id`, `ecran`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

-- ---------------------------------------------------------------------
-- 3. notifications.message : varchar(255) -> TEXT, SANS perte de données
--    (un message de déblocage avec son motif dépasse 255 caractères).
-- ---------------------------------------------------------------------
ALTER TABLE `notifications` MODIFY `message` text NOT NULL;

-- ---------------------------------------------------------------------
-- 4. Compte Auditeur — « Chef Département Audit et contrôle interne »
--    Rôle `auditeur` : mêmes écrans et mêmes données que la DF, ne signe
--    jamais, aucune notification, aucun mail (notification_email NULL).
--    Mot de passe de départ : rimatel2026 (hash bcrypt ci-dessous).
-- ---------------------------------------------------------------------
INSERT INTO `users` (`id`, `email`, `password_hash`, `role`, `nom`, `prenom`,
                     `departement`, `circuit_role`, `centre`, `notification_email`)
SELECT UUID(), 'audit@rimatel.mr',
       '$2b$10$j5ma9k0C8oA/oNcYh0aKG.lWrYlCdNPn3Ujhk.7FnMS4oafej8.Pq',
       'auditeur', NULL, NULL, NULL, NULL, NULL, NULL
FROM DUAL
WHERE NOT EXISTS (SELECT 1 FROM `users` WHERE `email` = 'audit@rimatel.mr');

-- ---------------------------------------------------------------------
-- 5. Écrans de départ : chaque compte reçoit EXACTEMENT les écrans qu'il
--    voit aujourd'hui (même table que ecransParDefaut, backend/src/lib/ecrans.ts) :
--      DG (signataire / directeur_general) : tous les écrans
--      DT (signataire / directeur_technique) : ravitaillements, demandes, situations
--      autres signataires (DF, DC…), chef_departement, chef_de_cours, auditeur :
--        demandes, situations
--      dmg : dashboard, vehicules, ravitaillements
--      tous les autres rôles (station, Achat, viewer, assistant…) : demandes
--    Une seule instruction, exécutée seulement si la table est encore vide.
-- ---------------------------------------------------------------------
INSERT INTO `user_ecrans` (`user_id`, `ecran`)
SELECT u.`id`, e.`ecran`
FROM `users` u
JOIN (
  SELECT 'dashboard' AS ecran UNION ALL SELECT 'vehicules' UNION ALL SELECT 'ravitaillements'
  UNION ALL SELECT 'demandes' UNION ALL SELECT 'situations' UNION ALL SELECT 'rapport_conso'
) e ON (
  CASE
    WHEN u.`role` IN ('Admin', 'MENAGER') THEN FALSE
    WHEN u.`role` = 'signataire' AND u.`circuit_role` = 'directeur_general' THEN TRUE
    WHEN u.`role` = 'signataire' AND u.`circuit_role` = 'directeur_technique'
      THEN e.`ecran` IN ('ravitaillements', 'demandes', 'situations')
    WHEN u.`role` IN ('signataire', 'chef_departement', 'chef_de_cours', 'auditeur')
      THEN e.`ecran` IN ('demandes', 'situations')
    WHEN u.`role` = 'dmg' THEN e.`ecran` IN ('dashboard', 'vehicules', 'ravitaillements')
    ELSE e.`ecran` = 'demandes'
  END
)
WHERE NOT EXISTS (SELECT 1 FROM `user_ecrans`);

-- 5 bis. Auditeur créé après une première initialisation : ses écrans (comme la DF).
INSERT IGNORE INTO `user_ecrans` (`user_id`, `ecran`)
SELECT u.`id`, e.`ecran`
FROM `users` u
JOIN (SELECT 'demandes' AS ecran UNION ALL SELECT 'situations') e
WHERE u.`email` = 'audit@rimatel.mr'
  AND NOT EXISTS (SELECT 1 FROM `user_ecrans` x WHERE x.`user_id` = u.`id`);

-- ---------------------------------------------------------------------
-- 6. Contrôles (à lire, ne modifient rien)
-- ---------------------------------------------------------------------
-- 6.1 Écrans par compte (Admin / MENAGER : « tous (rôle) »)
SELECT u.`email`, u.`role`, u.`circuit_role`,
       CASE WHEN u.`role` IN ('Admin', 'MENAGER') THEN 'tous (rôle)'
            ELSE COALESCE(GROUP_CONCAT(ue.`ecran` ORDER BY FIELD(ue.`ecran`,
                 'dashboard','vehicules','ravitaillements','demandes','situations','rapport_conso')
                 SEPARATOR ', '), 'AUCUN') END AS ecrans
FROM `users` u
LEFT JOIN `user_ecrans` ue ON ue.`user_id` = u.`id`
GROUP BY u.`id`, u.`email`, u.`role`, u.`circuit_role`
ORDER BY u.`role`, u.`email`;

-- 6.2 Déblocages : journal vs table (les deux nombres doivent être égaux)
SELECT
  (SELECT COUNT(*) FROM `activity_logs` WHERE `action` = 'DEBLOCAGE') AS deblocages_journal,
  (SELECT COUNT(*) FROM `deblocages_signature`)                       AS deblocages_table;

-- 6.3 Compte auditeur
SELECT `email`, `role`, `notification_email` FROM `users` WHERE `email` = 'audit@rimatel.mr';
