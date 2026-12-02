import { describe, expect, it } from 'vitest';
import { getCard } from '@/lib/domain/catalog';
import { motPassee, passageDe, titrePassee } from '@/lib/domain/gamePassee';

/**
 * Une game qui ne compte pas (02/12/2026) : au Joker — aucune carte dessus —, ou
 * supprimée par une carte, qui s'y inscrit avant de la passer. La fiche
 * écrivait « Joker » sur toutes.
 */
describe('pourquoi une game ne compte pas', () => {
  it('une game qui compte n’a pas de passage', () => {
    expect(passageDe({ skipped: false, applied: [{ cardId: 'deneigement' }] })).toBeNull();
  });

  it('passée sans carte dessus : le Joker', () => {
    const p = passageDe({ skipped: true, applied: [] })!;
    expect(p).toEqual({ par: 'joker' });
    expect(motPassee(p)).toBe('Joker');
    expect(titrePassee(p)).toBe('Game passée au Joker');
  });

  it('passée avec une carte dessus : supprimée par la dernière carte inscrite', () => {
    const p = passageDe({ skipped: true, applied: [{ cardId: 'cime-eclatante' }, { cardId: 'deneigement' }] })!;
    expect(p).toMatchObject({ par: 'carte', cardId: 'deneigement' });
    expect(motPassee(p)).toBe('Supprimée');
    expect(titrePassee(p)).toBe(`Game supprimée par ${getCard('deneigement')!.name}`);
  });
});
