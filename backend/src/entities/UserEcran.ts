import { Entity, PrimaryColumn } from 'typeorm'

/** Écran visible par un compte (page « Permissions »). Admin / MENAGER : aucune ligne, ils voient tout. */
@Entity('user_ecrans')
export class UserEcran {
  @PrimaryColumn({ name: 'user_id', type: 'varchar', length: 36 })
  user_id!: string

  @PrimaryColumn({ type: 'varchar', length: 30 })
  ecran!: string
}
