import { TableauDeBord, type DonVue, type ProchainPalier, type SubVue } from '@/components/admin/TableauDeBord';
import { PaliersSubs, blason, paliersEnCours } from '@/components/SubsBanner';
import { exigeRole } from '@/lib/auth/acces';
import { chaineDeLaLigue, isTwitchEnabled } from '@/lib/auth/twitch';
import { getStore } from '@/lib/db/store';
import { estLaStreameuse } from '@/lib/domain/streameuse';
import { boostersParLigne, DONATEUR_ANONYME, persoEnAttente } from '@/lib/domain/twitchSubs';
import { evenementsActifs } from '@/lib/services/evenements';
import { boostersCadeauDonnes, reserveHorsLigue, SOURCE_HORS_LIGUE } from '@/lib/services/packs';
import { etatSubsTwitch } from '@/lib/services/twitchSubs';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Tableau de bord — Modération' };

/** Assez de registre pour une saison de subs. */
const REGISTRE = 5000;

/** L'état du branchement Twitch, sans faire attendre l'écran plus de deux secondes. */
async function twitchBranche(): Promise<boolean | null> {
  if (!isTwitchEnabled()) return null;
  const etat = await Promise.race([
    etatSubsTwitch().catch(() => null),
    new Promise<null>((fin) => setTimeout(() => fin(null), 2000)),
  ]);
  return etat ? etat.branche : null;
}

/**
 * Le tableau de bord de la modération : les chiffres de la saison, les
 * boosters cadeau à donner, le fil des subs et les paliers. Les données sont
 * lues ici ; l'écran les raconte (`components/admin/TableauDeBord`).
 */
export default async function AdminAccueilPage() {
  await exigeRole('admin');
  const store = getStore();
  const chaine = chaineDeLaLigue();

  const [ligue, registre, branche] = await Promise.all([
    store.read((db) => {
      const pseudoDe = new Map(db.players.map((p) => [p.id, p.pseudo]));
      const enFile = new Map<string, number>();
      const horsLigue = new Set(db.players.filter((p) => p.horsLigue).map((p) => p.id));
      for (const p of db.packsDus) {
        if (p.packId === 'perso' && p.joueurId && p.ouvertureId === null) {
          enFile.set(p.joueurId, (enFile.get(p.joueurId) ?? 0) + 1);
        }
      }
      const actifs = db.players.filter((p) => p.active);
      return {
        joueurs: {
          inscrits: actifs.length,
          // Comme le filtre de l'écran des joueurs : la streameuse ne joue pas.
          sansPseudo: actifs.filter((p) => !p.activisionId && !p.horsLigue && !estLaStreameuse(p, chaine)).length,
        },
        receveurs: actifs
          .filter((p) => !p.horsLigue && !estLaStreameuse(p, chaine))
          .map((p) => ({ id: p.id, pseudo: p.pseudo, boostersPerso: enFile.get(p.id) ?? 0 }))
          .sort((a, b) => a.pseudo.localeCompare(b.pseudo, 'fr')),
        // Tous les comptes Twitch connus, actifs ou non : un compte désactivé
        // n'est pas « pas sur le site ».
        twitchIds: db.players.map((p) => p.twitchId).filter((id): id is string => Boolean(id)),
        donnes: [...boostersCadeauDonnes(db)],
        // Les boosters des comptes qui ne jouent pas : une réserve à part (17/11/2026).
        horsLigue: reserveHorsLigue(db),
        pseudosHorsLigue: db.players
          .filter((p) => p.horsLigue)
          .map((p) => [SOURCE_HORS_LIGUE + p.id, p.pseudo] as [string, string]),
        dons: (() => {
          // Un booster gagné en duel (30/11/2026) : à l'heure du duel.
          const parDuel = new Map(
            db.batailles.filter((b) => b.boosterCadeau).map((b) => [b.boosterCadeau!.packDuId, b.resolueA ?? b.creeeA]),
          );
          return db.packsDus
            .filter((p) => p.donDe)
            .map((p) => ({
              id: p.id,
              le: parDuel.get(p.id) ?? p.creeA,
              joueur: pseudoDe.get(p.joueurId ?? '') ?? '?',
              donDe: p.donDe!,
              duel: parDuel.has(p.id),
            }))
            .sort((a, b) => b.le.localeCompare(a.le))
            .slice(0, 200);
        })(),
        enDuel: Object.fromEntries(
          Object.entries(db.config.boostersEnDuel ?? {}).map(([cle, s]) => [cle, s.nombre]),
        ),
        totalSubs: db.config.totalSubs,
        evenements: evenementsActifs(db),
        aOuvrir: {
          perso: db.packsDus.filter(
            (p) => p.packId === 'perso' && p.joueurId && !horsLigue.has(p.joueurId) && p.ouvertureId === null,
          ).length,
          ligue: db.packsDus.filter((p) => p.joueurId === null && p.ouvertureId === null).length,
        },
      };
    }),
    store.subsTwitch(REGISTRE),
    twitchBranche(),
  ]);

  const inscrits = new Set(ligue.twitchIds);
  const donateurs = [...persoEnAttente(registre, inscrits, new Map(ligue.donnes)), ...ligue.horsLigue];
  const pseudoTwitch = new Map<string | null, string>([
    ...registre.map((s) => [s.twitchId, s.pseudo] as [string | null, string]),
    [DONATEUR_ANONYME, 'Anonyme'],
    ...ligue.pseudosHorsLigue,
  ]);
  const gagnes = boostersParLigne(registre);
  const subs: SubVue[] = registre.map((s) => ({
    id: s.id,
    le: s.le,
    genre: s.genre,
    pseudo: s.pseudo,
    nombre: s.nombre,
    niveau: s.niveau,
    inscrit: s.twitchId === null ? null : inscrits.has(s.twitchId),
    boosters: gagnes.get(s.id) ?? 0,
  }));
  const dons: DonVue[] = ligue.dons.map((d) => ({
    id: d.id,
    le: d.le,
    joueur: d.joueur,
    donateur: pseudoTwitch.get(d.donDe) ?? 'quelqu’un hors du site',
    duel: d.duel,
  }));
  const paliers = paliersEnCours(ligue.totalSubs, ligue.evenements);
  const plusProche = [...paliers].sort((a, b) => a.remaining - b.remaining)[0];
  const prochain: ProchainPalier | null = plusProche
    ? { label: plusProche.label, remaining: plusProche.remaining, progress: plusProche.progress, ...blason(plusProche) }
    : null;

  return (
    <TableauDeBord
      subs={subs}
      donateurs={donateurs}
      dons={dons}
      enDuel={ligue.enDuel}
      receveurs={ligue.receveurs}
      totalSubs={ligue.totalSubs}
      prochain={prochain}
      paliers={<PaliersSubs totalSubs={ligue.totalSubs} evenements={ligue.evenements} />}
      joueurs={ligue.joueurs}
      aOuvrir={ligue.aOuvrir}
      twitchBranche={branche}
      maintenant={new Date().toISOString()}
    />
  );
}
