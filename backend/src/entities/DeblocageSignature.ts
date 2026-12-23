import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, Index } from 'typeorm'

/**
 * Un déblocage de signature (DG ou Cellule) sur une demande : qui, quand,
 * quelle case, la signature de qui, sur quels circuits, et le motif.
 * Écrit dans la même transaction que les signatures posées.
 * Affiché en tête de la situation et des bons (écran, impression, page publique).
 */
@Entity('deblocages_signature')
export class DeblocageSignature {
  @PrimaryGeneratedColumn('uuid')
  id!: string

  @Index()
  @Column({ name: 'demande_id', type: 'varchar', length: 36 })
  demande_id!: string

  /** Case débloquée (chef_departement, directeur_technique, chef_cellule, directeur_general…). */
  @Column({ name: 'role_debloque', type: 'varchar', length: 50 })
  role_debloque!: string

  /** Compte dont la signature a été posée. */
  @Column({ name: 'signataire_id', type: 'varchar', length: 36, nullable: true })
  signataire_id!: string | null

  @Column({ name: 'signataire_email', type: 'varchar', nullable: true })
  signataire_email!: string | null

  @Column({ name: 'debloque_par_id', type: 'varchar', length: 36, nullable: true })
  debloque_par_id!: string | null

  @Column({ name: 'debloque_par_email', type: 'varchar', nullable: true })
  debloque_par_email!: string | null

  /** 'DG' ou 'CELLULE'. */
  @Column({ type: 'varchar', length: 10 })
  qualite!: string

  /** Circuits signés par ce déblocage : ['situation'], ['bons'] ou les deux. */
  @Column({ type: 'json' })
  circuits!: string[]

  @Column({ type: 'varchar', length: 500 })
  motif!: string

  /** Ligne activity_logs (DEBLOCAGE) correspondante : rend la reprise de l'historique rejouable. */
  @Column({ name: 'source_log_id', type: 'int', nullable: true, unique: true })
  source_log_id!: number | null

  @CreateDateColumn()
  created_at!: Date
}
