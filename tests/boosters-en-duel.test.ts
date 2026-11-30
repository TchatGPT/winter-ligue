import { describe, expect, it } from 'vitest';
import type { Database, SubTwitch } from '@/lib/db/entities';
import { emptyDatabase } from '@/lib/db/store';
import { DUEL, WEIGHT_TOTAL } from '@/lib/domain/rules';
import { rattacheCompteTwitch } from '@/lib/services/comptes';
import {
  ajoutePackDu,
  boostersEnDuel,
  donneBoosterCadeau,
  regleBoostersEnDuel,
  SOURCE_HORS_LIGUE,
  tireBoosterDuel,
} from '@/lib/services/packs';
import { nouvelleSaison } from '@/lib/services/saisons';

/**
 * Les boosters cadeau en jeu dans les duels (30/11/2026) : la modération met
 * en jeu ceux d'un viewer, et chaque duel gagné a une chance d'en faire
 * tomber un — un au plus, quelle que soit la mise.
 */

function inscrit(db: Database, id: string, nom: string, registre: SubTwitch[] = []) {
  return rattacheCompteTwitch(
    db,
    { id, login: nom.toLowerCase(), displayName: nom, avatarUrl: null, roleChaine: 'joueur' },
    registre,
  );
}

/** Un viewer pas inscrit qui a offert dix subs : deux boosters cadeau. */
const REGISTRE: SubTwitch[] = [
  { id: 'm1', le: '2026-11-29T20:00:00.000Z', genre: 'cadeau', twitchId: 'tw-v', pseudo: 'Viewer', nombre: 10, niveau: 1 },
];

/** Toujours gagnant : le tirage de la chance tombe sous le seuil, et le viewer est le premier. */
const TOUJOURS = () => 0;
/** Jamais : le tirage de la chance tombe pile sur le seuil. */
const JAMAIS = (n: number) => (n === WEIGHT_TOTAL ? DUEL.chanceBoosterCadeau : 0);

function ligue() {
  const db = emptyDatabase();
  const alice = inscrit(db, 'tw-a', 'Alice');
  const bruno = inscrit(db, 'tw-b', 'Bruno');
  return { db, alice, bruno };
}

const persoDe = (db: Database, id: string) =>
  db.packsDus.filter((d) => d.packId === 'perso' && d.joueurId === id && d.ouvertureId === null);

describe('les boosters cadeau en duel', () => {
  it('une victoire sur vingt en fait tomber un (5 %, 20 % le premier jour)', () => {
    expect(DUEL.chanceBoosterCadeau / WEIGHT_TOTAL).toBe(0.05);
  });

  it('se mettent en jeu tous ensemble, et se retirent', () => {
    const { db } = ligue();
    expect(regleBoostersEnDuel(db, REGISTRE, 'tw-v', true, 'modo')).toEqual({ nombre: 2, pseudo: 'Viewer' });
    expect(boostersEnDuel(db)).toBe(2);
    regleBoostersEnDuel(db, REGISTRE, 'tw-v', false, 'modo');
    expect(boostersEnDuel(db)).toBe(0);
    expect(() => regleBoostersEnDuel(db, REGISTRE, 'inconnu', true, 'modo')).toThrow('plus de booster');
  });

  it('rien ne tombe sans boosters en jeu', () => {
    const { db, alice } = ligue();
    expect(tireBoosterDuel(db, alice.id, TOUJOURS)).toBeNull();
  });

  it('un duel gagné en fait tomber un, jusqu’à ce qu’il n’en reste plus', () => {
    const { db, alice, bruno } = ligue();
    regleBoostersEnDuel(db, REGISTRE, 'tw-v', true, 'modo');
    const avant = persoDe(db, alice.id).length;

    expect(tireBoosterDuel(db, alice.id, JAMAIS)).toBeNull();
    const gagne = tireBoosterDuel(db, alice.id, TOUJOURS);
    expect(gagne).toMatchObject({ donDe: 'tw-v', pseudo: 'Viewer' });
    const du = db.packsDus.find((d) => d.id === gagne!.packDuId)!;
    expect(du).toMatchObject({ joueurId: alice.id, donDe: 'tw-v' });
    expect(du.raison).toContain('gagné en duel');
    expect(persoDe(db, alice.id)).toHaveLength(avant + 1);
    expect(boostersEnDuel(db)).toBe(1);

    // Pas de limite par joueur : un duel gagné, un tirage.
    expect(tireBoosterDuel(db, alice.id, TOUJOURS)).not.toBeNull();
    expect(boostersEnDuel(db)).toBe(0);
    expect(db.config.boostersEnDuel).toEqual({});
    expect(tireBoosterDuel(db, bruno.id, TOUJOURS)).toBeNull();
  });

  it('sortent de la réserve comme un booster donné à la main', () => {
    const { db, alice } = ligue();
    regleBoostersEnDuel(db, REGISTRE, 'tw-v', true, 'modo');
    tireBoosterDuel(db, alice.id, TOUJOURS);
    // Il n'en reste qu'un à donner : celui gagné en duel est compté.
    expect(() => donneBoosterCadeau(db, alice.id, REGISTRE, 'modo', { donateur: 'tw-v', nombre: 2 })).toThrow(
      'Il ne reste que 1',
    );
  });

  it('un don à la main retire d’autant ce qui est en jeu', () => {
    const { db, bruno } = ligue();
    regleBoostersEnDuel(db, REGISTRE, 'tw-v', true, 'modo');
    donneBoosterCadeau(db, bruno.id, REGISTRE, 'modo', { donateur: 'tw-v' });
    expect(boostersEnDuel(db)).toBe(1);
    donneBoosterCadeau(db, bruno.id, REGISTRE, 'modo', { donateur: 'tw-v' });
    expect(db.config.boostersEnDuel).toEqual({});
  });

  it('ni un compte qui ne joue pas ni la streameuse n’en gagnent', () => {
    const { db, alice } = ligue();
    regleBoostersEnDuel(db, REGISTRE, 'tw-v', true, 'modo');
    alice.horsLigue = true;
    expect(tireBoosterDuel(db, alice.id, TOUJOURS)).toBeNull();
    expect(boostersEnDuel(db)).toBe(2);
  });

  it('ceux d’un compte qui ne joue pas changent de main', () => {
    const { db, alice, bruno } = ligue();
    bruno.horsLigue = true;
    const sien = ajoutePackDu(db, 'perso', bruno.id, '5 subs offerts');
    const cle = SOURCE_HORS_LIGUE + bruno.id;
    expect(regleBoostersEnDuel(db, [], cle, true, 'modo')).toEqual({ nombre: 1, pseudo: 'Bruno' });
    const gagne = tireBoosterDuel(db, alice.id, TOUJOURS);
    expect(gagne?.packDuId).toBe(sien.id);
    expect(sien).toMatchObject({ joueurId: alice.id, donDe: cle });
    expect(boostersEnDuel(db)).toBe(0);
  });

  it('un viewer qui s’inscrit reprend les siens : ils quittent les duels', () => {
    const { db } = ligue();
    regleBoostersEnDuel(db, REGISTRE, 'tw-v', true, 'modo');
    const viewer = inscrit(db, 'tw-v', 'Viewer', REGISTRE);
    expect(boostersEnDuel(db)).toBe(0);
    // Ses deux boosters lui reviennent, en plus de ceux de bienvenue.
    expect(persoDe(db, viewer.id).filter((d) => !d.raison.includes('bienvenue'))).toHaveLength(2);
  });

  it('une nouvelle saison n’en laisse aucun en jeu', () => {
    const { db } = ligue();
    regleBoostersEnDuel(db, REGISTRE, 'tw-v', true, 'modo');
    nouvelleSaison(db, 1, 'modo');
    expect(boostersEnDuel(db)).toBe(0);
  });
});
