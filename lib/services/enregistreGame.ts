import 'server-only';

import type { Database, Game, Player } from '@/lib/db/entities';
import { newId } from '@/lib/db/store';
import { rewardForGame } from '@/lib/domain/economy';
import type { Placement } from '@/lib/domain/types';
import { appliqueCartesEnAttente, regleCartesSansAttendre, utiliseJoker, type CarteAppliquee } from './effects';
import { facteurGain } from './evenements';
import { recomputeGame } from './league';
import { audit, credit } from './ledger';
import { verifieFinisseur } from './packs';

/** Ce qu'une game enregistrée a donné. */
export interface GameEnregistree {
  game: Game;
  reward: ReturnType<typeof rewardForGame>;
  payout: number;
  cartes: CarteAppliquee[];
  finisseur: boolean;
}

/**
 * Enregistre une game pour un joueur — à la saisie, ou à la fin d'une session
 * pour la meilleure de ses games mises de côté (`regleSessionsEchues`). Les
 * vérifications (limite, Joker gardé, streameuse) sont faites par l'appelant.
 *
 * La carte active du joueur tombe sur cette game et se consomme ; le score et
 * les flocons se calculent ici. Avec le Joker, la game est passée : ni points,
 * ni flocons, ni carte, qui attend la suivante. À appeler dans une transaction.
 */
export function enregistreGame(
  db: Database,
  player: Player,
  saisie: {
    kills: number;
    placement: Placement;
    note?: string | null;
    meilleurKills?: number | null;
    joker?: boolean;
    /** L'heure de la game ; maintenant si absente. */
    quand?: string;
  },
  auteur: string,
): GameEnregistree {
  const quand = saisie.quand ?? new Date().toISOString();
  const game: Game = {
    id: newId(),
    playerId: player.id,
    kills: saisie.kills,
    placement: saisie.placement,
    bonusPoints: 0,
    skipped: false,
    score: 0,
    note: saisie.note ?? null,
    playedAt: quand,
    createdAt: new Date().toISOString(),
    applied: [],
  };
  db.games.push(game);

  if (saisie.joker) {
    // Le Joker : la game reste visible, mais ne compte pas. Rien d'autre ne
    // se règle dessus.
    game.skipped = true;
    recomputeGame(db, game);
    const joker = utiliseJoker(db, game)!;
    audit(db, auteur, 'GAME_JOKER', player.id, `${game.kills} kills — Joker joué : la game ne compte pas`);
    return { game, reward: rewardForGame(0, null), payout: 0, cartes: [joker], finisseur: false };
  }
  recomputeGame(db, game);

  // La carte active de ce joueur tombe maintenant, et disparaît.
  const cartes = appliqueCartesEnAttente(db, game, { meilleurKills: saisie.meilleurKills ?? null });

  const reward = rewardForGame(game.kills, game.placement);
  // Une Manne double les flocons de cette game ; un évènement « flocons
  // doublés » en cours s'applique à tout le monde, et se cumule avec elle :
  // elle est personnelle et consommée, lui est collectif et gratuit.
  const payout = Math.round(reward.total * cartes.facteurFlocons * facteurGain(db));
  credit(db, player.id, payout, 'GAME', game.id);

  // La dernière game de la saison vaut un pack Finisseur, mis en file.
  const finisseur = verifieFinisseur(db, player.id);

  // Ce qui n'attend pas une nouvelle game se règle : une carte qui relève une
  // game déjà jouée, et, si c'était sa dernière game, celles qui attendaient
  // encore une prochaine.
  const suite = regleCartesSansAttendre(db, player.id);
  const toutes = [...cartes.cartes, ...suite];

  audit(
    db,
    auteur,
    'GAME_ENREGISTREE',
    player.id,
    `${game.kills} kills — ${game.score} pts${
      toutes.length ? ` — cartes : ${toutes.map((c) => `${c.nom} (${c.resultat})`).join(', ')}` : ''
    }`,
  );

  return { game, reward, payout, cartes: toutes, finisseur: finisseur !== null };
}
