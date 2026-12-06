import { AppDataSource } from '../config/database'
import { Vehicule } from '../entities/Vehicule'

function repo() {
  return AppDataSource.getRepository(Vehicule)
}

export class VehiculeService {
  /**
   * Liste des véhicules + état du compteur d'après leur dernier ravitaillement
   * (ligne de demande ravitaillée ou validée la plus récente) :
   * compteur_disponible = true si un kilométrage y a été saisi, false sinon,
   * null si le véhicule n'a encore aucun ravitaillement.
   * Source : demande_vehicules (kilométrage nullable) et non le journal
   * ravitaillements_vehicules, où un compteur vide est enregistré à 0.
   */
  async findAll() {
    const [vehicules, derniers] = await Promise.all([
      repo().find({ order: { zone: 'ASC', vehicule: 'ASC' } }),
      AppDataSource.query(
        `SELECT t.vehicule_id, t.kilometrage
           FROM (
             SELECT dv.vehicule_id, dv.kilometrage,
                    ROW_NUMBER() OVER (PARTITION BY dv.vehicule_id ORDER BY dv.created_at DESC, dv.id DESC) AS rn
               FROM demande_vehicules dv
              WHERE dv.statut IN ('ravitaille', 'valide')
           ) t
          WHERE t.rn = 1`
      ) as Promise<{ vehicule_id: number; kilometrage: string | null }[]>,
    ])

    const compteurParVehicule = new Map<number, boolean>(
      derniers.map((d) => [Number(d.vehicule_id), d.kilometrage !== null])
    )
    return vehicules.map((v) => ({
      ...v,
      compteur_disponible: compteurParVehicule.has(v.id) ? compteurParVehicule.get(v.id)! : null,
    }))
  }

  async findById(id: number | string) {
    return repo().findOne({ where: { id: Number(id) } })
  }

  async create(data: {
    vehicule: string
    matricule: string
    utilisation_affectation: string
    chauffeur_responsable?: string | null
    zone: string
    centre?: string | null
  }) {
    const v = repo().create({
      vehicule: data.vehicule.trim(),
      matricule: data.matricule.trim(),
      utilisation_affectation: data.utilisation_affectation.trim(),
      chauffeur_responsable: data.chauffeur_responsable ?? null,
      zone: data.zone.trim(),
      centre: data.centre ?? null,
    })
    return repo().save(v)
  }

  async update(id: number | string, fields: Partial<Vehicule>) {
    await repo().update(Number(id), fields)
    return repo().findOne({ where: { id: Number(id) } })
  }

  async delete(id: number | string): Promise<boolean> {
    const result = await repo().delete(Number(id))
    return (result.affected ?? 0) > 0
  }
}
