import { NextResponse } from 'next/server';
import { z } from 'zod';
import { guard, ok } from '@/lib/api/respond';
import { placementSchema, uuid } from '@/lib/api/schemas';
import type { Database, Game } from '@/lib/db/entities';
import { getStore, newId } from '@/lib/db/store';
import { GAME_LIMITS, MEILLEURE_DE_SESSION_MINUTES, placementPoints } from '@/lib/domain/rules';
import { appliqueCartesEnAttente, jokerDe, regleCartesSansAttendre } from '@/lib/services/effects';
import { recomputeGame } from '@/lib/services/league';
import { doitAttendre, sessionsDe } from '@/lib/services/sessions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const apercuSchema = z.object({
  placement: placementSchema,
  /** Les kills du meilleur tueur de la partie, toutes lignes de la capture comprises. */
  meilleurKills: z
    .number()
    .int()
    .min(GAME_LIMITS.minKills)
    .max(GAME_LIMITS.maxKills)
    .optional()
    .nullable(),
  lignes: z
    .array(
      z.object({
        playerId: uuid,
        kills: z.number().int().min(GAME_LIMITS.minKills).max(GAME_LIMITS.maxKills),
      }),
    )
    .max(8),
});

export interface ApercuLigne {
  playerId: string;
  /** Le score que la game aurait, carte active comprise. */
  score: number;
  /** La carte active du joueur, et ce qu'elle ferait sur cette game. */
  carte: { cardId: string; nom: string; points: number; resultat: string } | null;
  /** Vrai s'il garde un Joker : l'écran propose alors de ne pas compter cette game. */
  joker: boolean;
  /** Les kills de la game, carte comprise : Écho Lointain les remplace par ceux du meilleur. */
  kills: number;
  /**
   * Passé le seuil de la saison (16/12/2026) : la game sera mise de côté. Combien
   * le sont déjà dans sa session, et quand la meilleure comptera. Nul : elle compte tout de suite.
   */
  enAttente: { deja: number; decideA: string } | null;
}

/**
 * L'aperçu d'une saisie : ce que chaque game vaudrait, carte active comprise.
 *
 * La modération valide en connaissance de cause : une carte active tombe sur
 * la prochaine game du joueur et y est consommée. On rejoue donc exactement
 * l'enregistrement — création de la game, calcul, application de la carte —
 * sur une **copie** de la base, et l'on jette la copie. Rien n'est écrit, et
 * c'est le même code que la vraie saisie, donc le même résultat.
 */
export async function POST(request: Request): Promise<NextResponse> {
  const g = await guard(request, { scope: 'game-apercu', role: 'admin', schema: apercuSchema });
  if (!g.ok) return g.response;

  const apercus = await getStore().read((lecture) => {
    const db = structuredClone(lecture) as Database;
    const now = new Date().toISOString();
    return g.body.lignes.map((ligne): ApercuLigne => {
      // Au seuil : mise de côté, sans carte ni flocons ; la meilleure de la session comptera.
      if (doitAttendre(db, ligne.playerId)) {
        const session = sessionsDe(db, ligne.playerId).at(-1);
        const ouverte = session && Date.parse(session.decideA) > Date.now() ? session : null;
        return {
          playerId: ligne.playerId,
          score: ligne.kills + placementPoints(g.body.placement),
          carte: null,
          joker: false,
          kills: ligne.kills,
          enAttente: {
            deja: ouverte?.games.length ?? 0,
            decideA: ouverte?.decideA ?? new Date(Date.now() + MEILLEURE_DE_SESSION_MINUTES * 60_000).toISOString(),
          },
        };
      }
      const joker = jokerDe(db, ligne.playerId) !== null;
      const game: Game = {
        id: newId(),
        playerId: ligne.playerId,
        kills: ligne.kills,
        placement: g.body.placement,
        bonusPoints: 0,
        skipped: false,
        score: 0,
        note: null,
        playedAt: now,
        createdAt: now,
        applied: [],
      };
      db.games.push(game);
      recomputeGame(db, game);
      const cartes = appliqueCartesEnAttente(db, game, { meilleurKills: g.body.meilleurKills ?? null });
      // Comme à la vraie saisie : une carte qui relève une game déjà jouée
      // peut tomber sur celle-ci. On ne montre que ce qui la touche.
      const suite = regleCartesSansAttendre(db, ligne.playerId).filter((c) => c.gameId === game.id);
      const carte = cartes.cartes[0] ?? suite[0] ?? null;
      return {
        playerId: ligne.playerId,
        score: game.score,
        carte: carte ? { cardId: carte.cardId, nom: carte.nom, points: carte.points, resultat: carte.resultat } : null,
        joker,
        kills: game.kills,
        enAttente: null,
      };
    });
  });

  return ok({ apercus });
}
