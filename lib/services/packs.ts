import 'server-only';

/**
 * Les packs : la file, l'ouverture, et ce qui en sort.
 *
 * ## Le principe
 *
 * Personne n'achète de pack. Ils sont **dus** — par les subs qu'un joueur a
 * offerts, par un palier de la saison, par une saison jouée jusqu'au bout — et
 * mis en file. La streameuse les ouvre à l'antenne, un par un, depuis l'écran
 * d'administration. Le tirage a lieu à ce moment-là, ici, dans la transaction ;
 * le rail à l'écran ne fait que révéler ce qui est déjà écrit.
 *
 * ## Ce qui n'est jamais laissé au client
 *
 * La rareté, la carte, sur qui elle tombe. Le navigateur envoie l'identifiant
 * d'un pack dû, ou un pack et un joueur ; il reçoit une ouverture complète.
 *
 * ## Le catalogue et les réglages
 *
 * Le catalogue de `lib/domain/catalog.ts` reste la référence. L'administration
 * peut lui superposer une table de raretés par pack ; retirer le réglage
 * suffit à retrouver le catalogue. `resolvedPack()` est la seule lecture
 * légitime dès qu'un pack sert au jeu.
 */

import { chaineDeLaLigue } from '@/lib/auth/twitch';
import type { Bataille, BoosterGagneEnDuel, Database, OuverturePack, PackDu, Player, SubTwitch } from '@/lib/db/entities';
import { jourDeParis } from '@/lib/domain/cadeauDuJour';
import { gamesAuTirage, type TirageJoueurs } from '@/lib/domain/tirage';
import { DONATEUR_ANONYME, persoEnAttente, type PersoEnAttente } from '@/lib/domain/twitchSubs';
import { newId } from '@/lib/db/store';
import { estUneCourse, getCard, getPack, joueursTires, momentDe, PACKS } from '@/lib/domain/catalog';
import { pick, secureInt, tirePack } from '@/lib/domain/rng';
import {
  ACHAT_PERSO,
  chanceDe,
  DUEL,
  gamesPourFiger,
  soldeMaxDe,
  parametresSaison,
  packsPersoAcquis,
  poidsAvecChance,
  RAISON_BIENVENUE,
  tailleDeLaQueue,
  WEIGHT_TOTAL,
} from '@/lib/domain/rules';
import { rank, totalsFor } from '@/lib/domain/scoring';
import { estLaStreameuse } from '@/lib/domain/streameuse';
import {
  type ActionRoue,
  type CardDefinition,
  type MomentCarte,
  type PackDefinition,
  type PackId,
  RARITIES,
  type Rarity,
} from '@/lib/domain/types';
import { carteQuiAttend, choisitGamesRoue, estFigee, gamesSansCarte, regleCartesSansAttendre } from './effects';
import { audit, debit } from './ledger';
import { aJoueToutesSesGames, estImmunise, gamesComptees, pointsHorsGame } from './league';

export class PackError extends Error {
  constructor(
    message: string,
    readonly code:
      | 'PACK_INCONNU'
      | 'TABLE_INVALIDE'
      | 'PACK_DU_INCONNU'
      | 'DEJA_OUVERT'
      | 'JOUEUR_REQUIS'
      | 'JOUEUR_INTROUVABLE'
      | 'STREAMEUSE'
      | 'HORS_LIGUE'
      | 'AUCUN_DU'
      | 'AUCUN_BENEFICIAIRE'
      | 'CARTE_EN_ATTENTE'
      | 'FLOCONS_INSUFFISANTS'
      | 'CARTE_INCONNUE',
  ) {
    super(message);
    this.name = 'PackError';
  }
}

/* ------------------------------- Réglages -------------------------------- */

/** Un pack, réglage appliqué, ou null si l'identifiant est inconnu. */
export function resolvedPack(db: Database, packId: string): PackDefinition | null {
  const base = getPack(packId);
  if (!base) return null;
  const reglage = db.reglagesPacks.find((r) => r.packId === base.id);
  return reglage ? { ...base, weights: reglage.weights } : base;
}

/** Tous les packs, réglages appliqués, dans l'ordre du catalogue. */
export function resolvedPacks(db: Database): PackDefinition[] {
  return PACKS.map((p) => resolvedPack(db, p.id)!);
}

/**
 * Vérifie une table de raretés, et lève si elle ne tient pas.
 *
 * La somme doit valoir **exactement** 100 000 : c'est la plage dans laquelle
 * `pickWeighted` tire. Une somme fausse rend les taux affichés mensongers
 * sans que personne puisse s'en apercevoir. D'où le refus net plutôt qu'une
 * normalisation silencieuse.
 */
export function verifieTable(weights: Record<string, number>): Record<Rarity, number> {
  const table = {} as Record<Rarity, number>;
  let somme = 0;

  for (const rarity of RARITIES) {
    const valeur = weights[rarity];
    if (!Number.isInteger(valeur) || valeur < 0) {
      throw new PackError(
        `Le poids de la rareté ${rarity} doit être un entier positif ou nul.`,
        'TABLE_INVALIDE',
      );
    }
    table[rarity] = valeur;
    somme += valeur;
  }

  if (somme !== WEIGHT_TOTAL) {
    const ecart = somme - WEIGHT_TOTAL;
    throw new PackError(
      `La table doit totaliser exactement ${WEIGHT_TOTAL.toLocaleString('fr-FR')} — il y a ${Math.abs(ecart).toLocaleString('fr-FR')} ${ecart > 0 ? 'de trop' : 'de moins'}.`,
      'TABLE_INVALIDE',
    );
  }

  return table;
}

/**
 * Enregistre le réglage d'un pack. À appeler dans une transaction.
 * Passer `null` remet le catalogue — la marche arrière reste à un geste.
 */
export function reglagePack(
  db: Database,
  packId: string,
  weights: Record<string, number> | null,
): PackDefinition {
  const base = getPack(packId);
  if (!base) throw new PackError('Pack inconnu.', 'PACK_INCONNU');

  const reste = db.reglagesPacks.filter((r) => r.packId !== base.id);
  if (weights === null) {
    db.reglagesPacks = reste;
    return base;
  }
  const table = verifieTable(weights);
  db.reglagesPacks = [...reste, { packId: base.id, weights: table, updatedAt: new Date().toISOString() }];
  return { ...base, weights: table };
}

/* -------------------------------- La file -------------------------------- */

/** Met un pack en file. */
export function ajoutePackDu(
  db: Database,
  packId: PackId,
  joueurId: string | null,
  raison: string,
): PackDu {
  const du: PackDu = {
    id: newId(),
    packId,
    joueurId,
    raison,
    creeA: new Date().toISOString(),
    ouvertureId: null,
  };
  db.packsDus.push(du);
  return du;
}

/**
 * Un Booster Perso acheté avec des flocons (`ACHAT_PERSO`) : le prix est
 * débité au grand livre, et le booster mis en file, à ouvrir comme les
 * autres — avec la chance du solde qui reste. À appeler dans une transaction.
 *
 * Le navigateur n'envoie qu'une clé d'achat, tirée à l'ouverture de la
 * fenêtre : une requête rejouée avec la même clé n'achète pas deux fois. Le
 * prix, le solde et le droit d'acheter se décident ici.
 */
export function acheteBoosterPerso(
  db: Database,
  joueurId: string,
  cle: string,
): { solde: number; dejaAchete: boolean } {
  const joueur = db.players.find((p) => p.id === joueurId && p.active);
  if (!joueur) throw new PackError('Joueur introuvable.', 'JOUEUR_INTROUVABLE');
  if (estLaStreameuse(joueur, chaineDeLaLigue())) {
    throw new PackError('La streameuse ne tire pas de cartes.', 'STREAMEUSE');
  }
  if (joueur.horsLigue) throw new PackError('Tu ne joues pas dans la ligue : pas de Booster Perso.', 'HORS_LIGUE');
  if (db.ledger.some((l) => l.playerId === joueurId && l.reason === 'ACHAT_BOOSTER' && l.refId === cle)) {
    return { solde: joueur.snowflakes, dejaAchete: true };
  }
  const { prix } = ACHAT_PERSO;
  if (joueur.snowflakes < prix) {
    throw new PackError(
      `Il te manque ${(prix - joueur.snowflakes).toLocaleString('fr-FR')} ❄ pour un Booster Perso.`,
      'FLOCONS_INSUFFISANTS',
    );
  }
  debit(db, joueurId, prix, 'ACHAT_BOOSTER', cle);
  ajoutePackDu(db, 'perso', joueurId, `acheté ${prix.toLocaleString('fr-FR')} flocons`);
  return { solde: joueur.snowflakes, dejaAchete: false };
}

/**
 * Les Boosters Perso que des subs payés valent à qui les a payés, mis en file
 * d'office : un par sub T3, pris ou offert, et un tous les
 * `PACKS_REGLES.persoTousLes` subs offerts de niveau 1 ou 2 — voir
 * `packsPersoAcquis`. Les subs offerts s'additionnent sur la saison
 * (`subsOfferts`) : trois aujourd'hui et deux demain en valent un.
 *
 * La streameuse n'en reçoit pas. Celui qui veut offrir le sien à un autre
 * joueur le demande à la modération : un − chez lui, un + chez l'autre, dans
 * le classement (`ajusteBoostersPerso`).
 *
 * À appeler dans une transaction. Renvoie le nombre de boosters mis en file.
 */
export function crediteBoostersPerso(
  db: Database,
  joueur: Player,
  subs: { niveau3: number; offerts: number },
  raison: string,
  /** Ceux que la modération a déjà redonnés à d'autres : ils ne lui reviennent pas. */
  dejaDonnes = 0,
): number {
  if (!joueur.active || estLaStreameuse(joueur, chaineDeLaLigue())) return 0;
  const avant = joueur.subsOfferts;
  joueur.subsOfferts = avant + Math.max(0, subs.offerts);
  const gagnes = Math.max(
    0,
    packsPersoAcquis(joueur.subsOfferts, subs.niveau3) - packsPersoAcquis(avant) - Math.max(0, dejaDonnes),
  );
  for (let i = 0; i < gagnes; i += 1) ajoutePackDu(db, 'perso', joueur.id, raison);
  if (gagnes > 0) {
    audit(
      db,
      'twitch',
      'BOOSTER_PERSO_GAGNE',
      joueur.id,
      `${joueur.pseudo} : +${gagnes} Booster${gagnes > 1 ? 's' : ''} Perso (${raison})`,
    );
  }
  return gagnes;
}

/** Les boosters cadeau déjà redonnés, par compte Twitch de qui les a payés. */
export function boostersCadeauDonnes(db: Database): Map<string, number> {
  const donnes = new Map<string, number>();
  for (const p of db.packsDus) if (p.donDe) donnes.set(p.donDe, (donnes.get(p.donDe) ?? 0) + 1);
  return donnes;
}

/**
 * Redonne des boosters cadeau à un joueur de la ligue.
 *
 * Un booster cadeau, c'est un Booster Perso payé par quelqu'un qui n'est pas
 * inscrit (`persoEnAttente`). La modération choisit de qui il vient — le viewer
 * qui l'a payé, et qui a dit à qui le donner (décidé le 03/11/2026) — et
 * combien : six boosters d'un viewer se répartissent, deux à l'un, quatre à
 * l'autre. Sans viewer choisi, ils se prennent sur les plus anciens. Chacun
 * retient le compte Twitch de qui l'a payé (`donDe`) : il sort de la réserve,
 * et ne lui sera pas versé s'il s'inscrit plus tard. La streameuse n'en reçoit
 * pas.
 *
 * Le registre se lit hors de la base (`Store.subsTwitch`) : on le passe.
 * À appeler dans une transaction.
 */
export function donneBoosterCadeau(
  db: Database,
  joueurId: string,
  registre: readonly SubTwitch[],
  auteur: string,
  choix: { donateur?: string; nombre?: number } = {},
): { boostersPerso: number; reserve: number; donateur: string; nombre: number } {
  const joueur = db.players.find((p) => p.id === joueurId && p.active);
  if (!joueur) throw new PackError('Joueur introuvable.', 'JOUEUR_INTROUVABLE');
  if (estLaStreameuse(joueur, chaineDeLaLigue())) {
    throw new PackError('La streameuse ne joue pas : pas de Booster Perso pour elle.', 'STREAMEUSE');
  }
  if (joueur.horsLigue) throw new PackError(`${joueur.pseudo} ne joue pas dans la ligue.`, 'HORS_LIGUE');
  const nombre = choix.nombre ?? 1;

  // Des boosters d'un compte qui ne joue pas : les siens changent de main.
  if (choix.donateur?.startsWith(SOURCE_HORS_LIGUE)) {
    const source = db.players.find((p) => SOURCE_HORS_LIGUE + p.id === choix.donateur && p.horsLigue);
    if (!source) throw new PackError('Ce compte n’a plus de booster cadeau à donner.', 'AUCUN_DU');
    const siens = boostersADonner(db, source.id);
    if (siens.length < nombre) {
      throw new PackError(
        `Il ne reste que ${siens.length} booster${siens.length > 1 ? 's' : ''} cadeau de ${source.pseudo}.`,
        'AUCUN_DU',
      );
    }
    for (const du of siens.slice(0, nombre)) {
      du.joueurId = joueur.id;
      du.raison = `booster cadeau, de ${source.pseudo}`;
      du.donDe = choix.donateur;
    }
    rabotteEnDuel(db, choix.donateur, siens.length - nombre);
    const boostersPerso = db.packsDus.filter(
      (p) => p.packId === 'perso' && p.joueurId === joueur.id && p.ouvertureId === null,
    ).length;
    audit(
      db,
      auteur,
      'BOOSTER_CADEAU_DONNE',
      joueur.id,
      `${joueur.pseudo} reçoit ${nombre} booster${nombre > 1 ? 's' : ''} cadeau de ${source.pseudo}, qui ne joue pas`,
    );
    return { boostersPerso, reserve: siens.length - nombre, donateur: source.pseudo, nombre };
  }
  if (!Number.isInteger(nombre) || nombre < 1) throw new PackError('Nombre de boosters invalide.', 'AUCUN_DU');

  const inscrits = new Set(db.players.map((p) => p.twitchId).filter((id): id is string => Boolean(id)));
  const toutes = persoEnAttente(registre, inscrits, boostersCadeauDonnes(db))
    .filter((s) => s.restants > 0)
    .sort((a, b) => a.premier.localeCompare(b.premier));
  const totalReserve = toutes.reduce((n, s) => n + s.restants, 0);
  if (totalReserve === 0) throw new PackError('Plus aucun booster cadeau à redonner.', 'AUCUN_DU');
  const sources = choix.donateur ? toutes.filter((s) => s.twitchId === choix.donateur) : toutes;
  if (sources.length === 0) throw new PackError('Ce viewer n’a plus de booster cadeau à donner.', 'AUCUN_DU');
  const disponibles = sources.reduce((n, s) => n + s.restants, 0);
  if (disponibles < nombre) {
    throw new PackError(
      `Il ne reste que ${disponibles} booster${disponibles > 1 ? 's' : ''} cadeau${choix.donateur ? ` payé${disponibles > 1 ? 's' : ''} par ${sources[0].pseudo}` : ''}.`,
      'AUCUN_DU',
    );
  }

  // Un par un, du plus ancien viewer au plus récent : chacun retient le sien.
  let reste = nombre;
  const payeurs: string[] = [];
  for (const source of sources) {
    const pris = Math.min(reste, source.restants);
    for (let i = 0; i < pris; i++) {
      const du = ajoutePackDu(db, 'perso', joueur.id, `booster cadeau, payé par ${source.pseudo}`);
      du.donDe = source.twitchId;
    }
    if (pris > 0) payeurs.push(source.pseudo);
    rabotteEnDuel(db, source.twitchId, source.restants - pris);
    reste -= pris;
    if (reste === 0) break;
  }

  const reserve = totalReserve - nombre;
  const boostersPerso = db.packsDus.filter(
    (p) => p.packId === 'perso' && p.joueurId === joueur.id && p.ouvertureId === null,
  ).length;
  const donateur = payeurs.join(', ');
  audit(
    db,
    auteur,
    'BOOSTER_CADEAU_DONNE',
    joueur.id,
    `${joueur.pseudo} reçoit ${nombre} booster${nombre > 1 ? 's' : ''} cadeau payé${nombre > 1 ? 's' : ''} par ${donateur} (réserve : ${reserve})`,
  );
  return { boostersPerso, reserve, donateur, nombre };
}

/**
 * Le compteur de Boosters Perso d'un joueur, réglé par la modération — comme
 * les roues perso de la Summer Ligue. Les subs payés y mettent d'office ce
 * qu'ils valent (`crediteBoostersPerso`) ; la modération le corrige ici.
 *
 * Un Booster Perso peut passer d'un joueur à un autre quand celui qui l'a
 * gagné l'offre : un − chez l'un, un + chez l'autre. Le compteur,
 * c'est le nombre de Boosters Perso en file pour ce joueur, pas encore ouverts :
 * `+` en met un en file, `−` retire le plus récent. La streameuse n'en reçoit
 * pas ; un membre de la modération peut régler le sien. Chaque geste est au
 * journal.
 */
export function ajusteBoostersPerso(
  db: Database,
  joueurId: string,
  sens: 'plus' | 'moins',
  auteur: string,
): { boostersPerso: number } {
  const joueur = db.players.find((p) => p.id === joueurId && p.active);
  if (!joueur) throw new PackError('Joueur introuvable.', 'JOUEUR_INTROUVABLE');
  if (estLaStreameuse(joueur, chaineDeLaLigue())) {
    throw new PackError('La streameuse ne joue pas : pas de Booster Perso pour elle.', 'STREAMEUSE');
  }
  if (joueur.horsLigue) {
    throw new PackError(`${joueur.pseudo} ne joue pas dans la ligue : ses boosters sont des boosters cadeau.`, 'HORS_LIGUE');
  }

  const enFile = () => db.packsDus.filter((p) => p.packId === 'perso' && p.joueurId === joueurId && p.ouvertureId === null);
  if (sens === 'plus') {
    ajoutePackDu(db, 'perso', joueurId, 'ajouté par la modération');
  } else {
    const dernier = enFile().sort((a, b) => b.creeA.localeCompare(a.creeA))[0];
    if (!dernier) throw new PackError(`${joueur.pseudo} n’a pas de Booster Perso en attente.`, 'PACK_DU_INCONNU');
    db.packsDus = db.packsDus.filter((p) => p.id !== dernier.id);
  }

  const n = enFile().length;
  audit(
    db,
    auteur,
    sens === 'plus' ? 'BOOSTER_PERSO_AJOUTE' : 'BOOSTER_PERSO_RETIRE',
    joueurId,
    `${joueur.pseudo} : ${n} Booster(s) Perso en attente`,
  )
  return { boostersPerso: n };
}

/**
 * Met en file le pack Finisseur d'un joueur qui vient d'atteindre le seuil de
 * la saison (`finisseurA` : la 30ᵉ game de la Mini Ligue, la dernière sinon).
 * Une fois par joueur et par saison : la limite peut être relevée par la
 * modération, le pack n'en tombe pas une seconde fois.
 */
export function verifieFinisseur(db: Database, joueurId: string): PackDu | null {
  const jouees = gamesComptees(db, joueurId);
  const seuil = Math.min(parametresSaison(db.config.numero).finisseurA, db.config.maxGamesPerPlayer);
  if (jouees < seuil) return null;
  const deja = db.packsDus.some((p) => p.packId === 'finisseur' && p.joueurId === joueurId);
  if (deja) return null;
  return ajoutePackDu(db, 'finisseur', joueurId, `${jouees} games jouées`);
}

/**
 * Le joueur est-il au palier du Finisseur (`finisseurA` : la 30ᵉ game de la
 * Mini Ligue, la 60ᵉ de la saison 2 ; ses games jouées, sans les Jokers) ?
 */
export function auPalierFinisseur(db: Database, joueurId: string): boolean {
  const jouees = gamesComptees(db, joueurId);
  const seuil = Math.min(parametresSaison(db.config.numero).finisseurA, db.config.maxGamesPerPlayer);
  return jouees >= seuil;
}

/**
 * Le booster qu'un dû ouvre vraiment (décidé le 15/11/2026) : au palier du
 * Finisseur, les Boosters Perso d'un joueur s'ouvrent en Boosters Finisseur —
 * il n'ouvre plus que des Finisseur. Qu'il repasse sous le palier (une game
 * supprimée), ce sont de nouveau des Perso. Le dû garde son type d'origine :
 * c'est l'ouverture qui en décide, au moment où elle se fait.
 */
export function packEffectif(db: Database, du: Pick<PackDu, 'packId' | 'joueurId'>): PackId {
  if (du.packId === 'perso' && du.joueurId && auPalierFinisseur(db, du.joueurId)) return 'finisseur';
  return du.packId;
}

export interface PackDuVue {
  id: string;
  packId: PackId;
  nom: string;
  joueurId: string | null;
  pseudo: string | null;
  raison: string;
  creeA: string;
}

/** Les packs qui attendent d'être ouverts, le plus ancien en tête. */
export function fileDesPacks(db: Database): PackDuVue[] {
  // Ceux d'un compte qui ne joue pas n'y sont pas : ce sont des boosters cadeau.
  const horsLigue = new Set(db.players.filter((p) => p.horsLigue).map((p) => p.id));
  return db.packsDus
    .filter((p) => p.ouvertureId === null && !(p.joueurId && horsLigue.has(p.joueurId)))
    .sort((a, b) => a.creeA.localeCompare(b.creeA))
    .map((p) => ({
      id: p.id,
      packId: packEffectif(db, p),
      nom: getPack(packEffectif(db, p))?.name ?? p.packId,
      joueurId: p.joueurId,
      pseudo: p.joueurId ? (db.players.find((j) => j.id === p.joueurId)?.pseudo ?? null) : null,
      raison: p.raison,
      creeA: p.creeA,
    }));
}

/* ------------------------------- L'ouverture ----------------------------- */

/**
 * Ouvre le plus ancien booster dû de ce type — pour ce joueur, si le booster
 * va à quelqu'un. C'est la seule porte de l'écran Boosters : on n'ouvre que
 * ce qui est dû. Un Commu ou un Folie attend son palier de subs, un Perso que
 * la modération l'ait ajouté au compteur du joueur, un Finisseur que le joueur
 * ait joué toutes ses games. Rien ne s'ouvre « de rien ».
 *
 * Rejouer la même clé rend la même ouverture, même une fois la file vidée.
 */
export function ouvreProchainDu(
  db: Database,
  demande: { packId: PackId; joueurId?: string; idempotencyKey: string },
  ouvertPar: string,
): OuverturePack {
  const deja = db.ouvertures.find((o) => o.idempotencyKey === demande.idempotencyKey);
  if (deja) return deja;
  const pack = getPack(demande.packId);
  if (!pack) throw new PackError('Pack inconnu.', 'PACK_INCONNU');
  if (pack.portee === 'JOUEUR' && !demande.joueurId) {
    throw new PackError('Ce pack s’ouvre pour un joueur.', 'JOUEUR_REQUIS');
  }
  const du = db.packsDus
    .filter(
      (p) =>
        packEffectif(db, p) === pack.id &&
        p.ouvertureId === null &&
        (pack.portee !== 'JOUEUR' || p.joueurId === demande.joueurId),
    )
    .sort((a, b) => a.creeA.localeCompare(b.creeA))[0];
  if (!du) {
    throw new PackError(
      pack.portee === 'JOUEUR'
        ? `Aucun ${pack.name} à ouvrir pour ce joueur.`
        : `Aucun ${pack.name} à ouvrir : le palier de subs n’est pas encore atteint.`,
      'AUCUN_DU',
    );
  }
  return ouvrePack(db, { packDuId: du.id, idempotencyKey: demande.idempotencyKey }, ouvertPar);
}

/**
 * Les joueurs en lice : actifs, et la streameuse n'en est pas. Elle administre
 * la ligue, elle n'y joue pas — une carte tombée sur elle serait perdue.
 */
export function joueursEnLice(db: Database): Player[] {
  const chaine = chaineDeLaLigue();
  return db.players.filter((p) => p.active && !p.horsLigue && !estLaStreameuse(p, chaine));
}

/** La clé d'un compte qui ne joue pas, comme source de boosters cadeau (`donDe`). */
export const SOURCE_HORS_LIGUE = 'joueur:';

/* --------------------- Les boosters cadeau en duel --------------------- */

/**
 * Toute la réserve des boosters cadeau : ceux des viewers (d'après le
 * registre, lu à part) et ceux des comptes qui ne jouent pas.
 */
export function reserveCadeau(db: Database, registre: readonly SubTwitch[]): PersoEnAttente[] {
  const inscrits = new Set(db.players.map((p) => p.twitchId).filter((id): id is string => Boolean(id)));
  return [...persoEnAttente(registre, inscrits, boostersCadeauDonnes(db)), ...reserveHorsLigue(db)];
}

/** Les boosters cadeau encore à gagner dans les duels, tous viewers confondus. */
export function boostersEnDuel(db: Database): number {
  return Object.values(db.config.boostersEnDuel ?? {}).reduce((n, s) => n + s.nombre, 0);
}

/** Qui a payé les boosters cadeau en jeu dans les duels, et combien chacun : le plus généreux d'abord. */
export function donateursEnDuel(db: Database): { pseudo: string; nombre: number }[] {
  return Object.values(db.config.boostersEnDuel ?? {})
    .filter((s) => s.nombre > 0)
    .map((s) => ({ pseudo: s.pseudo, nombre: s.nombre }))
    .sort((a, b) => b.nombre - a.nombre || a.pseudo.localeCompare(b.pseudo, 'fr'));
}

/** Ce qui reste en jeu pour une source ne dépasse jamais ce qui lui reste vraiment. */
function rabotteEnDuel(db: Database, cle: string, restants: number): void {
  const enDuel = db.config.boostersEnDuel ?? {};
  const s = enDuel[cle];
  if (!s) return;
  if (restants <= 0) {
    db.config.boostersEnDuel = Object.fromEntries(Object.entries(enDuel).filter(([k]) => k !== cle));
  } else if (s.nombre > restants) {
    db.config.boostersEnDuel = { ...enDuel, [cle]: { ...s, nombre: restants } };
  }
}

/**
 * Sort une source des duels sans rien dire : un viewer qui s'inscrit reçoit
 * ce qui reste, un compte qui se remet à jouer retrouve ses boosters.
 */
export function oublieEnDuel(db: Database, cle: string): void {
  rabotteEnDuel(db, cle, 0);
}

/**
 * Met en jeu dans les duels les boosters cadeau d'un viewer (30/11/2026) —
 * tous ceux qui lui restent —, ou les en retire. Le registre se lit hors de
 * la base : on le passe. À appeler dans une transaction.
 */
export function regleBoostersEnDuel(
  db: Database,
  registre: readonly SubTwitch[],
  cle: string,
  actif: boolean,
  auteur: string,
): { nombre: number; pseudo: string } {
  const enDuel = db.config.boostersEnDuel ?? {};
  if (!actif) {
    const s = enDuel[cle];
    if (!s) throw new PackError('Ces boosters ne sont pas en jeu dans les duels.', 'AUCUN_DU');
    oublieEnDuel(db, cle);
    audit(db, auteur, 'BOOSTERS_EN_DUEL', null, `Boosters cadeau de ${s.pseudo} retirés des duels (${s.nombre})`);
    return { nombre: 0, pseudo: s.pseudo };
  }
  const source = reserveCadeau(db, registre).find((s) => s.twitchId === cle);
  if (!source || source.restants === 0) {
    throw new PackError('Ce viewer n’a plus de booster cadeau à mettre en jeu.', 'AUCUN_DU');
  }
  const pseudo = cle === DONATEUR_ANONYME ? 'Anonyme' : source.pseudo;
  db.config.boostersEnDuel = { ...enDuel, [cle]: { pseudo, nombre: source.restants } };
  audit(
    db,
    auteur,
    'BOOSTERS_EN_DUEL',
    null,
    `${source.restants} booster${source.restants > 1 ? 's' : ''} cadeau de ${pseudo} en jeu dans les duels`,
  );
  return { nombre: source.restants, pseudo };
}

/**
 * Un duel gagné peut faire tomber un booster cadeau (30/11/2026) : une chance
 * sur vingt (`DUEL.chanceBoosterCadeau`), tant qu'il en reste en jeu, quelle
 * que soit la mise — et un par jour au plus pour un même joueur
 * (`DUEL.boostersCadeauParJour`), lu sur les duels qu'il a déjà gagnés. Le booster vient d'un viewer tiré au sort, en proportion
 * de ce qu'il lui reste ; il part dans les Boosters Perso du vainqueur, et
 * garde qui l'a payé (`donDe`), comme un booster donné à la main. Ni la
 * streameuse ni un compte qui ne joue pas n'en gagnent. Tiré par le serveur,
 * dans la transaction du duel. Renvoie le booster gagné, ou rien.
 */
export function tireBoosterDuel(
  db: Database,
  bataille: Bataille,
  alea: (maxExclusif: number) => number = secureInt,
): BoosterGagneEnDuel | null {
  const sources = Object.entries(db.config.boostersEnDuel ?? {}).filter(([, s]) => s.nombre > 0);
  if (sources.length === 0) return null;
  const joueur = db.players.find((p) => p.id === bataille.vainqueurId && p.active);
  if (!joueur || joueur.horsLigue || estLaStreameuse(joueur, chaineDeLaLigue())) return null;
  // Un par jour au plus : ses autres duels gagnés aujourd'hui en ont-ils déjà fait tomber ?
  const jourDe = (b: Bataille) => jourDeParis(new Date(b.resolueA ?? b.creeeA));
  const aujourdhui = jourDe(bataille);
  const dejaGagnes = db.batailles.filter(
    (b) => b !== bataille && b.boosterCadeau && b.vainqueurId === joueur.id && jourDe(b) === aujourdhui,
  ).length;
  if (dejaGagnes >= DUEL.boostersCadeauParJour) return null;
  if (alea(WEIGHT_TOTAL) >= DUEL.chanceBoosterCadeau) return null;

  const total = sources.reduce((n, [, s]) => n + s.nombre, 0);
  let r = alea(total);
  const [cle, source] = sources.find(([, s]) => (r -= s.nombre) < 0) ?? sources[sources.length - 1];

  let du: PackDu | undefined;
  if (cle.startsWith(SOURCE_HORS_LIGUE)) {
    // Un compte qui ne joue pas : un de ses boosters change de main.
    const compte = db.players.find((p) => SOURCE_HORS_LIGUE + p.id === cle && p.horsLigue);
    du = compte ? boostersADonner(db, compte.id)[0] : undefined;
    if (du) {
      du.joueurId = joueur.id;
      du.raison = `booster cadeau gagné en duel, de ${source.pseudo}`;
    }
  } else {
    du = ajoutePackDu(db, 'perso', joueur.id, `booster cadeau gagné en duel, payé par ${source.pseudo}`);
  }
  if (!du) {
    // Plus rien chez lui : il sort des duels, et ce duel-ci ne rapporte rien de plus.
    oublieEnDuel(db, cle);
    return null;
  }
  du.donDe = cle;
  rabotteEnDuel(db, cle, source.nombre - 1);
  audit(
    db,
    'duel',
    'BOOSTER_CADEAU_DUEL',
    joueur.id,
    `${joueur.pseudo} gagne en duel un booster cadeau payé par ${source.pseudo} (encore ${boostersEnDuel(db)} en jeu)`,
  );
  return { packDuId: du.id, donDe: cle, pseudo: source.pseudo };
}

/**
 * Les Boosters Perso d'un compte qui ne joue pas qui peuvent se donner : ceux
 * qu'il a gagnés, par ses subs surtout. Jamais ceux de bienvenue (25/11/2026) :
 * reçus d'office à l'inscription, ils restent à lui — s'il se met à jouer, il
 * les retrouve — et ne font pas des boosters cadeau.
 */
function boostersADonner(db: Database, joueurId: string): PackDu[] {
  return db.packsDus
    .filter(
      (d) => d.packId === 'perso' && d.joueurId === joueurId && d.ouvertureId === null && d.raison !== RAISON_BIENVENUE,
    )
    .sort((a, b) => a.creeA.localeCompare(b.creeA));
}

/**
 * Les boosters cadeau qui viennent de comptes qui ne jouent pas (17/11/2026) :
 * leurs Boosters Perso non ouverts, sans ceux de bienvenue (`boostersADonner`),
 * forment une réserve, que la modération donne comme ceux d'un viewer. Les
 * mêmes champs que `persoEnAttente`, sous la clé `joueur:<id>`.
 */
export function reserveHorsLigue(db: Database): PersoEnAttente[] {
  const sources: PersoEnAttente[] = [];
  for (const p of db.players) {
    if (!p.active || !p.horsLigue) continue;
    const cle = SOURCE_HORS_LIGUE + p.id;
    const enFile = boostersADonner(db, p.id);
    const donnes = db.packsDus.filter((d) => d.donDe === cle).length;
    if (enFile.length === 0 && donnes === 0) continue;
    const dates = enFile.map((d) => d.creeA).sort();
    sources.push({
      twitchId: cle,
      pseudo: p.pseudo,
      offerts: 0,
      niveau3: 0,
      boosters: enFile.length + donnes,
      donnes,
      restants: enFile.length,
      premier: dates[0] ?? p.joinedAt,
      dernier: dates.at(-1) ?? p.joinedAt,
    });
  }
  return sources;
}

/**
 * Peut-il encore recevoir une carte ? Il lui faut une game à jouer, ou une game
 * déjà jouée encore sans carte. Un joueur qui a fini sa saison et dont toutes
 * les games portent une carte ne peut plus rien en faire.
 */
export function peutRecevoir(db: Database, player: Player): boolean {
  return !aJoueToutesSesGames(db, player) || gamesSansCarte(db, player.id).length > 0;
}

/**
 * Ceux sur qui le sort peut tomber : les joueurs en lice **sans carte en
 * attente** — il n'y a jamais de stock de cartes (`carteQuiAttend`) —, et parmi
 * eux ceux qui peuvent encore la recevoir. Si aucun ne le peut (une fin de
 * saison), tous ceux sans carte en attente. Si tout le monde a une carte en
 * attente, personne : le booster attend dans la file.
 */
function bassin(db: Database): Player[] {
  const libres = joueursEnLice(db).filter((p) => carteQuiAttend(db, p.id) === null);
  const prets = libres.filter((p) => peutRecevoir(db, p));
  return prets.length > 0 ? prets : libres;
}

/** Des joueurs, du premier au dernier du classement. */
function classes(db: Database, joueurs: Player[]): Player[] {
  return rank(
    joueurs.map((player) => ({
      player,
      totals: totalsFor(db.games.filter((g) => g.playerId === player.id), pointsHorsGame(db, player.id)),
    })),
  ).map((r) => r.player);
}

/** Les joueurs en lice, du premier au dernier du classement. */
const classement = (db: Database): Player[] => classes(db, joueursEnLice(db));

/** Le joueur en tête du classement à cet instant, ou null s'il n'y a personne. */
export function teteDuClassement(db: Database): Player | null {
  return classement(db)[0] ?? null;
}

/** Les derniers du classement : le dernier tiers, un joueur au moins, trois au plus. */
export function queueDuClassement(db: Database): Player[] {
  const classes = classement(db);
  return classes.slice(classes.length - tailleDeLaQueue(classes.length));
}

/**
 * Sur qui la carte d'un pack collectif tombe.
 *
 * Une carte pour toute la ligue va à tous les joueurs en lice. Les autres ne
 * tombent que sur ceux qui peuvent encore la recevoir (`bassin`) : tirée sur
 * un joueur qui a fini sa saison et n'a plus de game libre, elle serait perdue
 * — et la tête du classement deviendrait intouchable en finissant la première.
 */
function beneficiairesDe(db: Database, card: CardDefinition): Player[] {
  const enLice = joueursEnLice(db);
  if (enLice.length === 0) return [];
  // Les roues de la Summer ont leur propre tirage : voir `beneficiairesRoue`.
  if (card.effect.kind === 'roue') return beneficiairesRoue(db, card);
  const prets = bassin(db);
  if (prets.length === 0) return [];
  switch (card.cible) {
    case 'TOUS':
      // Toute la ligue, sauf qui a déjà une carte en attente : pas de stock.
      return enLice.filter((p) => carteQuiAttend(db, p.id) === null);
    case 'HASARD':
      return [pick(prets)];
    case 'DEUX': {
      // Deux joueurs distincts. À un seul joueur libre, la carte n'a pas de
      // sens : on le dit plutôt que de faire jouer quelqu'un contre lui-même.
      const parmi = prets;
      if (parmi.length < 2) return [];
      const premier = pick(parmi);
      const second = pick(parmi.filter((p) => p.id !== premier.id));
      return [premier, second];
    }
    case 'TETE': {
      const tete = classes(db, prets)[0];
      return tete ? [tete] : [];
    }
    case 'QUEUE': {
      const ordre = classes(db, prets);
      return ordre.slice(ordre.length - tailleDeLaQueue(ordre.length));
    }
    // Les cibles des roues de la Summer ne servent qu'à elles.
    case 'TROIS':
    case 'SIX':
    case 'DIX_PREMIERS':
    case 'CINQ_DERNIERS':
      return [];
  }
}

/** Jusqu'à `n` joueurs distincts, tirés au sort. */
function tireDistincts(joueurs: Player[], n: number): Player[] {
  const reste = [...joueurs];
  const tires: Player[] = [];
  while (tires.length < n && reste.length > 0) {
    const p = pick(reste);
    reste.splice(reste.indexOf(p), 1);
    tires.push(p);
  }
  return tires;
}

/**
 * Sur qui tombe une action des roues de la Summer (03/11/2026). Comme à la
 * Summer, une carte en attente n'en protège pas : l'action se règle tout de
 * suite, sur l'état de la ligue. Les tirés au sort ont au moins une game ;
 * le barillet laisse dehors les immunisés ; « 3 joueurs figent leur meilleure
 * game » ne tire que parmi ceux qui ont joué assez de games.
 */
/** Les actions tirées au sort que l'immunité d'un joueur tiré rendrait sans effet. */
const PAREES_PAR_L_IMMUNITE: readonly ActionRoue['quoi'][] = [
  'roulette',
  'echange_hasard',
  'echange_meilleure_pire',
  'clone_sur_pire',
  'hasard_divise',
];

function beneficiairesRoue(db: Database, card: CardDefinition): Player[] {
  if (card.effect.kind !== 'roue') return [];
  const action = card.effect.action;
  const enLice = joueursEnLice(db);
  const comptees = (p: Player) => db.games.filter((g) => g.playerId === p.id && !g.skipped).length;
  // De préférence ceux qui ont joué ; s'ils ne sont pas assez, tous — l'action
  // est alors sans effet pour qui n'a pas de game, mais l'ouverture se fait.
  const avecGames = enLice.filter((p) => comptees(p) > 0);
  const besoin = card.cible === 'DEUX' || card.cible === 'SIX' ? 2 : 1;
  let pool = avecGames.length >= besoin ? avecGames : enLice;
  if (action.quoi === 'fige_meilleure') {
    // Personne n'a encore assez de games : la carte tombe quand même, et reste
    // sans effet. Refuser l'ouverture laissait le booster dans la file, et le
    // rouvrir retirait la carte — un tirage qu'on pouvait refaire.
    const assez = pool.filter((p) => gamesComptees(db, p.id) >= gamesPourFiger(action.minGames, db.config.numero));
    if (assez.length > 0) pool = assez;
  }
  // Jamais un immunisé tiré pour une carte que son immunité parerait (17/11/2026) :
  // elle tomberait sur lui pour ne rien faire — un échange annulé, une game
  // épargnée. Il reste tiré pour ce qui lui profite ou le laisse tel quel.
  if (PAREES_PAR_L_IMMUNITE.includes(action.quoi)) pool = pool.filter((p) => !estImmunise(p));
  switch (card.cible) {
    case 'TOUS':
      return enLice;
    case 'HASARD':
      return tireDistincts(pool, 1);
    case 'DEUX':
      return pool.length < 2 ? [] : tireDistincts(pool, 2);
    case 'TROIS':
      return tireDistincts(pool, 3);
    case 'SIX': {
      if (pool.length < 2) return [];
      const tires = tireDistincts(pool, 6);
      if (action.quoi !== 'roulette') return tires;
      // La Roulette se court comme un duel : le perdant — le seul qui ne passe
      // pas la ligne — est tiré ici, parmi ceux qui ont une game à perdre, et
      // mis en tête. L'écran, l'overlay et la carte le lisent là.
      const exposes = tires.filter((p) => db.games.some((g) => g.playerId === p.id && !g.skipped && !estFigee(g)));
      const perdant = exposes.length > 0 ? pick(exposes) : null;
      return perdant ? [perdant, ...tires.filter((p) => p !== perdant)] : tires;
    }
    case 'DIX_PREMIERS':
      return classes(db, pool).slice(0, 10);
    case 'CINQ_DERNIERS': {
      const ordre = classes(db, pool);
      return ordre.slice(Math.max(0, ordre.length - 5));
    }
    case 'TETE':
      return classes(db, pool).slice(0, 1);
    case 'QUEUE': {
      const ordre = classes(db, pool);
      return ordre.slice(ordre.length - tailleDeLaQueue(ordre.length));
    }
  }
}

export interface DemandeOuverture {
  /** Un pack de la file… */
  packDuId?: string;
  /** …ou un pack ouvert à la main, pour un joueur s'il en faut un. */
  packId?: PackId;
  joueurId?: string;
  idempotencyKey: string;
}

/**
 * Ouvre un pack. À appeler dans une transaction.
 *
 * Tout se décide ici : la rareté, poussée par la chance du joueur si le pack
 * est pour lui ; la carte ; sur qui elle tombe. La carte est posée sur chacun
 * de ses bénéficiaires, puis ce qui peut se régler sans attendre l'est — des
 * flocons, un créneau, une immunité, une game déjà jouée à relever. Le reste
 * attend la prochaine game.
 */
export function ouvrePack(db: Database, demande: DemandeOuverture, ouvertPar: string): OuverturePack {
  const deja = db.ouvertures.find((o) => o.idempotencyKey === demande.idempotencyKey);
  if (deja) return deja;

  let du: PackDu | null = null;
  let packId = demande.packId ?? null;
  let joueurId = demande.joueurId ?? null;

  if (demande.packDuId) {
    du = db.packsDus.find((p) => p.id === demande.packDuId) ?? null;
    if (!du) throw new PackError('Ce pack n’est pas dans la file.', 'PACK_DU_INCONNU');
    if (du.ouvertureId) throw new PackError('Ce pack a déjà été ouvert.', 'DEJA_OUVERT');
    packId = packEffectif(db, du);
    joueurId = du.joueurId;
  }

  const pack = packId ? resolvedPack(db, packId) : null;
  if (!pack) throw new PackError('Pack inconnu.', 'PACK_INCONNU');

  let joueur: Player | null = null;
  let chance = 0;
  if (pack.portee === 'JOUEUR') {
    if (!joueurId) throw new PackError('Ce pack s’ouvre pour un joueur.', 'JOUEUR_REQUIS');
    joueur = db.players.find((p) => p.id === joueurId && p.active) ?? null;
    if (!joueur) throw new PackError('Joueur introuvable.', 'JOUEUR_INTROUVABLE');
    if (estLaStreameuse(joueur, chaineDeLaLigue())) {
      throw new PackError(
        'La streameuse ne joue pas dans la ligue : aucun booster ne s’ouvre pour elle.',
        'STREAMEUSE',
      );
    }
    if (joueur.horsLigue) {
      throw new PackError(
        `${joueur.pseudo} ne joue pas dans la ligue : ses boosters se donnent en boosters cadeau.`,
        'HORS_LIGUE',
      );
    }
    // On rouvre pour lui : la carte d'avant a été vue. Ce qui attendait sa
    // révélation se règle d'abord, et ne bloque pas la suite.
    regleCartesSansAttendre(db, joueur.id, new Date(), true);
    // Pas de stock de cartes : tant que sa carte précédente n'a pas joué,
    // aucun booster ne s'ouvre pour lui. Celui-ci reste dans la file.
    const attend = carteQuiAttend(db, joueur.id);
    if (attend) {
      throw new PackError(
        `${joueur.pseudo} a déjà une carte qui attend sa prochaine game (${getCard(attend.cardId)?.name ?? 'une carte'}) : ce booster s’ouvrira quand elle aura joué.`,
        'CARTE_EN_ATTENTE',
      );
    }
    chance = chanceDe(joueur.snowflakes, soldeMaxDe(db.config.numero));
  }

  const cardId = tirePack(pack, poidsAvecChance(pack.weights, chance));
  const card = getCard(cardId)!;

  const beneficiaires = joueur ? [joueur] : beneficiairesDe(db, card);
  // Une carte des roues (Commu, Folie) sans assez de joueurs avec une game
  // s'ouvre quand même, et ne tombe sur personne (17/11/2026) : le booster ne
  // reste pas bloqué dans la file.
  if (beneficiaires.length === 0 && card.effect.kind !== 'roue') {
    throw new PackError(
      card.cible === 'DEUX'
        ? 'Il faut deux joueurs actifs pour cette carte.'
        : 'Aucun joueur libre pour recevoir la carte : chacun a déjà une carte qui attend sa prochaine game. Le booster reste dans la file.',
      'AUCUN_BENEFICIAIRE',
    );
  }
  // Les deux cartes d'une paire partagent un identifiant : c'est lui qui
  // permet à la seconde game saisie de retrouver la première.
  const paireId = card.cible === 'DEUX' && card.effect.kind === 'echange' && !joueur ? newId() : null;

  const now = new Date().toISOString();
  const ouverture: OuverturePack = {
    id: newId(),
    packId: pack.id,
    cardId,
    rarity: card.rarity,
    joueurId: joueur ? joueur.id : null,
    beneficiaires: beneficiaires.map((b) => b.id),
    chance,
    ouvertPar,
    openedAt: now,
    idempotencyKey: demande.idempotencyKey,
  };
  // Le troisième tirage : les games que la carte va toucher, quand elle en
  // prend (cartes des roues de la Summer) — l'écran le déroulera.
  const games = choisitGamesRoue(db, card, beneficiaires);
  if (games) ouverture.games = games;
  db.ouvertures.push(ouverture);
  if (du) du.ouvertureId = ouverture.id;

  for (const b of beneficiaires) {
    db.cartesEnAttente.push({
      id: newId(),
      joueurId: b.id,
      cardId,
      ouvertureId: ouverture.id,
      creeA: now,
      consommeeA: null,
      gameId: null,
      resultat: null,
      paireId,
    });
  }
  // Ce qui n'attend pas une game se règle maintenant, à l'antenne.
  for (const b of beneficiaires) regleCartesSansAttendre(db, b.id);

  audit(
    db,
    ouvertPar,
    'PACK_OUVERT',
    joueur ? joueur.id : null,
    `${pack.name} → ${card.name} (${card.rarity}) pour ${
      joueur
        ? joueur.pseudo
        : card.cible === 'TOUS' || card.cible === 'DIX_PREMIERS' || card.cible === 'CINQ_DERNIERS'
          ? `${beneficiaires.length} joueur(s)`
          : beneficiaires.map((b) => b.pseudo).join(', ')
    }${chance > 0 ? ` — chance ${Math.round(chance * 100)} %` : ''}`,
  );

  return ouverture;
}

/* --------------------------- Le tirage des joueurs ----------------------- */

export type { GameAuTirage, GamesAuTirage, TirageJoueurs } from '@/lib/domain/tirage';

export function tirageDe(db: Database, o: OuverturePack): TirageJoueurs | null {
  const games = gamesAuTirage(o.games);
  if (o.joueurId !== null) {
    // Un booster ouvert pour un joueur (le Finisseur) : rien à tirer chez les
    // joueurs, mais ses games, s'il y en a, se déroulent.
    if (!games) return null;
    const pseudo = db.players.find((p) => p.id === o.joueurId)?.pseudo ?? 'Joueur inconnu';
    return { gagnants: [pseudo], joueurs: [pseudo], sansJoueurs: true, games };
  }
  const card = getCard(o.cardId);
  if (!card || joueursTires(card.cible) === 0 || o.beneficiaires.length === 0) return null;
  const pseudoDe = (id: string) => db.players.find((p) => p.id === id)?.pseudo ?? 'Joueur inconnu';
  return {
    gagnants: o.beneficiaires.map(pseudoDe),
    joueurs: joueursEnLice(db).map((p) => p.pseudo),
    course: estUneCourse(card),
    games,
  };
}

/* ------------------------------- Les vues -------------------------------- */

export interface OuvertureVue {
  id: string;
  packId: PackId;
  pack: string;
  cardId: string;
  nom: string;
  rarity: Rarity;
  glyph: string;
  description: string;
  nature: 'bonus' | 'malus';
  power: number;
  /** Pour qui le pack a été ouvert. */
  joueurId: string | null;
  pseudo: string | null;
  /** Sur qui la carte est tombée, en pseudos. Vide pour « tout le monde ». */
  beneficiaires: string[];
  tous: boolean;
  chance: number;
  openedAt: string;
  /** L'intitulé de l'action : « Multiplicateur game », « Joker »… */
  action: string;
  /** Quand la carte se joue : à la prochaine game, sur une game jouée, tout de suite. */
  moment: MomentCarte;
  /**
   * Ce que la carte a déjà fait, joueur par joueur : ce qui s'est réglé à
   * l'ouverture, ou depuis. Six au plus — une carte tombée sur toute la ligue
   * ne les liste pas tous.
   */
  effets: EffetVue[];
  /** Combien de joueurs ont vu la carte se régler. */
  regles: number;
  /** Combien de joueurs attendent encore que la carte se règle. */
  enAttente: number;
}

/**
 * Ce que la carte a fait à un joueur : le compte rendu de l'ouverture
 * (12/11/2026). `bilan`, les points gagnés ou perdus au total ; `sens`, ce
 * que l'écran en dit — une game figée ou un créneau rendu ne bougent pas le
 * total, mais ne sont pas « sans effet ».
 */
export interface EffetVue {
  pseudo: string;
  resultat: string;
  bilan: number | null;
  sens: 'gain' | 'perte' | 'neutre';
}

/** Ce qui, dans un résultat, dit que la carte n'a rien fait à ce joueur. */
const RIEN = /sans effet|épargné|paré par|annulé|rien ne change|hors de la chaîne/;

/** Combien de lignes le compte rendu d'une ouverture garde : toute une ligue. */
const EFFETS_MAX = 60;

export function vueOuverture(db: Database, o: OuverturePack): OuvertureVue {
  const card = getCard(o.cardId);
  const pseudoDe = (id: string) => db.players.find((p) => p.id === id)?.pseudo ?? 'Joueur inconnu';
  const actifs = joueursEnLice(db).length;
  // « Toute la ligue » ne se dit que si la carte visait tout le monde : deux
  // joueurs tirés au sort dans une ligue de deux ne sont pas « la ligue ».
  const tous =
    o.joueurId === null && card?.cible === 'TOUS' && o.beneficiaires.length >= actifs;
  const posees = db.cartesEnAttente.filter((c) => c.ouvertureId === o.id);
  return {
    id: o.id,
    packId: o.packId,
    pack: getPack(o.packId)?.name ?? o.packId,
    cardId: o.cardId,
    nom: card?.name ?? o.cardId,
    rarity: o.rarity,
    glyph: card?.glyph ?? '❄',
    description: card?.description ?? '',
    nature: card?.nature ?? 'bonus',
    power: card?.power ?? 0,
    joueurId: o.joueurId,
    pseudo: o.joueurId ? pseudoDe(o.joueurId) : null,
    beneficiaires: tous ? [] : o.beneficiaires.map(pseudoDe),
    tous,
    chance: o.chance,
    openedAt: o.openedAt,
    action: card?.subtitle ?? '',
    moment: card ? momentDe(card.effect) : 'PROCHAINE',
    effets: posees
      .filter((c) => c.consommeeA !== null && c.resultat)
      .map((c): EffetVue => {
        const bilan = typeof c.bilan === 'number' ? c.bilan : null;
        const sens: EffetVue['sens'] =
          bilan !== null && bilan !== 0
            ? bilan > 0
              ? 'gain'
              : 'perte'
            : RIEN.test(c.resultat!)
              ? 'neutre'
              : card?.nature === 'malus'
                ? 'perte'
                : 'gain';
        return { pseudo: pseudoDe(c.joueurId), resultat: c.resultat!, bilan, sens };
      })
      // Ceux qui gagnent d'abord, ceux qui perdent ensuite, du plus au moins.
      .sort((a, b) => ORDRE_SENS[a.sens] - ORDRE_SENS[b.sens] || Math.abs(b.bilan ?? 0) - Math.abs(a.bilan ?? 0))
      .slice(0, EFFETS_MAX),
    regles: posees.filter((c) => c.consommeeA !== null).length,
    enAttente: posees.filter((c) => c.consommeeA === null).length,
  };
}

const ORDRE_SENS: Record<EffetVue['sens'], number> = { gain: 0, perte: 1, neutre: 2 };

/** Les dernières ouvertures, la plus récente en tête. */
export function dernieresOuvertures(db: Database, combien = 12): OuvertureVue[] {
  return [...db.ouvertures]
    .sort((a, b) => b.openedAt.localeCompare(a.openedAt))
    .slice(0, combien)
    .map((o) => vueOuverture(db, o));
}

export interface CarteEnAttenteVue {
  id: string;
  cardId: string;
  nom: string;
  /** L'intitulé de l'action. */
  action: string;
  /** Ce qu'elle attend : la prochaine game, ou une game déjà jouée à relever. */
  moment: MomentCarte;
  rarity: Rarity;
  glyph: string;
  description: string;
  nature: 'bonus' | 'malus';
  power: number;
  packId: PackId;
  pack: string;
  creeA: string;
}

/** Les cartes qu'un joueur a reçues et qui attendent encore, dans l'ordre d'arrivée. */
export function cartesEnAttenteDe(db: Database, joueurId: string): CarteEnAttenteVue[] {
  return db.cartesEnAttente
    .filter((c) => c.joueurId === joueurId && c.consommeeA === null)
    .sort((a, b) => a.creeA.localeCompare(b.creeA))
    .map((c) => {
      const card = getCard(c.cardId);
      const ouverture = db.ouvertures.find((o) => o.id === c.ouvertureId);
      const packId = ouverture?.packId ?? 'perso';
      return {
        id: c.id,
        cardId: c.cardId,
        nom: card?.name ?? c.cardId,
        action: card?.subtitle ?? '',
        moment: card ? momentDe(card.effect) : 'PROCHAINE',
        rarity: card?.rarity ?? 'C',
        glyph: card?.glyph ?? '❄',
        description: card?.description ?? '',
        nature: card?.nature ?? 'bonus',
        power: card?.power ?? 0,
        packId,
        // Les Jokers de départ ne sortent d'aucun booster.
        pack: ouverture ? (getPack(packId)?.name ?? packId) : 'Cadeau d’inscription',
        creeA: c.creeA,
      };
    });
}
