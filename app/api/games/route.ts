import { NextResponse } from 'next/server';
import { chaineDeLaLigue } from '@/lib/auth/twitch';
import { estLaStreameuse } from '@/lib/domain/streameuse';
import { toResponse } from '@/lib/api/errors';
import { fail, guard, ok } from '@/lib/api/respond';
import { deleteGameSchema, gameSchema, updateGameSchema } from '@/lib/api/schemas';
import { getStore } from '@/lib/db/store';
import { getCard } from '@/lib/domain/catalog';
import { LIMITS } from '@/lib/security/ratelimit';
import { jokerDe } from '@/lib/services/effects';
import { enregistreGame } from '@/lib/services/enregistreGame';
import { gamesComptees, limiteDe, recomputeGame } from '@/lib/services/league';
import { corrigeGame, supprimeGame, type Correction } from '@/lib/services/corrections';
import { audit } from '@/lib/services/ledger';
import { doitAttendre, metEnAttente, regleSessionsEchues } from '@/lib/services/sessions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Enregistre une game.
 *
 * Réservé à la modération, comme sur la Summer Ligue : c'est le stream qui fait
 * foi, pas la déclaration du joueur. Le corps ne contient ni multiplicateur ni
 * bonus — ceux-ci ne peuvent naître que d'une carte de pack posée sur ce
 * joueur, et c'est **ici** qu'elle s'applique, puis se consomme. Le score et
 * les flocons gagnés sont calculés ici.
 *
 * La limite de games est celle de la saison, plus les créneaux qu'une carte
 * « Game supplémentaire » a donnés à ce joueur.
 *
 * Un membre de la modération qui joue peut saisir ses propres games : la
 * capture fait foi, le score se calcule ici, et le journal garde qui a saisi.
 *
 * Le Joker : si le joueur en garde un, la modération peut le servir sur cette
 * game. Elle est enregistrée, passée — ni points, ni flocons, ni carte active,
 * qui attend la game suivante — et le Joker est consommé.
 *
 * Passé le seuil de la saison (30 games, puis 60), la game est mise de côté :
 * la meilleure de la session comptera 2 h 30 après la première
 * (`lib/services/sessions.ts`). La réponse le dit (`enAttente`).
 */
export async function POST(request: Request): Promise<NextResponse> {
  const g = await guard(request, {
    scope: 'game-create',
    role: 'admin',
    limit: LIMITS.mutation,
    schema: gameSchema,
  });
  if (!g.ok) return g.response;

  try {
    const result = await getStore().transaction((db) => {
      // Les sessions échues d'abord : la meilleure game d'une session finie
      // compte avant celle qu'on saisit.
      regleSessionsEchues(db);
      const player = db.players.find((p) => p.id === g.body.playerId);
      if (!player) return { error: 'JOUEUR' as const };
      // La streameuse ne joue pas : quoi que propose l'écran, aucune game.
      if (estLaStreameuse(player, chaineDeLaLigue())) return { error: 'STREAMEUSE' as const };
      if (player.horsLigue) return { error: 'HORS_LIGUE' as const };

      if (gamesComptees(db, player.id) >= limiteDe(db, player)) return { error: 'LIMITE' as const };
      if (g.body.joker && !jokerDe(db, player.id)) return { error: 'JOKER' as const };
      const auteur = g.session?.sub ?? 'admin';

      // Passé le seuil de la saison (30, puis 60), une game par session : la
      // game est mise de côté, et la meilleure de la session comptera
      // (16/12/2026). Un Joker, lui, se joue tout de suite.
      if (!g.body.joker && doitAttendre(db, player.id)) {
        const session = metEnAttente(db, player, g.body, auteur);
        return { enAttente: { nombre: session.games.length, decideA: session.decideA } };
      }

      return enregistreGame(db, player, g.body, auteur);
    });

    if ('error' in result) {
      if (result.error === 'STREAMEUSE') {
        return fail('CONFLIT', 'La streameuse ne joue pas dans la ligue : aucune game ne lui est attribuée.');
      }
      if (result.error === 'HORS_LIGUE') {
        return fail('CONFLIT', 'Ce compte ne joue pas dans la ligue : décoche « ne joue pas » dans Modération → Joueurs.');
      }
      if (result.error === 'JOKER') return fail('CONFLIT', 'Ce joueur n’a pas de Joker à jouer.');
      return result.error === 'JOUEUR'
        ? fail('INTROUVABLE', 'Joueur introuvable.')
        : fail('CONFLIT', 'Ce joueur a atteint sa limite de games pour la saison.');
    }
    return ok(result);
  } catch (error) {
    return toResponse(error);
  }
}

/**
 * Corrige une game — ses kills, son placement —, la passe (elle ne compte
 * plus) ou modifie sa note.
 *
 * Une correction réécrit le score, relit les cartes de la game et ajuste ses
 * flocons (`corrigeGame`) : la capture était mal lue, la game doit valoir ce
 * qu'elle aurait valu. Un membre de la modération peut corriger ses propres
 * games, comme il les saisit : le score se calcule ici.
 *
 * Rétablir une game passée la fait compter de nouveau : on vérifie donc la
 * limite, comme à la saisie — sinon, passer puis rétablir aurait permis de
 * dépasser le nombre de games de la saison.
 */
export async function PATCH(request: Request): Promise<NextResponse> {
  const g = await guard(request, {
    scope: 'game-update',
    role: 'admin',
    limit: LIMITS.mutation,
    schema: updateGameSchema,
  });
  if (!g.ok) return g.response;

  const updated = await getStore().transaction((db) => {
    const game = db.games.find((x) => x.id === g.body.gameId);
    if (!game) return null;
    let correction: Correction | null = null;
    if (g.body.kills !== undefined || g.body.placement !== undefined) {
      const r = corrigeGame(db, g.session?.sub ?? 'admin', game.id, {
        kills: g.body.kills ?? game.kills,
        placement: g.body.placement !== undefined ? g.body.placement : game.placement,
      });
      if (r === 'INTROUVABLE') return null;
      if ('refus' in r) return r;
      correction = r;
    }
    if (g.body.skipped === undefined && g.body.note === undefined) return { game, correction };
    if (g.body.skipped === false && game.skipped) {
      // Une game qu'un Joker a annulée, ou qu'un Grand Dégel a supprimée,
      // reste hors du compte : la rétablir rendrait la carte sans effet.
      if (
        db.cartesEnAttente.some((c) => {
          const genre = getCard(c.cardId)?.effect.kind;
          return c.gameId === game.id && (genre === 'joker' || genre === 'supprime_pire');
        })
      ) {
        return 'JOKER' as const;
      }
      const joueur = db.players.find((p) => p.id === game.playerId);
      if (joueur && gamesComptees(db, joueur.id) >= limiteDe(db, joueur)) return 'LIMITE' as const;
    }
    if (g.body.skipped !== undefined) game.skipped = g.body.skipped;
    if (g.body.note !== undefined) game.note = g.body.note ?? null;
    recomputeGame(db, game);
    audit(db, g.session?.sub ?? 'admin', 'GAME_MODIFIEE', game.playerId, game.id);
    return { game, correction };
  });

  if (!updated) return fail('INTROUVABLE', 'Game introuvable.');
  if (updated === 'JOKER') return fail('CONFLIT', 'Cette game a été annulée par une carte (Joker ou Grand Dégel) : elle ne peut pas compter.');
  if (updated === 'LIMITE') return fail('CONFLIT', 'Ce joueur a déjà toutes ses games : celle-ci ne peut pas compter.');
  if ('refus' in updated) return fail('CONFLIT', updated.refus);
  return ok(updated);
}

/**
 * Supprime une game saisie par erreur : elle quitte le classement, les
 * flocons qu'elle a versés sont repris (jamais sous zéro), et sa carte est
 * rendue au joueur (`supprimeGame`).
 */
export async function DELETE(request: Request): Promise<NextResponse> {
  const g = await guard(request, {
    scope: 'game-delete',
    role: 'admin',
    limit: LIMITS.mutation,
    schema: deleteGameSchema,
  });
  if (!g.ok) return g.response;

  const resultat = await getStore().transaction((db) => supprimeGame(db, g.session?.sub ?? 'admin', g.body.gameId));
  if (resultat === 'INTROUVABLE') return fail('INTROUVABLE', 'Game introuvable.');
  if ('refus' in resultat) return fail('CONFLIT', resultat.refus);
  return ok({ supprimee: true, flocons: resultat.flocons, rendues: resultat.rendues, perdues: resultat.perdues });
}
