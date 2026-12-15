/**
 * Constantes de la saison. Un seul endroit à toucher pour rééquilibrer la ligue.
 *
 * Ces valeurs ne sont jamais lues depuis le client : elles sont importées par
 * les routes serveur et par le rendu, mais un navigateur qui les modifie ne
 * modifie que son propre affichage.
 */

import type { PackId, Placement, Rarity } from './types';

export const SEASON = {
  name: 'Winter Ligue',
  edition: 'Saison 1',
  /** Bornes indicatives affichées dans l'entête. */
  startsAt: '2026-12-01T00:00:00.000Z',
  endsAt: '2027-03-01T00:00:00.000Z',
  /** Nombre de joueurs qualifiés pour la finale. */
  finalistCount: 6,
  /**
   * La chaîne Twitch de la ligue, en minuscules : sa streameuse administre,
   * ne joue pas, et n'a jamais de game. `TWITCH_BROADCASTER_LOGIN` la remplace.
   */
  chaine: 'lriaa',
} as const;

/* ------------------------------- Scoring -------------------------------- */

/** Points fixes accordés au classement de fin de partie. */
export const PLACEMENT_POINTS: Record<'1' | '2' | '3', number> = {
  '1': 20,
  '2': 15,
  '3': 8,
};

/** Les tops qu'une game peut porter, dans l'ordre de la saisie. */
export const TOPS: readonly Exclude<Placement, null>[] = [1, 2, 3, 6, 8, 10];

/**
 * Le top d'une position au classement de la partie : la position elle-même
 * jusqu'à 3, puis le plus petit Top 6, 8 ou 10 qui la contient ; au-delà de
 * 10, aucun.
 */
export function topDePosition(position: number | null): Placement {
  if (position === null || !Number.isInteger(position) || position < 1) return null;
  return TOPS.find((t) => position <= t) ?? null;
}

export function placementPoints(placement: Placement): number {
  if (placement === null) return 0;
  return PLACEMENT_POINTS[String(placement) as '1' | '2' | '3'] ?? 0;
}

/** Bornes de saisie d'une game. Toute valeur hors bornes est rejetée. */
export const GAME_LIMITS = {
  minKills: 0,
  maxKills: 60,
  /**
   * Bornes du cumul de bonus sur une seule game. Large, mais pas infini : une
   * game ne doit jamais peser plus que quelques bonnes parties réunies.
   */
  minBonusPoints: -80,
  maxBonusPoints: 80,
} as const;

/**
 * Nombre de games comptabilisées par joueur, ajustable par la modération.
 *
 * Aligné sur la Summer Ligue. À ce volume, un joueur assidu termine autour de
 * 1 000 points : une carte plafonnée à 25 points pèse alors 2 % de sa saison,
 * mais 17 % de celle d'un joueur occasionnel. Les cartes sont donc surtout un
 * outil de rattrapage.
 *
 * C'est aussi le seuil du pack Finisseur : la dernière game saisie l'ouvre.
 */
export const DEFAULT_MAX_GAMES_PER_PLAYER = 60;

/**
 * Les saisons de la Winter Ligue (décidé le 12/11/2026).
 *
 *  - **Saison 1, la Mini Ligue** (du 22 novembre au 4 janvier) : 33 games, le
 *    Booster Finisseur s'ouvre à la 30ᵉ ; passé la 30ᵉ, une seule game compte
 *    par session de jeu avec Lriaa (une heure et demie) ; pas de finale.
 *  - **Saison 2** (du 4 janvier à la mi-mars) : tout remis à zéro ; le Booster
 *    Finisseur à la 60ᵉ game, puis cinq games de plus, une par session — 65 en
 *    tout (décidé le 12/11/2026).
 *
 * La saison en cours est celle de la base (`config.numero`). On en change par
 * le bouton « Nouvelle saison » de la modération, réservé à qui la lance
 * (`RESPONSABLES_SAISON`), qui remet la ligue à zéro et règle la limite.
 */
export interface ParametresSaison {
  numero: number;
  nom: string;
  /** La limite de games par joueur, que la remise à zéro règle. */
  games: number;
  /** Le Booster Finisseur tombe à cette game. */
  finisseurA: number;
  /**
   * À partir de ce nombre de games, une seule compte par session : ses games
   * saisies sont mises de côté, et la meilleure compte (`MEILLEURE_DE_SESSION_MINUTES`) ;
   * null : pas de règle.
   */
  uneParSessionApres: number | null;
  /** Combien de joueurs vont en finale ; zéro : pas de finale. */
  finalistes: number;
  /**
   * Le solde maximum de flocons (18/11/2026) : 30 000 en Mini Ligue, 50 000 en
   * saison 2. Ce que rapportent les games ne change pas ; la chance pleine (×4)
   * s'atteint à ce solde, et les paliers de chance suivent (`paliersChance`).
   */
  soldeMax: number;
  /**
   * Les games qu'il faut pour être tiré par la Glaciation (« 3 joueurs figent
   * leur meilleure game », 27/11/2026) : 15 en Mini Ligue, 30 en saison 2.
   */
  glaciationApres: number;
  /**
   * Ses dates, telles que l'accueil les écrit sous « Saison N » : indicatives,
   * l'organisation les arrête au fil de la saison (12/11/2026).
   */
  periode: string;
  debut: string;
  fin: string;
}

/**
 * Une game par session, passé le seuil de la saison (16/12/2026, à la demande de
 * l'organisation) : les games saisies pour un joueur qui a déjà ses 30 games (60
 * en saison 2) sont mises de côté, et la meilleure — le plus de points, kills et
 * top — compte ce délai après la première de la session. Une session dure
 * environ 1 h 30 : une heure de marge, pour un retard ou une saisie tardive.
 */
export const MEILLEURE_DE_SESSION_MINUTES = 150;

export const SAISONS: readonly ParametresSaison[] = [
  {
    numero: 1,
    nom: 'Saison 1 · Mini Ligue',
    // 33 games, le Finisseur à la 30ᵉ (15/11/2026 ; 38 et 35 jusque-là).
    games: 33,
    finisseurA: 30,
    uneParSessionApres: 30,
    finalistes: 0,
    soldeMax: 30_000,
    glaciationApres: 15,
    periode: 'du 22 novembre au 4 janvier',
    debut: '2026-11-22T00:00:00.000+01:00',
    fin: '2027-01-04T00:00:00.000+01:00',
  },
  {
    numero: 2,
    nom: 'Saison 2',
    games: 65,
    finisseurA: 60,
    uneParSessionApres: 60,
    finalistes: 6,
    soldeMax: 50_000,
    glaciationApres: 30,
    periode: 'du 4 janvier à mi-mars',
    debut: '2027-01-04T00:00:00.000+01:00',
    fin: '2027-03-15T00:00:00.000+01:00',
  },
];

/** La saison du calendrier : la première qui n'est pas encore finie, ou la dernière. */
export function saisonDuMoment(now = new Date()): ParametresSaison {
  return SAISONS.find((s) => Date.parse(s.fin) > now.getTime()) ?? SAISONS[SAISONS.length - 1];
}

/** Les réglages d'une saison ; la dernière connue pour un numéro inconnu. */
export function parametresSaison(numero: number | undefined): ParametresSaison {
  return SAISONS.find((s) => s.numero === numero) ?? SAISONS[0];
}

/**
 * Les games qu'il faut pour qu'une carte « fige ta meilleure game » de la ligue
 * tombe sur un joueur : celles de la saison pour la Glaciation (15, puis 30) ;
 * aucune pour une carte sans seuil (la Statue de Givre du Finisseur).
 */
export function gamesPourFiger(minGames: number, numero: number | undefined): number {
  return minGames > 0 ? parametresSaison(numero).glaciationApres : 0;
}

/** Le solde maximum de flocons de la saison en cours. */
export function soldeMaxDe(numero: number | undefined): number {
  return parametresSaison(numero).soldeMax;
}

/** Le plus haut solde maximum, toutes saisons : la borne des formulaires. */
export const SOLDE_MAX_ABSOLU = Math.max(...SAISONS.map((s) => s.soldeMax));

/**
 * Qui peut lancer une nouvelle saison et remettre la ligue à zéro : son
 * identifiant Twitch, lu en base (Jex3_).
 */
export const RESPONSABLES_SAISON: readonly string[] = [
  '207954362', // Jex3_
];

/* ------------------------------- Économie ------------------------------- */

/**
 * Les flocons viennent du **jeu** — kills et placements : c'est ce qui crée
 * un écart *entre* joueurs, un bon joueur est plus riche qu'un mauvais —, et
 * des codes cadeaux que la modération lâche pendant le stream. Les subs n'en
 * versent plus : ils font tomber des boosters de la ligue et des évènements
 * (voir SUBS plus bas), pour tout le monde à la fois.
 *
 * Ils servent à trois choses : se miser dans les affrontements, améliorer
 * les taux de rareté quand un pack s'ouvre pour soi — voir `CHANCE` —, et
 * s'échanger contre un Booster Perso (`ACHAT_PERSO`). Rien d'autre.
 */
export const ECONOMY = {
  /** Flocons gagnés par kill. */
  perKill: 10,
  /**
   * Flocons gagnés selon le placement, en plus des kills. Un Top 1 vaut
   * vingt-cinq kills.
   *
   * Calibré sur la Summer Ligue : sur une saison de soixante games, les plus
   * assidus y faisaient de 300 à 1 000 kills et de 35 à 52 Top 1 — soit, ici,
   * de 15 000 à 23 000 flocons de games, une trentaine de milliers avec les
   * Avalanches, les cartes, le cadeau du jour et les codes. À mi-chemin du
   * plafond : le reste se gagne en duel.
   */
  perPlacement: { '1': 250, '2': 200, '3': 125 } as Record<'1' | '2' | '3', number>,
  /** Rien pour une game jouée : ce sont les kills et les tops qui paient. */
  participation: 0,
  /** Rien à l'inscription : on part de zéro, et la première game rapporte. */
  welcomeGrant: 0,
  // Le solde maximum dépend de la saison : `ParametresSaison.soldeMax`,
  // `soldeMaxDe` (18/11/2026). Le solde n'y dépasse jamais ; le plafond — et
  // la chance pleine, ×4 — ne s'atteint qu'en gagnant des duels.
} as const;

/* --------------------------- Subs Twitch --------------------------------- */

/** Ce qu'un palier de subs fait tomber : un booster de la ligue. */
export type SubRewardKind = 'PACK';

export interface SubMilestone {
  /** Tous les N subs cumulés de la saison. */
  every: number;
  kind: SubRewardKind;
  /** Le booster mis en file. */
  packId: PackId;
  label: string;
  description: string;
}

/**
 * Paliers de subs. Chaque palier se déclenche à *chaque* multiple atteint, et
 * met un booster de la ligue en file : la streameuse l'ouvre à l'antenne, et
 * la carte tombe sur tout le monde ou sur un joueur tiré au sort — jamais sur
 * quelqu'un que le chat aurait choisi. Les subs ne versent pas de flocons.
 */
export const SUB_MILESTONES: readonly SubMilestone[] = [
  // Commu tous les 35 subs, Folie tous les 150 (décidé le 02/11/2026 ; 50 et
  // 200 jusque-là).
  {
    every: 35,
    kind: 'PACK',
    packId: 'commu',
    label: 'Booster Commu',
    description: 'Un Booster Commu à ouvrir à l’antenne : sa carte tombe sur ceux que le sort désigne.',
  },
  {
    every: 150,
    kind: 'PACK',
    packId: 'folie',
    label: 'Booster Folie',
    description: 'Un Booster Folie à ouvrir à l’antenne : la carte la plus forte de la saison.',
  },
];

export const SUBS = {
  milestones: SUB_MILESTONES,
  /** Incréments proposés dans le panneau de modération. */
  adminSteps: [1, 5, 10, 25, 50, 100] as const,
} as const;

/* ------------------------------- Les packs ------------------------------- */

export const PACKS_REGLES = {
  /**
   * Un pack Perso tous les N subs offerts par un même joueur, de niveau 1 ou
   * 2 — et un par sub de niveau 3, voir `packsPersoAcquis`.
   *
   * C'est la seule chose qu'un sub achète à quelqu'un en particulier, et elle
   * est bornée : le pack ne contient que des bonus, sur une seule game.
   */
  persoTousLes: 5,
} as const;

/**
 * Les packs Perso que valent les subs payés par un même joueur : un tous les
 * `persoTousLes` subs offerts de niveau 1 ou 2, et un par sub de niveau 3 —
 * pris pour soi ou offert, nouveau ou resub. Un sub de niveau 3 coûte à peu
 * près cinq subs simples : il vaut ce que valent cinq subs offerts. Il compte
 * pour un au compteur de la saison, comme les autres.
 *
 * La modération les ajoute à la main ; ceci ne fait que dire combien.
 */
export function packsPersoAcquis(offerts: number, niveau3 = 0): number {
  return Math.floor(Math.max(0, offerts) / PACKS_REGLES.persoTousLes) + Math.max(0, Math.floor(niveau3));
}

/* ----------------------- Évènements de subs ------------------------------ */

/**
 * Ce qu'un évènement change, le temps qu'il dure.
 *
 *  - `FLOCONS_A_TOUS`    — des flocons versés tout de suite, la même somme à
 *    chaque joueur du classement, même sans game (27/11/2026) : l'Avalanche ;
 *  - `FLOCONS_DOUBLES`   — les gains de game doublés (l'ancienne Avalanche) ;
 *  - `CARTES_RENFORCEES` — les points des cartes majorés de moitié (plus aucun
 *    palier ne déclenche ces deux-là, mais d'anciens évènements les portent) ;
 *  - `COMMU_ACCELERE`    — le Booster Commu tombe tous les
 *    `COMMU_ACCELERE_TOUS_LES` subs au lieu de son palier habituel.
 */
export type EvenementKind = 'FLOCONS_A_TOUS' | 'FLOCONS_DOUBLES' | 'CARTES_RENFORCEES' | 'COMMU_ACCELERE';

/** Les genres d'évènement que le site sait lire, pour écarter le reste au chargement. */
export const EVENEMENT_KINDS: readonly EvenementKind[] = [
  'FLOCONS_A_TOUS',
  'FLOCONS_DOUBLES',
  'CARTES_RENFORCEES',
  'COMMU_ACCELERE',
];

export interface EvenementSubs {
  /** Tous les N subs cumulés. */
  every: number;
  kind: EvenementKind;
  /** Zéro pour un évènement qui se règle d'un coup, sans fenêtre. */
  dureeMinutes: number;
  /** Les flocons versés à chaque joueur au déclenchement, pour `FLOCONS_A_TOUS`. */
  flocons?: number;
  label: string;
  /** La phrase entière, pour le bandeau et les règles. */
  description: string;
  /** Le même effet en trois mots, pour une carte : « Flocons ×2 ». */
  resume: string;
}

/** Pendant une Tempête, le Booster Commu tombe tous les N subs. */
export const COMMU_ACCELERE_TOUS_LES = 20;

/**
 * Ce que l'Avalanche verse à chaque joueur (décidé le 02/11/2026). Sur une
 * saison de 2 000 subs, vingt Avalanches font 2 000 flocons : une dizaine de
 * games moyennes, assez pour se sentir, pas pour remplacer les games.
 */
export const AVALANCHE_FLOCONS = 100;

/**
 * Les paliers qui déclenchent un évènement, et ce qu'ils déclenchent.
 *
 * Ils s'ajoutent aux paliers des boosters de la ligue. L'Avalanche verse ses
 * flocons tout de suite ; la Tempête de neige — tous les 250 subs, deux jours
 * durant (17/11/2026 ; 500 subs et quatre jours avant) — change les règles,
 * et fait tomber le Booster Commu bien plus souvent.
 *
 * Tous profitent à tout le monde, et pareil : l'Avalanche verse la même somme
 * à chaque joueur du classement, quel que soit celui qui a payé les subs.
 */
export const EVENEMENTS_SUBS: readonly EvenementSubs[] = [
  {
    every: 100,
    kind: 'FLOCONS_A_TOUS',
    dureeMinutes: 0,
    label: 'Avalanche',
    description: `${AVALANCHE_FLOCONS} flocons pour chaque joueur de la ligue, versés tout de suite.`,
    resume: `+${AVALANCHE_FLOCONS} ❄ à tous`,
    flocons: AVALANCHE_FLOCONS,
  },
  {
    every: 250,
    kind: 'COMMU_ACCELERE',
    dureeMinutes: 2 * 24 * 60,
    label: 'Tempête de neige',
    description: `Pendant 2 jours, le Booster Commu tombe tous les ${COMMU_ACCELERE_TOUS_LES} subs au lieu de ${SUB_MILESTONES[0].every}.`,
    resume: `Commu tous les ${COMMU_ACCELERE_TOUS_LES} subs`,
  },
];

/** Les facteurs qu'un évènement applique. Un seul par genre, jamais cumulés. */
export const FACTEURS_EVENEMENTS: Record<EvenementKind, number> = {
  // Il ne multiplie rien : il verse, une fois.
  FLOCONS_A_TOUS: 1,
  FLOCONS_DOUBLES: 2,
  CARTES_RENFORCEES: 1.5,
  // Il ne multiplie rien : il change le palier du Booster Commu.
  COMMU_ACCELERE: 1,
};

/** Une durée d'évènement, lisible : « 1 h », « 2 h », « 4 jours ». */
export function dureeLisible(minutes: number): string {
  if (minutes >= 24 * 60) {
    const jours = Math.round(minutes / (24 * 60));
    return `${jours} jour${jours > 1 ? 's' : ''}`;
  }
  return `${Math.round(minutes / 60)} h`;
}

/** Les évènements dont un palier a été franchi entre deux totaux de subs. */
export function evenementsDeclenches(from: number, to: number): EvenementSubs[] {
  const declenches: EvenementSubs[] = [];
  for (const e of EVENEMENTS_SUBS) {
    const avant = Math.floor(from / e.every);
    const apres = Math.floor(to / e.every);
    for (let i = 0; i < apres - avant; i += 1) declenches.push(e);
  }
  return declenches;
}

/**
 * Le facteur en vigueur pour un genre, à partir des genres actifs.
 *
 * Pas de cumul : plusieurs évènements du même genre donnent le facteur du
 * genre, une fois.
 */
export function facteurEvenement(kind: EvenementKind, actifs: readonly EvenementKind[]): number {
  return actifs.includes(kind) ? FACTEURS_EVENEMENTS[kind] : 1;
}

/**
 * Le prochain évènement à tomber, celui dont le palier est le plus proche.
 *
 * À égalité de distance, le plus grand palier gagne : c'est lui qu'on annonce,
 * les autres tombent de toute façon en même temps.
 */
export function prochainEvenement(totalSubs: number): {
  evenement: EvenementSubs;
  remaining: number;
  progress: number;
} | null {
  let meilleur: { evenement: EvenementSubs; remaining: number; progress: number } | null = null;
  for (const e of EVENEMENTS_SUBS) {
    const dans = e.every - (totalSubs % e.every);
    const candidat = { evenement: e, remaining: dans, progress: (totalSubs % e.every) / e.every };
    if (
      !meilleur ||
      dans < meilleur.remaining ||
      (dans === meilleur.remaining && e.every > meilleur.evenement.every)
    ) {
      meilleur = candidat;
    }
  }
  return meilleur;
}

/**
 * D'où compte le Booster Commu accéléré : le palier de Tempête qui a ouvert la
 * fenêtre, retrouvé d'après le total qui l'a déclenchée.
 */
export function departAccelere(declencheA: number): number {
  const tempete = EVENEMENTS_SUBS.find((e) => e.kind === 'COMMU_ACCELERE')!;
  return Math.floor(declencheA / tempete.every) * tempete.every;
}

/** Un palier du compteur de subs : un booster ou un évènement. */
export interface PalierAVenir {
  genre: 'PACK' | 'EVENEMENT';
  /** Le booster, pour un palier de booster. */
  packId?: PackId;
  /** Le genre d'évènement, pour un palier d'évènement. */
  kind?: EvenementKind;
  label: string;
  every: number;
  /** Ce qu'il fait, en une phrase, quand il y a à expliquer : un évènement, un Commu accéléré. */
  explication: string | null;
  /** Combien de subs il manque. */
  remaining: number;
  /** Où l'on en est du cycle, de 0 à 1. */
  progress: number;
  /** Le Booster Commu tombe plus souvent : une Tempête de neige court. */
  accelere?: boolean;
}

/**
 * Les paliers que montre le compteur de subs : les boosters de la ligue et les
 * évènements, du plus petit palier au plus grand. Pendant une Tempête
 * (`commuDepuis`, le total d'où elle compte), le Booster Commu suit son palier
 * accéléré.
 */
export function paliersDuCompteur(totalSubs: number, commuDepuis: number | null = null): PalierAVenir[] {
  const position = (every: number, origine = 0) => {
    const fait = (totalSubs - origine) % every;
    return { remaining: every - fait, progress: fait / every };
  };
  const paliers: PalierAVenir[] = [
    ...SUB_MILESTONES.map((m): PalierAVenir => {
      const accelere = m.packId === 'commu' && commuDepuis !== null && totalSubs >= commuDepuis;
      const every = accelere ? COMMU_ACCELERE_TOUS_LES : m.every;
      return {
        genre: 'PACK',
        packId: m.packId,
        label: m.label,
        every,
        explication: null,
        accelere,
        ...position(every, accelere ? (commuDepuis ?? 0) : 0),
      };
    }),
    ...EVENEMENTS_SUBS.map(
      (e): PalierAVenir => ({
        genre: 'EVENEMENT',
        kind: e.kind,
        label: e.label,
        every: e.every,
        explication: e.description,
        ...position(e.every),
      }),
    ),
  ];
  return paliers.sort((a, b) => a.every - b.every);
}

/** Un palier tel que l'overlay du compteur le montre : ce qu'il fait, et ce qu'il reste. */
export interface PalierAffiche {
  label: string;
  /** Ce qu'il fait, en une phrase. */
  description: string;
  restant: number;
  progression: number;
  /** Le Booster Commu accéléré par une Tempête. */
  accelere: boolean;
}

/**
 * Les paliers du compteur, du plus proche au plus lointain, avec leur phrase :
 * l'overlay des subs les fait défiler. `tempeteA` : le total qui a ouvert la
 * Tempête en cours, s'il y en a une.
 */
export function paliersAffiches(total: number, tempeteA: number | null): PalierAffiche[] {
  return paliersDuCompteur(total, tempeteA === null ? null : departAccelere(tempeteA))
    .map((p) => ({
      label: p.label,
      description:
        p.genre === 'PACK'
          ? p.accelere
            ? `Tempête en cours : un Booster Commu tous les ${p.every} subs.`
            : (SUB_MILESTONES.find((m) => m.packId === p.packId)?.description ?? '')
          : (p.explication ?? ''),
      restant: p.remaining,
      progression: p.progress,
      accelere: p.accelere === true,
    }))
    .sort((a, b) => a.restant - b.restant);
}

/** Prochain palier atteint pour chaque type, à partir d'un total de subs. */
export function nextMilestone(
  totalSubs: number,
): { milestone: SubMilestone; remaining: number; progress: number } | null {
  let best: { milestone: SubMilestone; remaining: number; progress: number } | null = null;
  for (const milestone of SUB_MILESTONES) {
    const remaining = milestone.every - (totalSubs % milestone.every);
    const progress = (milestone.every - remaining) / milestone.every;
    if (!best || remaining < best.remaining) best = { milestone, remaining, progress };
  }
  return best;
}

/**
 * Paliers franchis en passant de `from` à `to` subs. Retourne une entrée par
 * franchissement — passer de 0 à 120 met donc deux Boosters Commu en file.
 *
 * Pendant une Tempête — `commuDepuis`, le total d'où elle compte —, le Booster
 * Commu ne suit plus ses multiples habituels : il tombe tous les
 * `COMMU_ACCELERE_TOUS_LES` subs comptés depuis ce total. Avant lui, la règle
 * habituelle.
 */
export function crossedMilestones(from: number, to: number, commuDepuis: number | null = null): SubMilestone[] {
  const crossed: SubMilestone[] = [];
  const franchis = (a: number, b: number, every: number, origine = 0) =>
    b > a ? Math.floor((b - origine) / every) - Math.floor((a - origine) / every) : 0;
  for (const milestone of SUB_MILESTONES) {
    let n: number;
    if (milestone.packId === 'commu' && commuDepuis !== null) {
      const bascule = Math.max(from, Math.min(to, commuDepuis));
      n =
        franchis(from, bascule, milestone.every) +
        franchis(Math.max(from, commuDepuis), to, COMMU_ACCELERE_TOUS_LES, commuDepuis);
    } else {
      n = franchis(from, to, milestone.every);
    }
    for (let i = 0; i < n; i += 1) crossed.push(milestone);
  }
  return crossed;
}

/* ----------------------------- Raretés et taux --------------------------- */

/** Ordre d'affichage et de comparaison des raretés. */
export const RARITY_ORDER: Record<Rarity, number> = {
  C: 0,
  R: 1,
  UR: 2,
  L: 3,
};

/**
 * LA table des taux de base. C'est ici, et nulle part ailleurs, qu'on règle la
 * rareté.
 *
 * Les poids sont exprimés **sur 100 000** plutôt qu'en pourcentages : on peut
 * ainsi descendre au millième de pour cent sans jamais manipuler de flottant,
 * et la somme se vérifie exactement (un test échoue si elle ne fait pas
 * 100 000).
 *
 * Un pack ne donne qu'**une** carte. Le Perso tire à ces taux : une
 * légendaire sur cent, une ultra rare sur treize (proposés par la streameuse,
 * appliqués le 02/11/2026 : à une sur cinq cents, la légendaire ne tombait
 * presque jamais).
 *
 * Sur une saison de l'ordre de 300 Perso, cela fait trois légendaires et
 * deux douzaines d'ultra rares, davantage avec la chance. La légendaire reste
 * un évènement, et personne ne l'a pour une poignée de subs. Le Perso, le seul
 * qui s'obtient en offrant des subs, reste le plus sobre en légendaires :
 * offrir davantage ne doit pas faire tirer mieux que jouer.
 */
export const RARITY_WEIGHTS_BASE: Record<Rarity, number> = {
  C: 80_000, // 80 %
  R: 11_000, // 11 %
  UR: 8_000, // 8 %
  L: 1_000, // 1 %
};

/** Total attendu de n'importe quelle table de poids. */
export const WEIGHT_TOTAL = 100_000;

/**
 * La chance : ce que les flocons font aux taux.
 *
 * Quand un booster s'ouvre **pour un joueur**, son solde de flocons pousse les
 * raretés vers le haut. Le poids de chaque rareté au-dessus de la commune est
 * multiplié par le **multiplicateur** de son palier, la commune absorbe la
 * différence, et la somme reste exactement `WEIGHT_TOTAL`.
 *
 * Quinze paliers, de ×1 à 0 flocon à ×4 au plafond. En jouant toute la saison,
 * on finit vers ×2,5 ou ×3 ; ×3,5 et ×4 passent par les duels. Au Booster
 * Perso, ×4 fait passer la légendaire de 1 % à 4 % — une sur vingt-cinq —
 * et l'ultra rare de 8 % à 32 %. Un joueur riche tire mieux, il ne tire pas à
 * coup sûr, et les flocons ne s'achètent pas : ils se gagnent en jouant.
 *
 * Ouvrir un booster ne dépense pas de flocons : les mêmes servent à miser
 * dans les affrontements. Tenir son solde pour tirer mieux, le risquer pour
 * le doubler, ou le dépenser pour un Booster Perso de plus (`ACHAT_PERSO`),
 * au prix de sa chance : c'est tout l'arbitrage que la monnaie propose.
 *
 * Les Boosters Commu et Folie ne s'ouvrent pour personne : aucune chance ne
 * s'y applique.
 */
const PALIERS_CHANCE_50K: readonly { des: number; multiplicateur: number }[] = [
  { des: 0, multiplicateur: 1 },
  { des: 1_000, multiplicateur: 1.1 },
  { des: 2_000, multiplicateur: 1.2 },
  { des: 3_000, multiplicateur: 1.3 },
  { des: 4_500, multiplicateur: 1.4 },
  { des: 6_000, multiplicateur: 1.5 },
  { des: 8_000, multiplicateur: 1.6 },
  { des: 10_000, multiplicateur: 1.7 },
  { des: 12_500, multiplicateur: 1.8 },
  { des: 15_000, multiplicateur: 1.9 },
  { des: 18_000, multiplicateur: 2 },
  { des: 25_000, multiplicateur: 2.5 },
  { des: 32_000, multiplicateur: 3 },
  { des: 40_000, multiplicateur: 3.5 },
  { des: 50_000, multiplicateur: 4 },
];

/**
 * Les paliers de chance d'une saison (18/11/2026) : ceux d'un solde maximum de
 * 50 000, ramenés à son solde maximum — ×4 à 30 000 en Mini Ligue —, arrondis
 * à la centaine. Le dernier tombe pile sur le solde maximum.
 */
export function paliersChance(soldeMax: number): readonly { des: number; multiplicateur: number }[] {
  const echelle = soldeMax / 50_000;
  return PALIERS_CHANCE_50K.map((p) => ({ des: Math.round((p.des * echelle) / 100) * 100, multiplicateur: p.multiplicateur }));
}

export const CHANCE = {
  /** La chance maximale : ×4. */
  max: 3,
} as const;

/** Le palier de chance d'un solde : le plus haut dont il atteint le seuil. */
export function palierDeChance(solde: number, soldeMax: number): { des: number; multiplicateur: number } {
  const s = Number.isFinite(solde) ? solde : 0;
  const paliers = paliersChance(soldeMax);
  let palier = paliers[0];
  for (const p of paliers) if (s >= p.des) palier = p;
  return palier;
}

/** La chance d'un joueur, entre 0 et `CHANCE.max`, d'après son solde et le solde maximum de la saison. */
export function chanceDe(solde: number, soldeMax: number): number {
  return Math.round((palierDeChance(solde, soldeMax).multiplicateur - 1) * 100) / 100;
}

/** Le multiplicateur de chance, de 1 à 4, tel qu'on l'affiche : « ×2,5 ». */
export function multiplicateurChance(solde: number, soldeMax: number): number {
  return palierDeChance(solde, soldeMax).multiplicateur;
}

/** Le palier suivant, pour dire combien il manque ; null au plafond. */
export function palierSuivant(solde: number, soldeMax: number): { des: number; multiplicateur: number } | null {
  return paliersChance(soldeMax).find((p) => p.des > (Number.isFinite(solde) ? solde : 0)) ?? null;
}

/** « ×1,4 », « ×2 », « ×2,5 ». */
export function libelleMultiplicateur(chance: number): string {
  return `×${(1 + chance).toLocaleString('fr-FR', { maximumFractionDigits: 2 })}`;
}

/**
 * Une table de raretés poussée par la chance. Somme exacte, poids entiers.
 *
 * Si la poussée dépasse ce que la commune peut céder — une table réglée à la
 * main avec très peu de communes — les raretés hautes sont ramenées à
 * proportion pour que la commune ne tombe jamais sous zéro.
 */
export function poidsAvecChance(
  weights: Record<Rarity, number>,
  chance: number,
): Record<Rarity, number> {
  const c = Math.max(0, Math.min(CHANCE.max, chance));
  if (c === 0) return { ...weights };

  const hautes: Rarity[] = ['R', 'UR', 'L'];
  const pousses = {} as Record<Rarity, number>;
  let total = 0;
  for (const r of hautes) {
    pousses[r] = Math.round(weights[r] * (1 + c));
    total += pousses[r];
  }
  if (total > WEIGHT_TOTAL) {
    // On ne peut pas donner plus que tout : on ramène à l'échelle, et la
    // commune tombe à zéro.
    let reparti = 0;
    for (const r of hautes) {
      pousses[r] = Math.floor((pousses[r] * WEIGHT_TOTAL) / total);
      reparti += pousses[r];
    }
    pousses.L += WEIGHT_TOTAL - reparti;
    pousses.C = 0;
    return pousses;
  }
  pousses.C = WEIGHT_TOTAL - total;
  return pousses;
}

/**
 * Le jeton **Winter Spin** : l'emplacement se rejoue, avec de meilleurs taux.
 *
 * Il n'existe que dans les affrontements. Ce n'est pas une carte : le joueur
 * ne le garde pas, il n'a pas d'effet en jeu. C'est un résultat d'emplacement,
 * consommé dans l'instant par un second tirage.
 *
 * `chance` est tirée **avant** la rareté, et séparément d'elle, pour que les
 * tables de raretés gardent leur somme exacte. `weights` sert au second tirage.
 */
export const WINTER_SPIN = {
  /** Chance par emplacement, sur `WEIGHT_TOTAL`. */
  chance: 80,
  /** La table du second tirage. Somme exacte de `WEIGHT_TOTAL`. */
  weights: {
    C: 0,
    R: 40_000,
    UR: 40_000,
    L: 20_000,
  } as Record<Rarity, number>,
} as const;

/** Probabilité d'une rareté, en pourcentage, pour l'affichage. */
export function rarityPercent(weights: Record<Rarity, number>, rarity: Rarity): number {
  return (weights[rarity] / WEIGHT_TOTAL) * 100;
}

/* ------------------------------- Les cartes ------------------------------ */

/**
 * Les derniers du classement, pour les cartes qui leur donnent un coup de
 * pouce : le dernier tiers de la ligue, un joueur au moins, trois au plus.
 */
export const QUEUE_DU_CLASSEMENT = { part: 3, max: 3 } as const;

export function tailleDeLaQueue(joueurs: number): number {
  if (joueurs <= 0) return 0;
  return Math.max(
    1,
    Math.min(QUEUE_DU_CLASSEMENT.max, Math.floor(joueurs / QUEUE_DU_CLASSEMENT.part)),
  );
}

/**
 * Les créneaux de game gagnés par une carte « Game supplémentaire ».
 *
 * Trois au plus par joueur et par saison : c'est la seule carte dont l'effet
 * dure au-delà d'une game, et sans borne elle ferait jouer davantage celui
 * pour qui l'on ouvre davantage de boosters. Au-delà, la carte verse des
 * flocons à la place.
 */
export const CRENEAUX_BONUS = {
  max: 3,
  /** Ce que la carte verse quand le joueur a déjà tous ses créneaux. */
  floconsDeRepli: 1_000,
} as const;

/* ---------------------------- Les affrontements -------------------------- */

/**
 * Le duel de flocons : deux camps misent la même somme et s'affrontent en une
 * bataille de boules de neige (`lib/domain/bataille.ts`) ; le gagnant rafle
 * les deux mises.
 *
 * Une chance sur deux pour chacun, et l'espérance est nulle — le site ne
 * prend rien au passage.
 *
 * La mise se choisit parmi quatre montants, mille flocons au plus (décidé le
 * 02/11/2026). Jusqu'à cinquante mille, trois victoires en « tout miser »
 * menaient au plafond en une soirée : le duel doit pimenter une saison, pas
 * la remplacer.
 */
export const DUEL = {
  mises: [100, 250, 500, 1_000],
  miseMin: 100,
  miseMax: 1_000,
  /**
   * Les duels qu'un joueur peut laisser en attente à la fois. Chacun est
   * annoncé sur le stream : sans borne, un joueur pouvait en lancer cinquante
   * d'affilée et occuper l'écran des minutes durant.
   */
  enAttenteMax: 3,
  /**
   * Les boosters cadeau mis en jeu dans les duels (30/11/2026) : la chance, sur
   * `WEIGHT_TOTAL`, qu'un duel gagné en fasse tomber un, en plus du pot. Un au
   * plus par duel ; la mise n'y change rien. 5 % depuis le 30/11/2026 au soir (20 %
   * le premier jour : 11 boosters partis en quelques duels).
   */
  chanceBoosterCadeau: 5_000,
  /**
   * Les boosters cadeau qu'un joueur peut gagner en duel par jour (heure de
   * Paris), décidé le 30/11/2026 : deux joueurs qui enchaînaient les duels l'un
   * contre l'autre en raflaient sept en une demi-heure.
   */
  boostersCadeauParJour: 1,
} as const;

/* ---------------------------- Le cadeau du jour --------------------------- */

/**
 * Le cadeau du jour : quelques flocons pour qui passe sur le site, chaque jour.
 *
 * Quarante par jour, et le septième jour d'affilée un Booster Perso au lieu de
 * flocons (décidé le 02/11/2026 : des boosters aussi pour qui n'a pas les
 * moyens de sub) — puis la semaine recommence, tant que la série tient. Un
 * jour manqué la fait repartir du premier. 100 flocons par jour depuis le
 * 29/11/2026 (40 avant) : sur la Mini Ligue (six semaines), un joueur présent
 * tous les jours en tire environ 3 800 flocons et six Boosters Perso — de
 * quoi compter, pas de quoi remplacer ses games ni approcher le plafond sans
 * duel.
 *
 * Ouvert dès l'inscription, sans attendre de game (décidé le 02/11/2026). Il
 * fallait une game avant, contre les comptes secondaires qui nourriraient un
 * compte principal en duel : les mises plafonnées à mille flocons bornent ce
 * risque.
 */
export const CADEAU_DU_JOUR = {
  parJour: 100,
  /** Le dernier jour de la semaine ne verse pas de flocons : il met ce booster en file. */
  septiemeJour: 'perso',
  cycle: 7,
} as const;

/**
 * Les Jokers (décidé le 02/11/2026) : chaque joueur en reçoit trois à son
 * inscription, et en garde cinq au plus. Un Joker tiré quand il en a déjà
 * cinq est consommé sans effet ; redescendu sous cinq, il peut remonter.
 */
export const JOKERS = {
  depart: 3,
  max: 5,
} as const;

/**
 * Les Boosters Perso offerts à qui rejoint la ligue (décidé le 15/11/2026,
 * une semaine avant l'ouverture) : mis en file d'office à la création du
 * compte, comme les Jokers de départ. La même chose pour tous : rien ne
 * s'achète. La streameuse n'en reçoit pas.
 */
export const BOOSTERS_DE_BIENVENUE = 3;
/** La raison écrite sur ces boosters dans la file. */
export const RAISON_BIENVENUE = 'bienvenue dans la ligue';

/**
 * Un Booster Perso contre des flocons, depuis le solde du menu (décidé le
 * 02/11/2026). Le prix est dépensé : le solde baisse, et la chance aux
 * boosters avec lui (`PALIERS_CHANCE`) — l'écran le dit avant l'achat. Ce
 * qu'on gagne en cartes, on le perd en taux.
 */
export const ACHAT_PERSO = {
  prix: 5_000,
} as const;

/**
 * La clé d'une ouverture faite par la page de test commence ainsi : ce n'est
 * pas un vrai tirage, l'overlay du live ne la joue pas, et seule une carte de
 * test se retire.
 */
export const PREFIXE_OUVERTURE_TEST = 'test:';

/**
 * Les boosters que l'overlay ne joue pas (15/11/2026) : le Commu et le Folie,
 * la streameuse les ouvre elle-même, à l'écran. L'overlay ne montre que les
 * boosters ouverts pour un joueur — le Perso et le Finisseur. Écartés dès la
 * lecture (`fluxOverlay`) : sinon cinq d'affilée remplissaient le lot, et les
 * suivants ne remontaient plus.
 */
export const HORS_OVERLAY: readonly string[] = ['commu', 'folie'];
