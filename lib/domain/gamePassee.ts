import { getCard } from './catalog';

/**
 * Pourquoi une game ne compte pas (02/12/2026). Deux façons de passer une game
 * (`skipped`) :
 *
 *  - **le Joker**, servi à la saisie : la game naît passée, aucune carte ne
 *    s'y inscrit ;
 *  - **une carte qui la supprime** — Fonte des Neiges, Grand Dégel, Duel de
 *    Glace, fusion des deux pires — : elle s'inscrit sur la game
 *    (`applyPoints`), puis la passe. C'est la dernière carte inscrite.
 *
 * La fiche écrivait « Joker » sur toutes : un joueur au Joker unique en
 * montrait trois.
 */
export type Passage = { par: 'joker' } | { par: 'carte'; cardId: string; nom: string };

export function passageDe(game: { skipped: boolean; applied: readonly { cardId: string }[] }): Passage | null {
  if (!game.skipped) return null;
  const cardId = game.applied.at(-1)?.cardId;
  if (!cardId) return { par: 'joker' };
  return { par: 'carte', cardId, nom: getCard(cardId)?.name ?? 'une carte' };
}

/** « Joker », ou « Supprimée » : le mot court d'une game qui ne compte pas. */
export function motPassee(passage: Passage): string {
  return passage.par === 'joker' ? 'Joker' : 'Supprimée';
}

/** « Game passée au Joker », ou « Game supprimée par Fonte des Neiges ». */
export function titrePassee(passage: Passage): string {
  return passage.par === 'joker' ? 'Game passée au Joker' : `Game supprimée par ${passage.nom}`;
}
