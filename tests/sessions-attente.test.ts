import { describe, expect, it } from 'vitest';
import type { Database, Game } from '@/lib/db/entities';
import { emptyDatabase } from '@/lib/db/store';
import { MEILLEURE_DE_SESSION_MINUTES, parametresSaison } from '@/lib/domain/rules';
import { rattacheCompteTwitch } from '@/lib/services/comptes';
import { gamesComptees, gamesOf } from '@/lib/services/league';
import { nouvelleSaison } from '@/lib/services/saisons';
import { doitAttendre, metEnAttente, regleSessionsEchues, sessionsDe, sessionsEchues } from '@/lib/services/sessions';

/**
 * Une game par session, passé le seuil (16/12/2026) : les games saisies pour un
 * joueur à 30 games (60 en saison 2) sont mises de côté, et la meilleure de la
 * session compte 2 h 30 après la première ; les autres s'effacent.
 */

const T0 = Date.parse('2026-12-15T20:00:00.000Z');
const DELAI = MEILLEURE_DE_SESSION_MINUTES * 60_000;
const a = (minutes: number) => new Date(T0 + minutes * 60_000);

function ligue(jouees = 30) {
  const db = emptyDatabase();
  db.config.numero = 1;
  db.config.maxGamesPerPlayer = parametresSaison(1).games;
  const joueur = rattacheCompteTwitch(
    db,
    { id: 'tw-t', login: 'tharka', displayName: 'Tharka', avatarUrl: null, roleChaine: 'joueur' },
    [],
    { bienvenue: false },
  );
  for (let i = 0; i < jouees; i += 1) {
    const le = new Date(T0 - (jouees - i) * 3 * 3_600_000).toISOString();
    db.games.push({
      id: `g${i}`, playerId: joueur.id, kills: 5, placement: null, bonusPoints: 0, skipped: false,
      score: 5, note: null, playedAt: le, createdAt: le, applied: [],
    } satisfies Game);
  }
  return { db, joueur };
}

const derniere = (db: Database, id: string) =>
  gamesOf(db, id).sort((x, y) => y.createdAt.localeCompare(x.createdAt))[0];

describe('une game par session, passé le seuil', () => {
  it('à 29 games, la game compte tout de suite ; à 30, elle attend', () => {
    expect(doitAttendre(ligue(29).db, ligue(29).joueur.id)).toBe(false);
    const { db, joueur } = ligue(30);
    expect(doitAttendre(db, joueur.id)).toBe(true);
  });

  it('une game mise de côté ne compte pas, et ne se voit pas dans ses games', () => {
    const { db, joueur } = ligue();
    const session = metEnAttente(db, joueur, { kills: 8, placement: 1 }, 'modo', a(0));
    expect(session.games).toHaveLength(1);
    expect(session.games[0].pseudo).toBe('Tharka');
    expect(session.decideA).toBe(new Date(T0 + DELAI).toISOString());
    expect(gamesComptees(db, joueur.id)).toBe(30);
    expect(gamesOf(db, joueur.id)).toHaveLength(30);
    expect(joueur.snowflakes).toBe(0);
  });

  it('la session retient les games saisies dans les 2 h 30 de la première', () => {
    const { db, joueur } = ligue();
    metEnAttente(db, joueur, { kills: 3, placement: null }, 'modo', a(0));
    metEnAttente(db, joueur, { kills: 9, placement: 6 }, 'modo', a(40));
    metEnAttente(db, joueur, { kills: 5, placement: 1 }, 'modo', a(149));
    // Celle-ci tombe après l'heure de la première session : elle en ouvre une autre.
    metEnAttente(db, joueur, { kills: 2, placement: null }, 'modo', a(151));
    expect(sessionsDe(db, joueur.id).map((s) => s.games.length)).toEqual([3, 1]);
  });

  it('rien ne se règle avant l’heure', () => {
    const { db, joueur } = ligue();
    metEnAttente(db, joueur, { kills: 8, placement: 1 }, 'modo', a(0));
    expect(sessionsEchues(db, a(149))).toHaveLength(0);
    expect(regleSessionsEchues(db, a(149))).toEqual([]);
    expect(gamesComptees(db, joueur.id)).toBe(30);
  });

  it('à l’heure, la meilleure — le plus de points — compte, les autres s’effacent', () => {
    const { db, joueur } = ligue();
    // 12 kills pas top = 12 pts ; 8 kills Top 1 = 28 pts ; 15 kills Top 8 = 15 pts.
    metEnAttente(db, joueur, { kills: 12, placement: null }, 'modo', a(0));
    metEnAttente(db, joueur, { kills: 8, placement: 1 }, 'modo', a(30));
    metEnAttente(db, joueur, { kills: 15, placement: 8 }, 'modo', a(60));
    const [reglee] = regleSessionsEchues(db, a(150));
    expect(reglee.retenue).toMatchObject({ kills: 8, placement: 1 });
    expect(reglee.ecartees).toBe(2);
    expect(gamesComptees(db, joueur.id)).toBe(31);
    expect(db.gamesEnAttente).toHaveLength(0);
    // Elle garde l'heure où elle a été saisie, et rapporte ses flocons.
    const game = derniere(db, joueur.id);
    expect(game).toMatchObject({ kills: 8, placement: 1, score: 28, playedAt: a(30).toISOString() });
    expect(joueur.snowflakes).toBeGreaterThan(0);
  });

  it('à égalité de points, la première jouée', () => {
    const { db, joueur } = ligue();
    metEnAttente(db, joueur, { kills: 28, placement: null }, 'modo', a(0));
    metEnAttente(db, joueur, { kills: 8, placement: 1 }, 'modo', a(10));
    const [reglee] = regleSessionsEchues(db, a(200));
    expect(reglee.retenue).toMatchObject({ kills: 28 });
  });

  it('deux sessions échues se règlent chacune, dans l’ordre', () => {
    const { db, joueur } = ligue();
    metEnAttente(db, joueur, { kills: 6, placement: null }, 'modo', a(0));
    metEnAttente(db, joueur, { kills: 7, placement: null }, 'modo', a(24 * 60));
    expect(regleSessionsEchues(db, a(48 * 60))).toHaveLength(2);
    expect(gamesComptees(db, joueur.id)).toBe(32);
  });

  it('un joueur qui a toutes ses games ne reçoit plus rien', () => {
    const { db, joueur } = ligue(33);
    metEnAttente(db, joueur, { kills: 20, placement: 1 }, 'modo', a(0));
    const [reglee] = regleSessionsEchues(db, a(150));
    expect(reglee.game).toBeNull();
    expect(gamesComptees(db, joueur.id)).toBe(33);
    expect(db.gamesEnAttente).toHaveLength(0);
  });

  it('un compte qui ne joue plus ne reçoit rien', () => {
    const { db, joueur } = ligue();
    metEnAttente(db, joueur, { kills: 20, placement: 1 }, 'modo', a(0));
    joueur.horsLigue = true;
    expect(regleSessionsEchues(db, a(150))[0].game).toBeNull();
  });

  it('une nouvelle saison efface les games mises de côté', () => {
    const { db, joueur } = ligue();
    metEnAttente(db, joueur, { kills: 20, placement: 1 }, 'modo', a(0));
    nouvelleSaison(db, 1, 'modo');
    expect(db.gamesEnAttente).toHaveLength(0);
  });
});
