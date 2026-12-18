/**
 * Forme des données persistées.
 *
 * Volontairement plate et sérialisable en JSON : l'adaptateur mémoire actuel et
 * un futur adaptateur Postgres/Supabase manipuleront exactement ces mêmes
 * enregistrements, si bien que le changement de base ne touchera pas au métier.
 */

import type { Echange } from '@/lib/domain/bataille';
import type { EvenementKind } from '@/lib/domain/rules';
import type { PackId, Placement, Rarity } from '@/lib/domain/types';

/**
 * Ce qu'un compte a le droit de faire : jouer, ou modérer la ligue.
 *
 * Deux rôles. La streameuse et les modérateurs de sa chaîne sont **admin** —
 * l'espace s'appelle « Modération » à l'écran. Il y a eu un rôle modérateur à
 * part, aux droits réduits ; il a été fondu dans admin.
 *
 * Un modérateur peut jouer dans la ligue : aucun admin n'agit donc sur son
 * propre compte de joueur (flocons, subs offerts, games, boosters), et c'est
 * vérifié route par route.
 */
export type PlayerRole = 'joueur' | 'admin';

export interface Player {
  id: string;
  /** Identifiant lisible utilisé dans les URLs. */
  slug: string;
  pseudo: string;
  /** Renseigné à la connexion Twitch. */
  twitchId: string | null;
  twitchLogin: string | null;
  avatarUrl: string | null;
  /**
   * Le pseudo Activision (Call of Duty), tel qu'il apparaît sur le tableau
   * de fin de game. Demandé à la première connexion : c'est lui que la
   * reconnaissance des captures compare aux noms lus, et un pseudo Twitch
   * ne ressemble pas toujours au pseudo en jeu.
   */
  activisionId: string | null;
  /**
   * Quand il a passé la fenêtre du pseudo en jeu sans le donner, ou nul. La
   * fenêtre ne s'ouvre qu'à la première connexion : donné ou passé, elle ne
   * revient plus, sur aucun appareil. La modération peut le renseigner ensuite.
   */
  pseudoJeuPasseA?: string | null;
  /**
   * Il ne joue pas dans la ligue (17/11/2026) : connecté par Twitch, mais pas
   * joueur. Coché à la main par la modération, jamais par défaut. Il n'est ni
   * au classement, ni tiré par une carte ; ses Boosters Perso non ouverts, sauf
   * ceux de bienvenue, forment une réserve de boosters cadeau (`reserveHorsLigue`).
   */
  horsLigue?: boolean;
  snowflakes: number;
  /**
   * Les subs que ce joueur a offerts à la chaîne, sur la saison.
   *
   * C'est ce qui lui vaut ses packs Perso : un tous les cinq. Saisi par la
   * modération, ou plus tard par les notifications Twitch — dans les deux cas
   * le pack est mis en file, jamais ouvert automatiquement.
   */
  subsOfferts: number;
  /**
   * Les créneaux de game gagnés par une carte « Game supplémentaire ». Ils
   * s'ajoutent à la limite de la saison, pour ce joueur seulement.
   */
  creneauxBonus: number;
  /**
   * La fin de son immunité, ou nul. Tant qu'elle court, un malus qui tombe
   * sur une de ses games est paré.
   */
  immuniseJusqua: string | null;
  joinedAt: string;
  active: boolean;
  role: PlayerRole;
  /**
   * Les sessions ouvertes avant cette date ne valent plus rien : la
   * déconnexion la pose, et révoque ainsi tous les jetons du joueur, sur tous
   * ses appareils — un cookie volé ne survit pas à un « Se déconnecter ».
   */
  sessionsDepuis: string | null;
  /**
   * Le rôle a été choisi à la main : la connexion Twitch n'y touche plus.
   * Plus aucun écran ne le pose — les rôles suivent la chaîne à chaque
   * connexion ; le champ reste pour les comptes qui le portent.
   */
  roleManuel: boolean;
  /** Le dernier jour (à Paris, « AAAA-MM-JJ ») où il a pris son cadeau du jour. */
  cadeauDernier?: string | null;
  /** Sa série de jours d'affilée, ce jour-là compris. */
  cadeauSerie?: number | null;
}

/** Trace d'un effet de carte appliqué à une game, avec son delta exact. */
export interface AppliedEffect {
  id: string;
  cardId: string;
  /** L'ouverture de pack d'où vient la carte. */
  ouvertureId: string;
  /** Points ajoutés (positif) ou retirés (négatif). */
  points: number;
  at: string;
  /**
   * Une game qui a changé de main par une carte d'échange (16/11/2026) : le
   * joueur qui l'avait (`de`) et celui qui la reçoit (`vers`).
   */
  de?: string;
  vers?: string;
  /** Le score de la game copié depuis la game d'un autre joueur (Soleil Jumeau). */
  copieDe?: string;
}

/**
 * Une game mise de côté (16/12/2026) : saisie pour un joueur qui a déjà le
 * nombre de games du seuil de la saison (`uneParSessionApres`). Ni points, ni
 * flocons, ni carte : elle attend la fin de sa session, où la meilleure de la
 * session devient une vraie game (`regleSessionsEchues`) et les autres
 * s'effacent. Seule la modération les voit.
 */
export interface GameEnAttente {
  id: string;
  playerId: string;
  /** Son pseudo à la saisie, pour lire la table dans Supabase (18/12/2026) ; le site lit le joueur. */
  pseudo: string | null;
  kills: number;
  placement: Placement;
  note: string | null;
  /** Les kills du meilleur tueur de la partie, pour les cartes qui les copient. */
  meilleurKills: number | null;
  saisieA: string;
  /** Qui l'a saisie : le compte de modération. */
  saisiePar: string;
}

export interface Game {
  id: string;
  playerId: string;
  kills: number;
  placement: Placement;
  /**
   * Somme des effets de cartes appliqués. Recalculée à partir de `applied` :
   * c'est un cache, jamais une source de vérité.
   */
  bonusPoints: number;
  /** Une game passée reste visible mais ne compte pas. */
  skipped: boolean;
  /** Score recalculé côté serveur à chaque écriture. Jamais accepté du client. */
  score: number;
  note: string | null;
  playedAt: string;
  createdAt: string;
  /** Effets de cartes appliqués, dans l'ordre. */
  applied: AppliedEffect[];
}

/**
 * Un pack qui attend d'être ouvert.
 *
 * C'est la file de l'écran d'administration : ce que les subs, les paliers et
 * les fins de saison ont mis en attente, et que la streameuse ouvre à
 * l'antenne, un par un. Un pack dû n'a pas encore de carte — le tirage n'a
 * lieu qu'à l'ouverture.
 */
export interface PackDu {
  id: string;
  packId: PackId;
  /** Le joueur pour qui le pack s'ouvre. Nul pour un pack collectif. */
  joueurId: string | null;
  /** Pourquoi il est dû : « 5 subs offerts », « palier 50 », « 60 games ». */
  raison: string;
  creeA: string;
  /** Renseigné à l'ouverture. Un pack ouvert reste dans la file, comme trace. */
  ouvertureId: string | null;
  /**
   * Un booster cadeau : le compte Twitch de qui l'a payé sans être inscrit, et
   * dont la modération l'a redonné à ce joueur. Nul sinon. C'est ce qui le
   * retire de la réserve, et de ce que l'autre recevra s'il s'inscrit.
   */
  donDe?: string | null;
}

/** Une game montrée au tirage des games : de quoi la reconnaître à l'écran. */
export interface GameMontree {
  id: string;
  /** Son rang parmi les games du joueur, de la première jouée à la dernière. */
  numero: number;
  score: number;
  kills: number;
  top: Placement;
}

/**
 * Le troisième tirage d'une ouverture (12/11/2026) : la game, ou les games,
 * qu'une carte des roues de la Summer va toucher — tirées au sort, ou
 * désignées par la carte (sa pire, sa meilleure). Décidé par le serveur à
 * l'ouverture, comme la carte et les joueurs ; l'écran et l'overlay le
 * déroulent, et la carte, révélée, frappe ces games-là (`regleRoue`).
 */
export interface GamesTirees {
  /** Tirées au sort : le rail tourne. Désignées par la carte : elles s'allument. */
  hasard: boolean;
  /** Ce qui lie les games de deux joueurs : un échange de score, une copie, une fusion. */
  lien?: 'echange' | 'copie' | 'fusion' | null;
  /**
   * Par bénéficiaire, dans l'ordre de l'ouverture : ce que la carte prend
   * chez lui — rien (nul) quand elle ne prend pas de game chez lui.
   */
  parJoueur: ({
    joueurId: string;
    pseudo: string;
    /** « une game au hasard », « sa pire game »… */
    libelle: string;
    visees: GameMontree[];
    /** Celles parmi lesquelles le sort a pris : ce qui défile sur le rail. */
    parmi: GameMontree[];
  } | null)[];
}

/** Une ouverture de pack : le tirage, et sur qui il est tombé. */
export interface OuverturePack {
  id: string;
  packId: PackId;
  cardId: string;
  rarity: Rarity;
  /** Le joueur pour qui le pack a été ouvert, ou nul pour un pack collectif. */
  joueurId: string | null;
  /** Les joueurs sur qui la carte est tombée. */
  beneficiaires: string[];
  /** La chance appliquée au tirage, entre 0 et 1. Zéro pour un pack collectif. */
  chance: number;
  /** Qui a ouvert : le sujet de session de la modération. */
  ouvertPar: string;
  openedAt: string;
  /** Rejoue la même réponse si la requête est renvoyée (double clic, reprise réseau). */
  idempotencyKey: string;
  /** Quand elle a été annoncée dans le tchat — une fois et une seule (`annonceOuverture`). */
  annonceeA?: string | null;
  /** Les games que la carte va toucher, quand elle en prend : voir `GamesTirees`. */
  games?: GamesTirees | null;
}

/**
 * Une carte reçue par un joueur.
 *
 * Elle naît à l'ouverture d'un pack. Le plus souvent elle attend la game
 * suivante, où son effet est calculé, journalisé dans `game.applied`, et le
 * résultat écrit ici. Une carte qui relève une game déjà jouée se règle dès
 * que le joueur en a une sans carte ; des flocons, un créneau ou une immunité
 * se règlent dans l'instant.
 */
export interface CarteEnAttente {
  id: string;
  joueurId: string;
  cardId: string;
  ouvertureId: string;
  creeA: string;
  consommeeA: string | null;
  /** La game sur laquelle la carte s'est appliquée. */
  gameId: string | null;
  /** Ce que la carte a fait, en une phrase. */
  resultat: string | null;
  /**
   * Pour une carte à deux : l'identifiant partagé par les deux cartes de la
   * paire. La première game saisie attend la seconde ; la seconde résout les
   * deux. Nul pour une carte ordinaire.
   */
  paireId: string | null;
  /**
   * Des points comptés au total du joueur hors de toute game : le coup d'un
   * Verglas (−20). Nul, ou absent, pour une carte ordinaire, dont les points
   * sont dans la game qu'elle a touchée.
   */
  points?: number | null;
  /**
   * Ce que la carte a fait au total du joueur, en points, une fois réglée :
   * le compte rendu de l'ouverture (12/11/2026) dit qui gagne, qui perd.
   * Écrit pour les cartes des roues ; nul pour les autres.
   */
  bilan?: number | null;
}

export interface LedgerEntry {
  id: string;
  playerId: string;
  /** Positif = crédit, négatif = débit. Toujours un entier. */
  delta: number;
  balanceAfter: number;
  reason: string;
  refId: string | null;
  createdAt: string;
}

/** Trace inaltérable des actions sensibles, pour pouvoir remonter un abus. */
export interface AuditEntry {
  id: string;
  actor: string;
  action: string;
  targetId: string | null;
  detail: string;
  at: string;
}

export interface LeagueConfig {
  maxGamesPerPlayer: number;
  /** Subs cumulés de la saison : la modération et Twitch l'incrémentent, par `addSubs()`. */
  totalSubs: number;
  seasonStartsAt: string;
  seasonEndsAt: string;
  /**
   * La génération des liens d'overlay OBS. Chaque lien porte la sienne ; en
   * changer révoque d'un coup tous les liens donnés jusque-là.
   */
  overlayGeneration: number;
  /**
   * Les derniers messages de Twitch déjà comptés (une heure au plus) : Twitch
   * renvoie un message qu'il croit perdu, il ne doit compter qu'une fois.
   */
  twitchVus: { id: string; le: string }[];
  /** La saison en cours : ses réglages sont dans `SAISONS`. */
  numero?: number;
  /**
   * La dernière remise à zéro de la ligue : le registre des subs ne compte
   * que ce qui l'a suivie. Nul : jamais remise à zéro.
   */
  remiseA?: string | null;
  /**
   * Les alertes du tchat (16/11/2026) : couper l'annonce des boosters dans le
   * tchat, pour tester pendant que la streameuse est en live. L'overlay n'y
   * est pas soumis. Absent : tout est allumé.
   */
  alertes?: Partial<AlertesLive>;
  /**
   * Les boosters cadeau mis en jeu dans les duels (30/11/2026), par qui les a
   * payés (la clé de `donDe`) : combien il en reste à gagner, et son pseudo.
   * La modération les active depuis le tableau de bord ; un duel gagné peut en
   * faire tomber un (`tireBoosterDuel`). Absent : aucun.
   */
  boostersEnDuel?: Record<string, BoostersEnDuel>;
}

/** Les boosters cadeau d'un viewer mis en jeu dans les duels. */
export interface BoostersEnDuel {
  pseudo: string;
  /** Ceux qui restent à gagner. */
  nombre: number;
}

/** Ce que les alertes du tchat laissent passer. */
export interface AlertesLive {
  /** Le message du tchat à chaque ouverture de booster. */
  tchatBoosters: boolean;
}

/** Les alertes du tchat, réglage par réglage : tout est allumé par défaut. */
export function alertesDe(config: Pick<LeagueConfig, 'alertes'>): AlertesLive {
  return { tchatBoosters: config.alertes?.tchatBoosters ?? true };
}

/** Un versement déclenché par les subs Twitch, conservé pour l'historique. */
export interface SubEvent {
  id: string;
  at: string;
  /** Subs ajoutés lors de cette saisie. */
  delta: number;
  totalAfter: number;
  /** Libellés des paliers franchis. */
  milestones: string[];
  /** Flocons versés à chaque joueur actif. */
  snowflakesEach: number;
  /** Packs mis en file par cette saisie. */
  packs: PackId[];
  recipients: number;
}

/**
 * Réglage d'un pack décidé par l'administration.
 *
 * Le catalogue reste la source de vérité par défaut ; ceci ne fait que le
 * recouvrir. Un pack sans réglage garde exactement la table de
 * `lib/domain/catalog.ts`, et retirer le réglage suffit à y revenir.
 */
export interface ReglagePack {
  packId: PackId;
  /** Table de raretés. Somme exacte : 100 000. */
  weights: Record<Rarity, number>;
  updatedAt: string;
}

/**
 * Un affrontement.
 *
 * Deux camps misent **la même somme**, tirent le même nombre de cartes manche
 * par manche, et celui dont les cartes totalisent la plus haute somme de
 * raretés remporte le pot — les deux mises réunies.
 *
 * Les cartes tirées ne sont que des cartes de comparaison : personne ne les
 * garde. Elles sont consignées pour que la partie soit rejouable à l'écran et
 * vérifiable dans le journal.
 */
export interface Bataille {
  id: string;
  /** Le format : au meilleur de 1, 3 ou 5 manches. */
  manches: number;
  /** La mise de chaque camp, en flocons. Le pot vaut le double. */
  mise: number;
  hoteId: string;
  /** Nul tant que personne n'a rejoint. `BOT` : le bot, retiré depuis — il reste dans les anciens duels. */
  adversaireId: string | null;
  statut: 'ATTENTE' | 'TERMINEE' | 'ANNULEE';
  /** Les cartes tirées par camp, dans l'ordre des manches. Vide tant qu'on attend. */
  /**
   * Les cartes des anciens duels, d'avant le duel de flocons. Vide pour
   * les nouveaux ; gardé pour relire l'historique.
   */
  tirages: { camp: string; cardIds: string[]; relances: number[]; score: number }[];
  /** Les lancers du duel de flocons, échange par échange, égalités comprises. */
  echanges: Echange[];
  vainqueurId: string | null;
  creeeA: string;
  resolueA: string | null;
  /**
   * Le booster cadeau que ce duel a fait gagner à son vainqueur (30/11/2026) :
   * le booster mis en file, et qui l'avait payé. Nul ou absent : aucun.
   */
  boosterCadeau?: BoosterGagneEnDuel | null;
}

/** Un booster cadeau gagné en duel. */
export interface BoosterGagneEnDuel {
  packDuId: string;
  /** La clé de qui l'a payé (`PackDu.donDe`). */
  donDe: string;
  pseudo: string;
}

/**
 * L'identifiant réservé au bot, l'adversaire virtuel des premiers duels. On ne
 * joue plus contre lui ; on le lit encore dans les duels d'avant. Aucun joueur
 * ne peut le porter.
 */
export const CAMP_BOT = 'BOT';

/**
 * Un évènement déclenché par un palier de subs, avec sa fenêtre.
 *
 * Il est conservé après sa fin : c'est l'historique de ce que le chat a
 * déclenché, et la modération doit pouvoir le relire.
 */
export interface EvenementActif {
  id: string;
  kind: EvenementKind;
  label: string;
  description: string;
  startsAt: string;
  endsAt: string;
  /** Le total de subs qui l'a déclenché. */
  declencheA: number;
}

/**
 * Un code cadeau : des flocons que la modération met en jeu, et que les
 * joueurs récupèrent en tapant le code (l'icône cadeau, près de leur solde).
 *
 * Chaque utilisation est un crédit au grand livre, avec le code en référence :
 * c'est lui qui compte les utilisations. Le code ne garde que ses réglages.
 */
export interface CodeCadeau {
  id: string;
  /** Ce que les joueurs tapent : lettres et chiffres, en majuscules. Unique. */
  code: string;
  /** Les flocons versés à chaque utilisation. */
  montant: number;
  /** Le nombre de joueurs qui peuvent s'en servir, chacun une fois. */
  utilisationsMax: number;
  actif: boolean;
  creeLe: string;
  /** Qui l'a créé : il ne peut pas s'en servir lui-même. */
  creePar: string;
}

/**
 * Un sub compté depuis Twitch : le registre que lit la modération — qui a sub
 * ou offert, combien, quand. Comme le journal, il ne se charge pas avec le
 * reste de la base : il se lit à part (`Store.subsTwitch`).
 */
export interface SubTwitch {
  /** L'identifiant du message Twitch : un geste, une ligne. */
  id: string;
  le: string;
  genre: 'sub' | 'resub' | 'cadeau';
  /** L'identifiant Twitch de qui a sub ou offert ; nul pour un cadeau anonyme. */
  twitchId: string | null;
  pseudo: string;
  /** Un pour un sub ou un resub, le nombre offert pour un cadeau. */
  nombre: number;
  /** Le niveau du sub : 1, 2 ou 3. Un sub de niveau 3 vaut un Booster Perso à qui l'a payé. */
  niveau: number;
}

export interface Database {
  /** Incrémentée à chaque migration de forme. */
  version: number;
  config: LeagueConfig;
  players: Player[];
  games: Game[];
  /** Les games mises de côté, en attente de la fin de leur session. */
  gamesEnAttente: GameEnAttente[];
  packsDus: PackDu[];
  ouvertures: OuverturePack[];
  cartesEnAttente: CarteEnAttente[];
  ledger: LedgerEntry[];
  subEvents: SubEvent[];
  audit: AuditEntry[];
  reglagesPacks: ReglagePack[];
  batailles: Bataille[];
  evenements: EvenementActif[];
  codesCadeaux: CodeCadeau[];
  /** Le registre des subs : toujours vide au chargement, on n'y fait qu'ajouter. */
  subsTwitch: SubTwitch[];
}
