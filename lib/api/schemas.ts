/**
 * Schémas de validation des entrées d'API.
 *
 * Rien n'entre dans le domaine sans être passé par ici. Les bornes reprennent
 * celles de `lib/domain/rules` : une valeur acceptée par Zod est donc toujours
 * une valeur que le moteur sait traiter.
 */

import { z } from 'zod';
import { MANCHES_POSSIBLES } from '@/lib/domain/bataille';
import { LONGUEUR_ACTIVISION, sansSuffixeActivision } from '@/lib/domain/activision';
import { UTILISATIONS_MAX } from '@/lib/domain/codes';
import { DUEL, GAME_LIMITS, SOLDE_MAX_ABSOLU } from '@/lib/domain/rules';
import { sansInvisibles } from '@/lib/domain/texte';
import { PACK_IDS } from '@/lib/domain/types';

const packIds = PACK_IDS as unknown as [string, ...string[]];

export const uuid = z.string().uuid('Identifiant invalide.');

/** Le top d'une game : Top 1, 2, 3, 6, 8, 10, ou aucun. */
export const placementSchema = z.union([
  z.literal(1),
  z.literal(2),
  z.literal(3),
  z.literal(6),
  z.literal(8),
  z.literal(10),
  z.null(),
]);

/**
 * Un texte libre — une note de game. React l'échappe à l'affichage ; on en
 * retire en plus les caractères de contrôle et ceux qui retournent le sens de
 * lecture (`sansInvisibles`) : ils servent à faire lire au journal autre chose
 * que ce qui y est écrit.
 */
export const texteLibre = (max: number) =>
  z
    .string()
    .max(max * 2)
    .transform(sansInvisibles)
    .pipe(z.string().max(max));

/** Pseudo : lettres, chiffres, tirets et underscores. Pas de HTML possible. */
export const pseudo = z
  .string()
  .trim()
  .min(2, 'Deux caractères minimum.')
  .max(24, 'Vingt-quatre caractères maximum.')
  .regex(/^[\p{L}\p{N}_\-. ]+$/u, 'Caractères non autorisés dans le pseudo.');

/**
 * Pseudo en jeu (Warzone, identifiant Activision) : tel que le joueur l'écrit.
 * Tout caractère visible est accepté — symboles, katakana… — ; on n'en retire
 * que les invisibles, et la longueur reste bornée. React l'échappe à
 * l'affichage.
 */
export const activisionId = z
  .string()
  .max(LONGUEUR_ACTIVISION.max * 2, 'Soixante caractères au plus.')
  // Sans le « #1234567 » : les captures ne le montrent pas (17/11/2026).
  .transform((s) => sansSuffixeActivision(sansInvisibles(s)))
  .pipe(
    z
      .string()
      .min(LONGUEUR_ACTIVISION.min, 'Écris ton pseudo en jeu.')
      .max(LONGUEUR_ACTIVISION.max, 'Soixante caractères au plus.'),
  );

/** Annoncer une ouverture dans le tchat, depuis l'écran qui l'a ouverte. */
export const annonceOuvertureSchema = z.object({ ouvertureId: uuid });

/** Jouer un Verglas gardé par un joueur, sur la victime qu'il a choisie. */
export const verglasSchema = z.object({ carteId: uuid, cibleId: uuid }).strict();

/** Les données fictives de la page de test : les ajouter, ou les retirer. */

/** Jouer une Cryogénisation gardée : la carte seule, le serveur choisit la game. */
export const figerSchema = z.object({ carteId: uuid }).strict();

/** Lancer une saison : son numéro. La fenêtre de confirmation est à l'écran, le rôle au serveur. */
export const nouvelleSaisonSchema = z.object({ numero: z.number().int().min(1).max(9) }).strict();

/** Jouer un Pacte du Givre : la carte, une game de son porteur, une game d'un autre. */
export const echangeChoisiSchema = z.object({ carteId: uuid, maGameId: uuid, autreGameId: uuid }).strict();

/** Une carte révélée à l'écran — ou, sans ouverture, le rattrapage de ce qui traîne. */
export const revelationSchema = z.object({ ouvertureId: uuid.optional() }).strict();

/** Annoncer une ouverture dans le tchat, depuis l'overlay OBS : sa clé fait foi. */
export const annonceOverlaySchema = z.object({ cle: z.string().max(80), ouvertureId: uuid });

/** Le joueur renseigne son propre pseudo Activision. */
export const monActivisionSchema = z.object({ activisionId });

/** La modération corrige celui d'un joueur. */
export const activisionJoueurSchema = z.object({ playerId: uuid, activisionId: activisionId.nullable() });

export const rarity = z.enum(['C', 'R', 'UR', 'L']);

/** Passer la fenêtre du pseudo en jeu sans le donner : rien d'autre à dire. */
export const passePseudoSchema = z.object({ passe: z.literal(true) }).strict();

export const gameSchema = z.object({
  playerId: uuid,
  kills: z.number().int().min(GAME_LIMITS.minKills).max(GAME_LIMITS.maxKills),
  /** 1, 2, 3 ou aucun classement. */
  placement: placementSchema,
  note: texteLibre(140).optional().nullable(),
  /**
   * Les kills du meilleur tueur de la partie, lus sur la même capture. C'est
   * une donnée de jeu, comme les kills : elle ne sert qu'à la carte « Clone
   * kill du meilleur », qui la borne.
   */
  meilleurKills: z.number().int().min(GAME_LIMITS.minKills).max(GAME_LIMITS.maxKills).optional().nullable(),
  /**
   * La modération sert le Joker du joueur : la game ne compte pas. Le serveur
   * vérifie qu'il en a un ; sinon, la saisie est refusée.
   */
  joker: z.boolean().optional(),
  /**
   * Ni multiplicateur ni bonus ne sont acceptés du client : ils ne peuvent
   * venir que d'une carte de pack, résolue côté serveur à la saisie.
   */
});

export const updateGameSchema = z.object({
  gameId: uuid,
  skipped: z.boolean().optional(),
  note: texteLibre(140).optional().nullable(),
  /**
   * Corriger une capture mal lue : les kills et le placement. Le score, les
   * cartes de la game et ses flocons se recalculent sur le serveur
   * (`corrigeGame`).
   */
  kills: z.number().int().min(GAME_LIMITS.minKills).max(GAME_LIMITS.maxKills).optional(),
  placement: placementSchema.optional(),
});

export const deleteGameSchema = z.object({ gameId: uuid });

/* -------------------------------- Packs ---------------------------------- */

/**
 * Ouvrir un pack : soit un pack de la file, soit un pack à la main.
 *
 * La clé d'idempotence est fournie par le client : deux envois de la même
 * ouverture (double clic, reprise réseau) ne tirent qu'une fois, et le rail
 * rejoue exactement la même carte.
 */
export const ouvrirPackSchema = z
  .object({
    packDuId: uuid.optional(),
    packId: z.enum(packIds).optional(),
    joueurId: uuid.optional(),
    idempotencyKey: z.string().uuid(),
  })
  .refine((v) => v.packDuId !== undefined || v.packId !== undefined, {
    message: 'Précise un pack de la file, ou un pack à ouvrir.',
    path: ['packId'],
  });

/**
 * Réglage de la table d'un pack.
 *
 * `null` veut dire « remets la table du catalogue ». Les poids ne sont pas
 * validés ici : leur somme doit valoir exactement 100 000, et un message
 * indiquant de combien on s'écarte vaut mieux qu'un refus de schéma.
 */
export const adminPackSchema = z.object({
  packId: z.enum(packIds),
  weights: z.record(z.string(), z.number()).nullable(),
});

/* ------------------------------- Batailles ------------------------------- */

export const createBatailleSchema = z.object({
  mise: z.number().int().refine((m) => (DUEL.mises as readonly number[]).includes(m), {
    message: `La mise se choisit parmi ${DUEL.mises.map((m) => m.toLocaleString('fr-FR')).join(', ')} flocons.`,
  }),
  // Toujours une seule manche. Le champ reste accepté, pour ne pas refuser
  // un écran resté ouvert, mais il ne peut valoir que 1.
  manches: z.literal(MANCHES_POSSIBLES[0]).default(MANCHES_POSSIBLES[0]),
});

export const batailleSchema = z.object({ batailleId: uuid });

/* --------------------------------- Twitch -------------------------------- */

/**
 * Un message EventSub, lu après la vérification de sa signature. Seul ce dont
 * le site se sert est décrit ; l'évènement lui-même est lu avec prudence, champ
 * par champ (`lib/domain/twitchSubs.ts`).
 */
export const eventSubSchema = z.object({
  challenge: z.string().min(1).max(512).optional(),
  subscription: z.object({
    type: z.string().max(100),
    status: z.string().max(100).optional(),
  }),
  event: z.record(z.string(), z.unknown()).optional(),
});

/* --------------------------------- Admin --------------------------------- */

export const adminConfigSchema = z.object({
  maxGamesPerPlayer: z.number().int().min(1).max(100).optional(),
  /** Les alertes du live (Modération → Alertes). */
  alertes: z
    .object({
      tchatBoosters: z.boolean().optional(),
    })
    .strict()
    .optional(),
});

/* ----------------------------- Cadeau du jour ----------------------------- */

/** Le cadeau du jour : rien à envoyer, le serveur décide de tout. */
export const cadeauDuJourSchema = z.object({}).strict();

/** La page de test : une carte d'un booster, et une clé pour ne la donner qu'une fois. */
export const carteDeTestSchema = z
  .object({ packId: z.enum(packIds), cardId: z.string().trim().min(1).max(64), cle: uuid })
  .strict();

/** La page de test : retirer la carte qui attend sa game. Rien à envoyer. */
export const retireCarteDeTestSchema = z.object({}).strict();

/** Un Booster Perso acheté : rien qu'une clé, tirée par l'écran, pour ne pas acheter deux fois. */
export const achatBoosterSchema = z.object({ cle: uuid }).strict();

/* ------------------------------ Codes cadeaux ----------------------------- */

/** Le code tapé par un joueur : le serveur le normalise, et décide de tout le reste. */
export const utiliseCodeSchema = z.object({ code: z.string().trim().min(1).max(40) });

/** Un code créé par la modération : un montant, un nombre d'utilisations ; le code est tiré au sort. */
export const creeCodeSchema = z.object({
  // La borne de la saison est revérifiée par `creeCode`.
  montant: z.number().int().min(1).max(SOLDE_MAX_ABSOLU),
  utilisationsMax: z.number().int().min(1).max(UTILISATIONS_MAX),
});

export const desactiveCodeSchema = z.object({ id: uuid });

export const supprimeCodeSchema = z.object({ id: uuid });

/** Saisie des subs : au compteur de la saison, ou remise à zéro. */
export const adminSubsSchema = z.union([
  z.object({ action: z.literal('remise-a-zero') }),
  z.object({ action: z.literal('subs'), delta: z.number().int().min(1).max(10_000) }),
]);

/** Un compte qui ne joue pas dans la ligue, coché ou décoché par la modération. */
export const horsLigueSchema = z.object({ playerId: uuid, horsLigue: z.boolean() }).strict();

/** Le − ou le + du compteur de Boosters Perso d'un joueur. */
export const boostersPersoSchema = z.object({ playerId: uuid, sens: z.enum(['plus', 'moins']) });

/** Redonner un booster cadeau à un joueur : le serveur choisit de quelle réserve. */
export const boosterCadeauSchema = z.object({
  playerId: uuid,
  /** Le compte Twitch du viewer qui les a payés ; sans lui, les plus anciens d'abord. */
  donateur: z.string().trim().min(1).max(64).optional(),
  /** Combien en donner : le serveur vérifie qu'il en reste assez. */
  nombre: z.number().int().min(1).max(100).optional(),
});

/** Mettre en jeu dans les duels les boosters cadeau d'un viewer, ou les en retirer (30/11/2026). */
export const boostersEnDuelSchema = z.object({
  /** Qui les a payés : la clé de la réserve (compte Twitch, « anonyme », `joueur:<id>`). */
  donateur: z.string().trim().min(1).max(64),
  actif: z.boolean(),
});

export type GameInput = z.infer<typeof gameSchema>;
