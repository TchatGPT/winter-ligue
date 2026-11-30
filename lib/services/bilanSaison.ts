import { CAMP_BOT, type Database } from '@/lib/db/entities';
import { parametresSaison } from '@/lib/domain/rules';
import { origineDe } from './effects';
import { classementDe, estUnClone } from './league';

/**
 * Le bilan de la saison (18/11/2026) : les chiffres que le visuel de
 * Modération → Saison met en image, pour Discord. Tout se lit sur la base,
 * avec le classement du site : le premier ici est celui du classement.
 */
export interface BilanSaison {
  saison: { numero: number; nom: string; periode: string; finalistes: number };
  /** Les subs comptés cette saison. */
  subs: number;
  /** Les joueurs qui ont joué au moins une game. */
  joueurs: number;
  /** Les games qui comptent : sans celles passées au Joker. */
  games: number;
  kills: number;
  top1: number;
  /** Les Top 1, 2 et 3. */
  top3: number;
  /** Kills par game, sur toute la ligue. */
  killsParGame: number;
  /** Points par game, sur toute la ligue. */
  pointsParGame: number;
  /** La part des games finies Top 1, en pour cent. */
  tauxTop1: number;
  /** Le haut du classement : les six premiers — les finalistes en saison 2. */
  tete: { rang: number; pseudo: string; points: number; games: number; top1: number; kills: number }[];
  /**
   * Le dernier du classement, parmi ceux qui ont joué au moins la moitié des
   * games du plus assidu : pas un joueur passé pour trois games.
   */
  lanterne: { rang: number; pseudo: string; points: number; games: number } | null;
  meilleureGame: { pseudo: string; score: number; kills: number } | null;
  plusGrosKiller: { pseudo: string; kills: number } | null;
  roiDuTop1: { pseudo: string; top1: number } | null;
  /** Qui a ouvert le plus de boosters à son nom (Perso, Finisseur). */
  roiDesBoosters: { pseudo: string; boosters: number } | null;
  /** Qui a gagné le plus de duels. */
  roiDesDuels: { pseudo: string; gagnes: number; joues: number } | null;
  /** Le meilleur taux de victoire en duel, parmi ceux qui en ont joué `DUELS_POUR_LE_TAUX`. */
  meilleurTauxDuel: { pseudo: string; taux: number; gagnes: number; joues: number } | null;
  /** Le pire taux de victoire en duel, parmi ceux qui en ont joué `DUELS_POUR_LE_TAUX` — jamais le meilleur. */
  moinsDeChanceEnDuel: { pseudo: string; taux: number; gagnes: number; joues: number } | null;
  /** Le plus de flocons gagnés en duel, net : les mises gagnées moins les mises perdues. */
  plusGrosGainEnDuel: { pseudo: string; flocons: number; joues: number } | null;
  /** Le plus de flocons perdus en duel, net (`flocons` est positif : ce qu'il a perdu). */
  plusGrossePerteEnDuel: { pseudo: string; flocons: number; joues: number } | null;
  /** Le plus gros solde de flocons. */
  plusGrosSolde: { pseudo: string; flocons: number } | null;
  boostersOuverts: number;
  duels: number;
}

/** Les duels qu'il faut avoir joués pour prétendre au meilleur taux de victoire. */
export const DUELS_POUR_LE_TAUX = 10;

const arrondi = (n: number, chiffres = 1) => Math.round(n * 10 ** chiffres) / 10 ** chiffres;

export function bilanSaison(db: Readonly<Database>): BilanSaison {
  const saison = parametresSaison(db.config.numero);
  const classement = classementDe(db as Database);
  const enLice = new Set(classement.map((r) => r.id));
  const ontJoue = classement.filter((r) => r.totals.countedGames > 0);

  // Les games des joueurs du classement, comptées une fois chacune, chez qui
  // les a jouées : une game échangée reste celle de son joueur.
  // Un clone (Mirage Polaire) n'est pas une game jouée : il ne compte pas deux fois.
  const games = db.games.filter((g) => !g.skipped && !estUnClone(g) && enLice.has(origineDe(g)));
  const kills = games.reduce((n, g) => n + g.kills, 0);
  const points = games.reduce((n, g) => n + g.score, 0);
  const top1 = games.filter((g) => g.placement === 1).length;
  const top3 = games.filter((g) => g.placement === 1 || g.placement === 2 || g.placement === 3).length;

  const pseudoDe = (id: string) => db.players.find((p) => p.id === id)?.pseudo ?? '—';
  const meilleure = [...games].sort((a, b) => b.score - a.score || b.kills - a.kills)[0];
  const killer = [...ontJoue].sort((a, b) => b.totals.totalKills - a.totals.totalKills)[0];
  const roi = [...ontJoue].sort((a, b) => b.totals.top1 - a.totals.top1 || a.rank - b.rank)[0];
  const assidu = Math.max(0, ...ontJoue.map((r) => r.totals.countedGames));
  const dernier = ontJoue.filter((r) => r.totals.countedGames >= Math.max(1, Math.floor(assidu / 2))).at(-1);
  const nbTete = Math.max(6, saison.finalistes);

  // Les boosters ouverts à son nom, et les duels joués entre joueurs.
  const ouverts = new Map<string, number>();
  for (const o of db.ouvertures) {
    if (o.joueurId && enLice.has(o.joueurId)) ouverts.set(o.joueurId, (ouverts.get(o.joueurId) ?? 0) + 1);
  }
  const duels = db.batailles.filter((b) => b.statut === 'TERMINEE' && b.adversaireId && b.adversaireId !== CAMP_BOT);
  const parDuel = new Map<string, { gagnes: number; joues: number }>();
  // Le bilan en flocons : la mise de l'autre gagnée, la sienne perdue.
  const netDuel = new Map<string, number>();
  for (const d of duels) {
    for (const id of [d.hoteId, d.adversaireId!]) {
      if (!enLice.has(id)) continue;
      const s = parDuel.get(id) ?? { gagnes: 0, joues: 0 };
      s.joues += 1;
      if (d.vainqueurId === id) s.gagnes += 1;
      parDuel.set(id, s);
      netDuel.set(id, (netDuel.get(id) ?? 0) + (d.vainqueurId === id ? d.mise : -d.mise));
    }
  }
  const rangDe = new Map(classement.map((r) => [r.id, r.rank]));
  const parRang = (a: string, b: string) => (rangDe.get(a) ?? 0) - (rangDe.get(b) ?? 0);
  const [boosteur] = [...ouverts].sort((a, b) => b[1] - a[1] || parRang(a[0], b[0]));
  const [duelliste] = [...parDuel].sort((a, b) => b[1].gagnes - a[1].gagnes || a[1].joues - b[1].joues || parRang(a[0], b[0]));
  const assezDeDuels = [...parDuel].filter(([, s]) => s.joues >= DUELS_POUR_LE_TAUX);
  const [taux] = [...assezDeDuels].sort(
    (a, b) => b[1].gagnes / b[1].joues - a[1].gagnes / a[1].joues || b[1].joues - a[1].joues || parRang(a[0], b[0]),
  );
  const [malchance] = [...assezDeDuels].sort(
    (a, b) => a[1].gagnes / a[1].joues - b[1].gagnes / b[1].joues || b[1].joues - a[1].joues || parRang(a[0], b[0]),
  );
  const nets = [...netDuel].sort((a, b) => b[1] - a[1] || parRang(a[0], b[0]));
  const gain = nets[0];
  const perte = nets.at(-1);
  const riche = classement
    .map((r) => db.players.find((p) => p.id === r.id))
    .filter((p) => p !== undefined)
    .sort((a, b) => b.snowflakes - a.snowflakes)[0];

  return {
    saison: { numero: saison.numero, nom: saison.nom, periode: saison.periode, finalistes: saison.finalistes },
    subs: db.config.totalSubs,
    joueurs: ontJoue.length,
    games: games.length,
    kills,
    top1,
    top3,
    killsParGame: games.length ? arrondi(kills / games.length) : 0,
    pointsParGame: games.length ? arrondi(points / games.length) : 0,
    tauxTop1: games.length ? arrondi((top1 / games.length) * 100) : 0,
    tete: ontJoue.slice(0, nbTete).map((r) => ({
      rang: r.rank,
      pseudo: r.pseudo,
      points: r.totals.totalScore,
      games: r.totals.countedGames,
      top1: r.totals.top1,
      kills: r.totals.totalKills,
    })),
    lanterne:
      dernier && dernier.rank > nbTete
        ? { rang: dernier.rank, pseudo: dernier.pseudo, points: dernier.totals.totalScore, games: dernier.totals.countedGames }
        : null,
    meilleureGame: meilleure ? { pseudo: pseudoDe(origineDe(meilleure)), score: meilleure.score, kills: meilleure.kills } : null,
    plusGrosKiller: killer && killer.totals.totalKills > 0 ? { pseudo: killer.pseudo, kills: killer.totals.totalKills } : null,
    roiDuTop1: roi && roi.totals.top1 > 0 ? { pseudo: roi.pseudo, top1: roi.totals.top1 } : null,
    roiDesBoosters: boosteur ? { pseudo: pseudoDe(boosteur[0]), boosters: boosteur[1] } : null,
    roiDesDuels: duelliste && duelliste[1].gagnes > 0 ? { pseudo: pseudoDe(duelliste[0]), ...duelliste[1] } : null,
    meilleurTauxDuel: taux
      ? { pseudo: pseudoDe(taux[0]), taux: Math.round((taux[1].gagnes / taux[1].joues) * 100), ...taux[1] }
      : null,
    moinsDeChanceEnDuel:
      malchance && malchance[0] !== taux?.[0]
        ? { pseudo: pseudoDe(malchance[0]), taux: Math.round((malchance[1].gagnes / malchance[1].joues) * 100), ...malchance[1] }
        : null,
    plusGrosGainEnDuel:
      gain && gain[1] > 0 ? { pseudo: pseudoDe(gain[0]), flocons: gain[1], joues: parDuel.get(gain[0])!.joues } : null,
    plusGrossePerteEnDuel:
      perte && perte[1] < 0 ? { pseudo: pseudoDe(perte[0]), flocons: -perte[1], joues: parDuel.get(perte[0])!.joues } : null,
    plusGrosSolde: riche && riche.snowflakes > 0 ? { pseudo: riche.pseudo, flocons: riche.snowflakes } : null,
    boostersOuverts: db.ouvertures.length,
    duels: db.batailles.filter((b) => b.statut === 'TERMINEE').length,
  };
}
