import { describe, expect, it, vi } from 'vitest';
import type { Database, Game, Player } from '@/lib/db/entities';
import { emptyDatabase } from '@/lib/db/store';
import { CARDS, cardsOfRarity, getCard, impactMax, momentDe, PACKS } from '@/lib/domain/catalog';
import { GAME_LIMITS, JOKERS, placementPoints, topDePosition } from '@/lib/domain/rules';
import { scoreGame } from '@/lib/domain/scoring';
import { RARITIES, type CardEffect, type Placement } from '@/lib/domain/types';
import { totalsOf } from '@/lib/services/league';
import {
  appliqueCartesEnAttente,
  cartesQuiFigentLaGame,
  gamesPrenables,
  gamesSansCarte,
  joueEchangeChoisi,
  joueVerglas,
  rendCartesDeLaGame,
  carteQuiAttend,
  donneJokersDeDepart,
  jokerDe,
  jokersDe,
  regleCartesSansAttendre,
  utiliseJoker,
} from '@/lib/services/effects';

// Le catalogue n'a plus qu'une carte par rareté : les cartes retirées restent
// trouvables par `getCard`, pour exercer chaque genre d'effet.
vi.mock('@/lib/domain/catalog', async (vrai) =>
  (await import('./stubs/cartes-retirees')).avecCartesRetirees(await vrai()),
);

/**
 * Garde-fous d'équilibrage.
 *
 * Ces tests ne vérifient pas que le code marche : ils vérifient que le *jeu*
 * reste jouable. Chacun encode une décision de conception qu'on ne veut pas
 * voir disparaître au fil des rééquilibrages — parce qu'une carte trop forte
 * ne se voit pas dans un typecheck, elle se voit trois semaines plus tard
 * quand plus personne ne joue.
 */

/** Kills maximum plausibles sur une game, pour évaluer le pire cas. */
const WORST_CASE_KILLS = GAME_LIMITS.maxKills;

/** La carte à deux : ce que l'un gagne, l'autre le perd. */
const aDeux = (effect: CardEffect) => effect.kind === 'echange';

describe('les cartes sans plafond de points', () => {
  it('la Game ×2 double kills et top, quelle que soit la game', () => {
    for (const [kills, placement] of [
      [GAME_LIMITS.maxKills, 1],
      [12, 2],
      [0, null],
    ] as [number, Placement][]) {
      const db = base('a');
      pose(db, 'a', 'ouragan-blanc', 1);
      const g = game(db, 'a', kills, placement);
      const avant = g.score;
      appliqueCartesEnAttente(db, g);
      expect(g.score).toBe(avant * 2);
    }
  });

  it('les cartes plafonnées ont un plafond positif', () => {
    for (const card of CARDS) {
      const e = card.effect;
      if ('cap' in e && e.cap !== undefined) expect(e.cap).toBeGreaterThan(0);
    }
  });
});

describe('les communes qui se méritent', () => {
  it('le Bonhomme de Neige donne 2 points par tranche de 5 kills, jusqu’à 6', () => {
    for (const [kills, bonus] of [
      [4, 0],
      [5, 2],
      [12, 4],
      [17, 6],
      [25, 6],
    ] as const) {
      const db = base('a');
      pose(db, 'a', 'bonhomme-de-neige', 1);
      const g = game(db, 'a', kills);
      appliqueCartesEnAttente(db, g);
      expect(g.score).toBe(kills + bonus);
    }
  });

  it('la Luge ne donne ses 15 points que sur un Top 1', () => {
    const db = base('a', 'b');
    pose(db, 'a', 'luge', 1);
    pose(db, 'b', 'luge', 1);
    const top1 = game(db, 'a', 3, 1);
    const top2 = game(db, 'b', 3, 2);
    appliqueCartesEnAttente(db, top1);
    appliqueCartesEnAttente(db, top2);
    expect(top1.score).toBe(3 + 20 + 15);
    expect(top2.score).toBe(3 + 15);
  });
});

describe('Écho Lointain', () => {
  it('compte la game avec les kills du meilleur tueur de la partie, sans plafond', () => {
    const db = base('a');
    pose(db, 'a', 'echo-lointain', 1);
    const g = game(db, 'a', 3, 2);
    appliqueCartesEnAttente(db, g, { meilleurKills: 17 });
    // Ses kills deviennent ceux du meilleur : 17 kills, plus le Top 2.
    expect(g.kills).toBe(17);
    expect(g.bonusPoints).toBe(0);
    expect(g.score).toBe(17 + 15);
  });

  it('donne +10 points si le joueur est lui-même le meilleur tueur', () => {
    const db = base('a');
    pose(db, 'a', 'echo-lointain', 1);
    const g = game(db, 'a', 12);
    const r = appliqueCartesEnAttente(db, g, { meilleurKills: 12 });
    expect(g.score).toBe(12 + 10);
    expect(r.cartes[0].resultat).toMatch(/meilleur tueur de la partie lui-même/);
    expect(enAttente(db, 'a')).toHaveLength(0);
  });
});

describe('le Joker', () => {
  it('se garde : ni une ouverture ni une game ne le consomment', () => {
    const db = base('a');
    pose(db, 'a', 'joker-givre', 1);
    regleCartesSansAttendre(db, 'a');
    const g = game(db, 'a', 7, 2);
    const r = appliqueCartesEnAttente(db, g);
    regleCartesSansAttendre(db, 'a');
    expect(r.cartes).toHaveLength(0);
    expect(g.score).toBe(7 + 15);
    expect(jokerDe(db, 'a')?.cardId).toBe('joker-givre');
  });

  it('cinq au plus : un sixième, tiré pendant qu’il en garde cinq, ne fait rien', () => {
    const db = base('a');
    for (let i = 1; i <= 6; i++) pose(db, 'a', 'joker-givre', i);
    regleCartesSansAttendre(db, 'a');
    const jokers = db.cartesEnAttente.filter((c) => c.cardId === 'joker-givre');
    expect(jokers.slice(0, 5).every((j) => j.consommeeA === null)).toBe(true);
    expect(jokers[5].consommeeA).not.toBeNull();
    expect(jokers[5].resultat).toMatch(/déjà 5 Jokers/);
    expect(jokersDe(db, 'a')).toHaveLength(JOKERS.max);
    // Un joué, il peut remonter à cinq.
    utiliseJoker(db, game(db, 'a', 3));
    expect(jokersDe(db, 'a')).toHaveLength(4);
    pose(db, 'a', 'joker-givre', 7);
    regleCartesSansAttendre(db, 'a');
    expect(jokersDe(db, 'a')).toHaveLength(5);
  });

  it('trois à l’inscription', () => {
    const db = base('a');
    donneJokersDeDepart(db, 'a');
    expect(jokersDe(db, 'a')).toHaveLength(JOKERS.depart);
    // Ils ne sortent d'aucun booster, et ne bloquent rien.
    regleCartesSansAttendre(db, 'a');
    expect(jokersDe(db, 'a')).toHaveLength(3);
    expect(carteQuiAttend(db, 'a')).toBeNull();
  });

  it('joué, il se pose sur la game et laisse la carte active pour la suivante', () => {
    const db = base('a');
    pose(db, 'a', 'joker-givre', 1);
    pose(db, 'a', 'percee', 2);
    const annulee = game(db, 'a', 2);
    annulee.skipped = true;
    const joue = utiliseJoker(db, annulee);
    expect(joue?.gameId).toBe(annulee.id);
    expect(jokerDe(db, 'a')).toBeNull();
    expect(enAttente(db, 'a').map((c) => c.cardId)).toEqual(['percee']);
    const suivante = game(db, 'a', 5);
    appliqueCartesEnAttente(db, suivante);
    expect(suivante.score).toBe(5 + 8);
  });

  it('sans Joker, rien à jouer', () => {
    const db = base('a');
    expect(utiliseJoker(db, game(db, 'a', 4))).toBeNull();
  });
});

/**
 * Les cartes de la Summer — les actions de ses roues, reprises telles quelles
 * dans le Commu, le Folie et le Finisseur (décidé par l'organisation le
 * 03/11/2026) — lèvent pour elles les règles des malus : la roulette prend une
 * game, l'échange général fait tourner les games de tous. Ces règles-ci
 * gardent les cartes Winter.
 */
const winter = (c: (typeof CARDS)[number]) => c.effect.kind !== 'roue';

describe('les malus ne transfèrent jamais', () => {
  const malus = CARDS.filter((c) => c.nature === 'malus' && winter(c));

  it('un malus ordinaire ne fait que retirer des points à sa cible', () => {
    // C'est la règle la plus importante du jeu : le vol crée un double
    // mouvement — la victime perd ET l'autre gagne — et c'est ce qui rend
    // l'interaction insupportable des deux côtés.
    for (const card of malus.filter((c) => !aDeux(c.effect))) {
      expect(['malus_points', 'diviseur_game', 'malus_choisi']).toContain(card.effect.kind);
    }
  });

  it('aucun malus ne touche une game déjà jouée par sa cible', () => {
    // Un malus tombe sur la prochaine game : personne ne perd une game
    // qu'il a déjà marquée. Seuls des bonus relèvent une game jouée.
    for (const card of CARDS.filter((c) => momentDe(c.effect) === 'JOUEE' && winter(c))) {
      expect(card.nature).toBe('bonus');
    }
    // Le Verglas se garde ; son coup, lui, tombe sur le total, sans game.
    for (const card of malus) {
      expect(momentDe(card.effect)).toBe(card.effect.kind === 'malus_choisi' ? 'GARDEE' : 'PROCHAINE');
    }
  });

  it('aucune carte ne copie, ne vole ni ne supprime la game d’autrui', () => {
    const kinds: string[] = CARDS.map((c) => c.effect.kind);
    for (const interdit of [
      'copy_best_game',
      'swap_random_game',
      'steal_points',
      'delete_worst_game',
      'delete_game',
    ]) {
      expect(kinds).not.toContain(interdit);
    }
  });

  it('ne laisse personne choisir sa victime', () => {
    // Un malus tombe sur un joueur tiré au sort ou sur la tête du classement.
    // Jamais sur tout le monde : retirer dix points à chacun ne change rien.
    // Jamais sur la queue : on n'enfonce pas les derniers.
    for (const card of malus) {
      expect(['HASARD', 'DEUX', 'TETE']).toContain(card.cible);
    }
  });

  it('ne sort d’un booster ouvert pour quelqu’un que pour être envoyé, jamais contre lui', () => {
    // Ce qu'on ouvre pour soi ne peut pas se retourner contre soi. La seule
    // exception, décidée par l'organisation le 13/10/2026 : le Verglas, que
    // le joueur garde et envoie au joueur de son choix.
    const pourUnJoueur = PACKS.filter((p) => p.portee === 'JOUEUR').map((p) => p.id);
    expect(pourUnJoueur.length).toBeGreaterThan(0);
    for (const card of malus.filter((c) => c.effect.kind !== 'malus_choisi')) {
      for (const pack of pourUnJoueur) expect(card.packs).not.toContain(pack);
    }
  });

  it('borne la carte à deux de chaque côté, et la tire toujours au sort', () => {
    // La seule exception assumée : ce que l'un gagne, l'autre le perd. Elle
    // n'est tolérable que parce que personne ne choisit les deux joueurs.
    // La règle vaut pour toute carte à deux du catalogue, s'il en a.
    const paires = CARDS.filter((c) => aDeux(c.effect));
    for (const card of paires) expect(card.cible).toBe('DEUX');
    // Et une carte à deux ne vise que deux joueurs.
    for (const card of CARDS.filter((c) => c.cible === 'DEUX' && winter(c))) {
      expect(aDeux(card.effect)).toBe(true);
    }
  });
});

describe('le Verglas', () => {
  it('se garde, puis retire 10 points au total de la victime, tout de suite', () => {
    const db = base('a', 'b');
    pose(db, 'a', 'plaque-verglas', 1);
    regleCartesSansAttendre(db, 'a');
    const garde = enAttente(db, 'a')[0];
    expect(garde.cardId).toBe('plaque-verglas');
    // Une game de A ne le consomme pas.
    appliqueCartesEnAttente(db, game(db, 'a', 5));
    expect(enAttente(db, 'a')).toHaveLength(1);

    const avant = game(db, 'b', 30, 1);
    const totalAvant = totalsOf(db, 'b').totalScore;
    const victime = db.players.find((p) => p.id === 'b')!;
    const r = joueVerglas(db, garde.id, victime);
    expect(typeof r).not.toBe('string');
    expect(enAttente(db, 'a')).toHaveLength(0);
    // Tout de suite, sur le total : aucune game n'est touchée, rien n'attend.
    expect(totalsOf(db, 'b').totalScore).toBe(totalAvant - 10);
    expect(totalsOf(db, 'b').horsGame).toBe(-10);
    expect(avant.applied).toHaveLength(0);
    expect(enAttente(db, 'b')).toHaveLength(0);
    // Sa game suivante n'est pas touchée non plus.
    const g = game(db, 'b', 30, 1);
    appliqueCartesEnAttente(db, g);
    expect(g.score).toBe(30 + 20);
    // La moyenne reste celle des games.
    expect(totalsOf(db, 'b').averageScore).toBe(50);
  });

  it('est paré par l’immunité', () => {
    const db = base('a', 'b');
    pose(db, 'a', 'plaque-verglas', 1);
    const garde = enAttente(db, 'a')[0];
    const victime = db.players.find((p) => p.id === 'b')!;
    victime.immuniseJusqua = new Date(Date.now() + 3_600_000).toISOString();
    joueVerglas(db, garde.id, victime);
    expect(totalsOf(db, 'b').totalScore).toBe(0);
    expect(enAttente(db, 'a')).toHaveLength(0);
  });

  it('ne se joue pas sur soi-même, ni deux fois', () => {
    const db = base('a', 'b');
    pose(db, 'a', 'plaque-verglas', 1);
    const garde = enAttente(db, 'a')[0];
    expect(joueVerglas(db, garde.id, db.players.find((p) => p.id === 'a')!)).toBe('CIBLE');
    joueVerglas(db, garde.id, db.players.find((p) => p.id === 'b')!);
    expect(joueVerglas(db, garde.id, db.players.find((p) => p.id === 'b')!)).toBe('CARTE');
  });
});

describe('les Top 6, 8 et 10', () => {
  it('rangent une position dans le plus petit top qui la contient', () => {
    expect([1, 2, 3, 4, 6, 7, 8, 9, 10, 11, null].map(topDePosition)).toEqual([1, 2, 3, 6, 6, 8, 8, 10, 10, null, null]);
  });

  it('ne rapportent rien d’eux-mêmes : seuls les Top 1 à 3 comptent au score', () => {
    for (const top of [6, 8, 10] as const) expect(scoreGame({ kills: 5, placement: top, bonusPoints: 0 }).total).toBe(5);
  });

  it('servent aux cartes : « si Top 8 » paie un Top 6, pas un Top 10', () => {
    for (const [top, attendu] of [[1, 10], [6, 10], [8, 10], [10, 0], [null, 0]] as const) {
      const db = base('a');
      pose(db, 'a', 'piste-damee', 1);
      const g = game(db, 'a', 5, top);
      appliqueCartesEnAttente(db, g);
      expect(g.score - 5 - placementPoints(top)).toBe(attendu);
    }
  });
});

describe('le Pacte du Givre', () => {
  /** Un porteur qui a joué `n` games, la dernière à `kills` kills. */
  function porteur(db: Database, n: number, kills = 4): Game {
    for (let i = 1; i < n; i += 1) game(db, 'a', 10);
    return game(db, 'a', kills);
  }

  it('se garde, et ne se joue qu’à partir de la quinzième game', () => {
    const db = base('a', 'b');
    pose(db, 'a', 'pacte-du-givre', 1);
    regleCartesSansAttendre(db, 'a');
    const garde = enAttente(db, 'a')[0];
    expect(garde.cardId).toBe('pacte-du-givre');
    const mienne = porteur(db, 14);
    const sienne = game(db, 'b', 40, 1);
    expect(joueEchangeChoisi(db, garde.id, mienne.id, sienne.id)).toBe('TROP_TOT');
    const quinzieme = game(db, 'a', 4);
    expect(typeof joueEchangeChoisi(db, garde.id, quinzieme.id, sienne.id)).not.toBe('string');
  });

  it('échange les deux games choisies — elles changent de main (16/11/2026) — et elles ne se corrigent plus', () => {
    const db = base('a', 'b');
    pose(db, 'a', 'pacte-du-givre', 1);
    const garde = enAttente(db, 'a')[0];
    const mienne = porteur(db, 30, 4);
    const sienne = game(db, 'b', 40, 1);
    const r = joueEchangeChoisi(db, garde.id, mienne.id, sienne.id);
    expect(typeof r).not.toBe('string');
    const sienneNue = 40 + placementPoints(1);
    expect(sienne.score).toBe(sienneNue);
    expect(mienne.score).toBe(4);
    expect(sienne.playerId).toBe('a');
    expect(mienne.playerId).toBe('b');
    expect(enAttente(db, 'a')).toHaveLength(0);
    // Plus aucune carte ne s'y pose, et elles ne se corrigent pas.
    expect(gamesSansCarte(db, 'a').some((g) => g.id === sienne.id)).toBe(false);
    expect(gamesSansCarte(db, 'b').some((g) => g.id === mienne.id)).toBe(false);
    expect(cartesQuiFigentLaGame(db, mienne)).not.toHaveLength(0);
    expect(cartesQuiFigentLaGame(db, sienne)).not.toHaveLength(0);
    // Supprimer l'une ne rend pas le Pacte.
    expect(rendCartesDeLaGame(db, mienne).rendues).toHaveLength(0);
    expect(enAttente(db, 'a')).toHaveLength(0);
  });

  it('refuse une game figée, et la sienne pour l’autre — pas une game qui porte un simple bonus (13/11/2026)', () => {
    const db = base('a', 'b');
    pose(db, 'a', 'pacte-du-givre', 1);
    const garde = enAttente(db, 'a')[0];
    const mienne = porteur(db, 30);
    const autreDeMoi = game(db, 'a', 9);
    expect(joueEchangeChoisi(db, garde.id, mienne.id, autreDeMoi.id)).toBe('AUTRE_GAME');
    const figee = game(db, 'b', 20);
    figee.applied.push({ id: 'x', cardId: 'cryogenisation', ouvertureId: 'o', points: 0, at: figee.createdAt });
    expect(joueEchangeChoisi(db, garde.id, mienne.id, figee.id)).toBe('AUTRE_GAME');
    expect(enAttente(db, 'a')).toHaveLength(1);
    // Une game qui porte un bonus se prend : l'échange a lieu.
    const bonus = game(db, 'b', 25);
    bonus.applied.push({ id: 'y', cardId: 'congere', ouvertureId: 'o', points: 4, at: bonus.createdAt });
    expect(joueEchangeChoisi(db, garde.id, mienne.id, bonus.id)).not.toBe('AUTRE_GAME');
    expect(enAttente(db, 'a')).toHaveLength(0);
  });

  it('ne fige pas la game pactée : elle se reprend derrière (13/11/2026)', () => {
    const db = base('a', 'b');
    pose(db, 'a', 'pacte-du-givre', 1);
    const garde = enAttente(db, 'a')[0];
    const mienne = porteur(db, 30, 4);
    const sienne = game(db, 'b', 40, 1);
    joueEchangeChoisi(db, garde.id, mienne.id, sienne.id);
    // Chacune chez son nouveau joueur, et toujours prenable.
    expect(gamesPrenables(db, 'a').some((g) => g.id === sienne.id)).toBe(true);
    expect(gamesPrenables(db, 'b').some((g) => g.id === mienne.id)).toBe(true);
  });

  it('tombe si celui qui y perdrait est immunisé', () => {
    const db = base('a', 'b');
    pose(db, 'a', 'pacte-du-givre', 1);
    const garde = enAttente(db, 'a')[0];
    const mienne = porteur(db, 30, 4);
    const sienne = game(db, 'b', 40, 1);
    db.players.find((p) => p.id === 'b')!.immuniseJusqua = new Date(Date.now() + 3_600_000).toISOString();
    joueEchangeChoisi(db, garde.id, mienne.id, sienne.id);
    expect(mienne.score).toBe(4);
    expect(sienne.score).toBe(40 + placementPoints(1));
    expect(enAttente(db, 'a')).toHaveLength(0);
  });
});

describe('le Feu de Camp', () => {
  it('remonte la pire game libre vers la moyenne, quinze points au plus', () => {
    const db = base('a');
    game(db, 'a', 40);
    const pire = game(db, 'a', 4);
    game(db, 'a', 46);
    pose(db, 'a', 'feu-de-camp', 1);
    regleCartesSansAttendre(db, 'a');
    // Moyenne de 30 : il manque 26 points à la pire, la carte en donne 15.
    expect(pire.score).toBe(4 + 15);
    expect(enAttente(db, 'a')).toHaveLength(0);
  });

  it('prend la vraie pire, même si une carte y est passée sans rien donner (21/12/2026)', () => {
    const db = base('a');
    const pire = game(db, 'a', 1);
    const onze = game(db, 'a', 11);
    game(db, 'a', 54);
    // Un Vent Porteur sur 1 pt : +0, mais la carte est consommée sur cette game.
    pose(db, 'a', 'vent-porteur', 1);
    const vent = db.cartesEnAttente.at(-1)!;
    vent.consommeeA = '2026-12-15T21:10:51.000Z';
    vent.gameId = pire.id;
    pose(db, 'a', 'feu-de-camp', 2);
    regleCartesSansAttendre(db, 'a');
    expect(pire.score).toBe(16);
    expect(onze.score).toBe(11);
  });

  it('ne relève jamais une game figée', () => {
    const db = base('a');
    const figee = game(db, 'a', 1);
    const onze = game(db, 'a', 11);
    game(db, 'a', 54);
    figee.applied.push({ id: 'x', cardId: 'permafrost', ouvertureId: 'o', points: 0, at: '' });
    pose(db, 'a', 'feu-de-camp', 1);
    regleCartesSansAttendre(db, 'a');
    expect(figee.score).toBe(1);
    expect(onze.score).toBe(22);
  });

  it('ne dépasse pas la moyenne', () => {
    const db = base('a');
    game(db, 'a', 30);
    const pire = game(db, 'a', 20);
    pose(db, 'a', 'feu-de-camp', 1);
    regleCartesSansAttendre(db, 'a');
    expect(pire.score).toBe(25);
  });

  it('attend deux games, puis joue', () => {
    const db = base('a');
    const premiere = game(db, 'a', 10);
    pose(db, 'a', 'feu-de-camp', 1);
    regleCartesSansAttendre(db, 'a');
    expect(enAttente(db, 'a')).toHaveLength(1);
    game(db, 'a', 30);
    regleCartesSansAttendre(db, 'a');
    expect(premiere.score).toBe(20);
    expect(enAttente(db, 'a')).toHaveLength(0);
  });
});

describe('le Grand Dégel', () => {
  it('supprime la pire game libre, qui ne compte plus, et rend son créneau', () => {
    const db = base('a');
    const bonne = game(db, 'a', 12, 1);
    const pire = game(db, 'a', 2);
    const figee = game(db, 'a', 0);
    // La game à 0 point est figée : elle n'est pas touchée.
    pose(db, 'a', 'permafrost', 1);
    figee.applied.push({ id: 'x', cardId: 'permafrost', ouvertureId: 'o', points: 0, at: '' });
    regleCartesSansAttendre(db, 'a');
    pose(db, 'a', 'grand-degel', 2);
    regleCartesSansAttendre(db, 'a');
    expect(pire.skipped).toBe(true);
    expect(bonne.skipped).toBe(false);
    expect(figee.skipped).toBe(false);
    expect(enAttente(db, 'a')).toHaveLength(0);
  });

  it('supprime la vraie pire, même déjà touchée par une carte (18/12/2026)', () => {
    const db = base('a');
    const sans = game(db, 'a', 7);
    const zero = game(db, 'a', 0);
    zero.applied.push({ id: 'x', cardId: 'nuit-blanche', ouvertureId: 'o', points: -22, at: '' });
    pose(db, 'a', 'grand-degel', 1);
    regleCartesSansAttendre(db, 'a');
    expect(zero.skipped).toBe(true);
    expect(sans.skipped).toBe(false);
  });

  it('attend une game à supprimer', () => {
    const db = base('a');
    pose(db, 'a', 'grand-degel', 1);
    regleCartesSansAttendre(db, 'a');
    expect(enAttente(db, 'a')).toHaveLength(1);
    const g = game(db, 'a', 5);
    regleCartesSansAttendre(db, 'a');
    expect(g.skipped).toBe(true);
  });
});

describe('la game figée', () => {
  it('fige la meilleure game libre, tout de suite, sans en changer le score', () => {
    const db = base('a');
    const petite = game(db, 'a', 4);
    const grosse = game(db, 'a', 15, 1);
    pose(db, 'a', 'permafrost', 1);
    regleCartesSansAttendre(db, 'a');
    expect(enAttente(db, 'a')).toHaveLength(0);
    const figee = db.cartesEnAttente.find((c) => c.cardId === 'permafrost')!;
    expect(figee.gameId).toBe(grosse.id);
    expect(grosse.score).toBe(15 + 20);
    // Plus aucune carte ne peut la toucher : elle n'est plus libre.
    expect(gamesSansCarte(db, 'a').map((g) => g.id)).toEqual([petite.id]);
  });

  it('passe à la deuxième meilleure si la meilleure est figée, puis à la troisième — jamais la pire', () => {
    const db = base('a');
    const g1 = game(db, 'a', 20);
    const g2 = game(db, 'a', 12);
    const g3 = game(db, 'a', 6);
    game(db, 'a', 2);
    for (let minute = 1; minute <= 4; minute += 1) pose(db, 'a', 'permafrost', minute);
    regleCartesSansAttendre(db, 'a');
    const figees = db.cartesEnAttente.filter((c) => c.cardId === 'permafrost').map((c) => c.gameId);
    // La quatrième attend : il ne reste que la pire, qui ne se fige jamais.
    expect(figees).toEqual([g1.id, g2.id, g3.id, null]);
  });

  it('attend une game jouée avant de se poser', () => {
    const db = base('a');
    pose(db, 'a', 'permafrost', 1);
    regleCartesSansAttendre(db, 'a');
    expect(enAttente(db, 'a')).toHaveLength(1);
  });
});

describe('cohérence du jeu de cartes', () => {
  it('garde tous les malus hors des communes', () => {
    // Un malus retire des points à quelqu'un : il ne doit pas être la carte
    // la plus fréquente d'un booster, sinon la ligue devient une punition.
    const malus = CARDS.filter((c) => c.nature === 'malus');
    expect(malus.every((c) => c.rarity !== 'C')).toBe(true);
  });

  it('fait monter la puissance avec la rareté', () => {
    let plafondPrecedent = -1;
    for (const rarity of RARITIES) {
      const powers = cardsOfRarity(rarity).map((c) => c.power);
      expect(Math.min(...powers)).toBeGreaterThan(plafondPrecedent);
      plafondPrecedent = Math.max(...powers);
    }
  });

  it('annonce son plafond dans le texte de chaque carte plafonnée', () => {
    // Un joueur doit pouvoir lire la limite sur la carte, pas la découvrir en
    // la jouant.
    // La règle vaut pour toute carte plafonnée du catalogue, s'il en a.
    const capped = CARDS.filter((c) => 'cap' in c.effect);
    for (const card of capped) {
      expect(card.description).toMatch(/jusqu’à [+−]?\d+/);
      expect(card.description).toContain(String((card.effect as { cap: number }).cap));
    }
  });

  it('donne à chaque carte un nom et l’intitulé de son action', () => {
    // Le nom est un mot de l'hiver ; l'intitulé est celui de l'action, tel
    // qu'on le disait sur les roues.
    for (const card of CARDS) {
      expect(card.name.trim().length).toBeGreaterThan(2);
      expect(card.subtitle.trim().length).toBeGreaterThan(2);
      expect(card.subtitle).not.toBe(card.name);
    }
    expect(new Set(CARDS.map((c) => c.name)).size).toBe(CARDS.length);
  });

  it('dit en clair ce que retire chaque malus', () => {
    // Plus de badge « MALUS » (abandonné le 13/10/2026) : la description dit
    // les points qu'elle retire.
    for (const card of CARDS.filter((c) => c.nature === 'malus' && !aDeux(c.effect) && winter(c))) {
      expect(card.description).toMatch(/−\d+ points|÷/);
    }
  });
});

/* -------------------------------------------------------------------------- */

/**
 * La résolution, sur une base synthétique et sans passer par le réseau — un
 * test de bout en bout se ferait rejeter par la limitation de débit avant même
 * d'atteindre la règle qu'on veut prouver.
 */

function joueur(id: string): Player {
  return {
    id,
    slug: id,
    pseudo: id,
    twitchId: null,
    twitchLogin: null,
    avatarUrl: null,
    activisionId: null,
    snowflakes: 0,
    subsOfferts: 0,
    creneauxBonus: 0,
    immuniseJusqua: null,
    sessionsDepuis: null,
    roleManuel: false,
    joinedAt: '2027-01-01T00:00:00.000Z',
    active: true,
    role: 'joueur',
  };
}

function base(...ids: string[]): Database {
  const db = emptyDatabase();
  for (const id of ids) db.players.push(joueur(id));
  return db;
}

let compteur = 0;

/** Une game saisie, score calculé comme le serveur le calcule. */
function game(db: Database, playerId: string, kills: number, placement: Placement = null): Game {
  compteur += 1;
  const g: Game = {
    id: `g${compteur}`,
    playerId,
    kills,
    placement,
    bonusPoints: 0,
    skipped: false,
    score: scoreGame({ kills, placement, bonusPoints: 0 }).total,
    note: null,
    playedAt: `2027-01-15T20:00:${String(compteur % 60).padStart(2, '0')}.000Z`,
    createdAt: '2027-01-15T20:00:00.000Z',
    applied: [],
  };
  db.games.push(g);
  return g;
}

/** Pose une carte sur un joueur. */
function pose(db: Database, joueurId: string, cardId: string, minute: number, paireId: string | null = null) {
  compteur += 1;
  db.cartesEnAttente.push({
    id: `c${compteur}`,
    joueurId,
    cardId,
    ouvertureId: `o${compteur}`,
    creeA: `2027-01-15T19:${String(minute).padStart(2, '0')}:00.000Z`,
    consommeeA: null,
    gameId: null,
    resultat: null,
    paireId,
  });
}

const enAttente = (db: Database, joueurId: string) =>
  db.cartesEnAttente.filter((c) => c.joueurId === joueurId && c.consommeeA === null);

/** La valeur d'une carte à valeur simple, lue dans le catalogue. */
function valeur(cardId: string): number {
  const e = getCard(cardId)!.effect;
  if (!('value' in e)) throw new Error(`${cardId} n’a pas de valeur`);
  return e.value;
}

describe('une seule carte par game', () => {
  it('applique la plus ancienne, et garde les autres pour les games suivantes', () => {
    // Deux cartes empilées sur une même game feraient sauter le budget : il
    // ne vaut que game par game.
    const db = base('a');
    pose(db, 'a', 'poudreuse', 1);
    pose(db, 'a', 'etoile-du-nord', 2);

    const premiere = game(db, 'a', 5);
    const r1 = appliqueCartesEnAttente(db, premiere);
    expect(r1.cartes.map((c) => c.cardId)).toEqual(['poudreuse']);
    expect(premiere.score).toBe(5 + valeur('poudreuse'));
    expect(enAttente(db, 'a')).toHaveLength(1);

    const seconde = game(db, 'a', 5);
    const r2 = appliqueCartesEnAttente(db, seconde);
    expect(r2.cartes.map((c) => c.cardId)).toEqual(['etoile-du-nord']);
    expect(seconde.score).toBe(5 + valeur('etoile-du-nord'));
    expect(enAttente(db, 'a')).toHaveLength(0);
  });

  it('ne fait jamais sortir une game de ses bornes', () => {
    for (const card of CARDS) {
      if (momentDe(card.effect) !== 'PROCHAINE' || card.cible === 'DEUX') continue;
      for (const [kills, placement] of [
        [WORST_CASE_KILLS, 1],
        [0, null],
        [3, 3],
      ] as [number, Placement][]) {
        const db = base('a');
        pose(db, 'a', card.id, 1);
        const g = game(db, 'a', kills, placement);
        appliqueCartesEnAttente(db, g, { meilleurKills: WORST_CASE_KILLS });
        expect(g.bonusPoints).toBeLessThanOrEqual(GAME_LIMITS.maxBonusPoints);
        expect(g.bonusPoints).toBeGreaterThanOrEqual(GAME_LIMITS.minBonusPoints);
      }
    }
  });

  it('journalise le delta exact dans la game', () => {
    const db = base('a');
    pose(db, 'a', 'percee', 1);
    const g = game(db, 'a', 3);
    appliqueCartesEnAttente(db, g);

    expect(g.applied).toHaveLength(1);
    expect(g.applied[0].cardId).toBe('percee');
    expect(g.applied[0].points).toBe(valeur('percee'));
    expect(g.bonusPoints).toBe(g.applied.reduce((s, a) => s + a.points, 0));
  });

  it('ne touche pas aux cartes des autres', () => {
    const db = base('a', 'b');
    pose(db, 'b', 'poudreuse', 1);
    const g = game(db, 'a', 5);
    expect(appliqueCartesEnAttente(db, g).cartes).toEqual([]);
    expect(g.score).toBe(5);
    expect(enAttente(db, 'b')).toHaveLength(1);
  });

  it('ne pose jamais une seconde carte sur une game qui en porte une', () => {
    // Une carte qui relève une game déjà jouée ne choisit que parmi les games
    // sans carte — même quand la carte d'avant n'a rien changé au score.
    const db = base('a');
    const basse = game(db, 'a', 2);
    const haute = game(db, 'a', 30);
    pose(db, 'a', 'sang-froid', 1);
    // Sang-Froid tombe sur une troisième game, sans Top : aucun point.
    const troisieme = game(db, 'a', 1);
    appliqueCartesEnAttente(db, troisieme);
    expect(troisieme.applied).toHaveLength(0);

    pose(db, 'a', 'redoux', 2);
    regleCartesSansAttendre(db, 'a');
    // La pire game libre qui a marqué est celle à 2, pas celle à 1 qui porte
    // déjà sa carte.
    expect(troisieme.score).toBe(1);
    expect(basse.score).toBe(4);
    expect(haute.score).toBe(30);
  });
});

describe('un malus retire, il ne donne à personne', () => {
  it('ne fait bouger que la game de sa cible', () => {
    const db = base('cible', 'autre');
    const temoin = game(db, 'autre', 10);
    pose(db, 'cible', 'grand-froid', 1);

    const g = game(db, 'cible', 30);
    appliqueCartesEnAttente(db, g);

    expect(g.score).toBe(30 - valeur('grand-froid'));
    expect(temoin.score).toBe(10);
    expect(db.ledger).toHaveLength(0);
  });

  it('attend la prochaine game : une game déjà jouée n’est pas touchée', () => {
    const db = base('cible');
    const jouee = game(db, 'cible', 25);
    pose(db, 'cible', 'grand-froid', 1);
    regleCartesSansAttendre(db, 'cible');
    expect(jouee.score).toBe(25);
    expect(enAttente(db, 'cible')).toHaveLength(1);
  });
});

describe('la carte à deux', () => {
  const cap = (getCard('chasse-croise')!.effect as { cap: number }).cap;

  it('attend la seconde game avant de se régler', () => {
    const db = base('a', 'b');
    pose(db, 'a', 'chasse-croise', 1, 'paire');
    pose(db, 'b', 'chasse-croise', 1, 'paire');

    const ga = game(db, 'a', 4);
    appliqueCartesEnAttente(db, ga);
    expect(ga.score).toBe(4);
    expect(ga.applied).toHaveLength(0);
  });

  it('échange les kills à somme nulle', () => {
    const db = base('a', 'b');
    pose(db, 'a', 'chasse-croise', 1, 'paire');
    pose(db, 'b', 'chasse-croise', 1, 'paire');

    const ga = game(db, 'a', 4);
    appliqueCartesEnAttente(db, ga);
    const gb = game(db, 'b', 11);
    appliqueCartesEnAttente(db, gb);

    // Chacun joue avec les kills de l'autre : 4 et 11 s'échangent.
    expect(ga.score).toBe(11);
    expect(gb.score).toBe(4);
    expect(ga.bonusPoints + gb.bonusPoints).toBe(0);
  });

  it('borne l’échange de chaque côté', () => {
    const db = base('a', 'b');
    pose(db, 'a', 'chasse-croise', 1, 'paire');
    pose(db, 'b', 'chasse-croise', 1, 'paire');

    const ga = game(db, 'a', 0);
    appliqueCartesEnAttente(db, ga);
    const gb = game(db, 'b', WORST_CASE_KILLS);
    appliqueCartesEnAttente(db, gb);

    expect(ga.bonusPoints).toBe(cap);
    expect(gb.bonusPoints).toBe(-cap);
  });

  it('sans plafond, échange les games entières : chacun repart avec le score de l’autre', () => {
    const db = base('a', 'b');
    pose(db, 'a', 'va-et-vient', 1, 'entier');
    pose(db, 'b', 'va-et-vient', 1, 'entier');
    const ga = game(db, 'a', 2);
    appliqueCartesEnAttente(db, ga);
    const gb = game(db, 'b', 18, 1);
    const scoreA = ga.score;
    const scoreB = gb.score;
    appliqueCartesEnAttente(db, gb);
    expect(ga.score).toBe(scoreB);
    expect(gb.score).toBe(scoreA);
    // À somme nulle, sans plafond même sur un écart de plus de vingt points.
    expect(ga.bonusPoints + gb.bonusPoints).toBe(0);
    expect(scoreB - scoreA).toBeGreaterThan(20);
  });

  it('ne bouge rien sur une égalité', () => {
    const db = base('a', 'b');
    pose(db, 'a', 'chasse-croise', 1, 'paire');
    pose(db, 'b', 'chasse-croise', 1, 'paire');
    const ga = game(db, 'a', 9);
    appliqueCartesEnAttente(db, ga);
    const gb = game(db, 'b', 9);
    appliqueCartesEnAttente(db, gb);
    expect(ga.score).toBe(9);
    expect(gb.score).toBe(9);
    expect(enAttente(db, 'a')).toHaveLength(0);
    expect(enAttente(db, 'b')).toHaveLength(0);
  });
});
