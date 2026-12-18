import 'server-only';

/**
 * Une game par session, passé le seuil de la saison (16/12/2026, à la demande
 * de l'organisation).
 *
 * Un joueur qui a déjà ses 30 games (60 en saison 2, `uneParSessionApres`) en
 * joue souvent plusieurs dans une session de 1 h 30 avec Lriaa ; une seule doit
 * compter. Plutôt que de refuser la deuxième — et de laisser la modération
 * choisir laquelle saisir —, chaque game saisie pour lui est **mise de côté**
 * (`GameEnAttente`) : ni points, ni flocons, ni carte. Ce délai après la
 * première de la session (`MEILLEURE_DE_SESSION_MINUTES`, 2 h 30), la
 * meilleure — le plus de points, kills et top ; à égalité, la première jouée —
 * devient une vraie game, enregistrée comme à la saisie (`enregistreGame`), et
 * les autres s'effacent.
 *
 * Le site n'a pas de tâche planifiée : les sessions échues se règlent au
 * premier passage — une page ouverte, une saisie, la page des duels
 * (`regleLesSessionsEchues`).
 */

import type { Database, GameEnAttente, Player } from '@/lib/db/entities';
import { getStore, newId } from '@/lib/db/store';
import { MEILLEURE_DE_SESSION_MINUTES, parametresSaison, placementPoints } from '@/lib/domain/rules';
import type { Placement } from '@/lib/domain/types';
import { enregistreGame, type GameEnregistree } from './enregistreGame';
import { gamesComptees, limiteDe } from './league';
import { audit } from './ledger';

const DELAI_MS = MEILLEURE_DE_SESSION_MINUTES * 60_000;

/** Le score d'une game sans carte : ce qui départage les games d'une session. */
const scoreNu = (g: Pick<GameEnAttente, 'kills' | 'placement'>) => g.kills + placementPoints(g.placement);

/** Ce joueur a-t-il atteint le seuil ? Ses games sont alors mises de côté. */
export function doitAttendre(db: Database, joueurId: string): boolean {
  const seuil = parametresSaison(db.config.numero).uneParSessionApres;
  return seuil !== null && gamesComptees(db, joueurId) >= seuil;
}

/** Une session de games mises de côté : les games, et l'heure où la meilleure comptera. */
export interface SessionEnAttente {
  joueurId: string;
  games: GameEnAttente[];
  decideA: string;
}

/**
 * Les sessions en attente d'un joueur, de la plus ancienne à la plus récente :
 * une session part de la première game mise de côté et retient celles saisies
 * dans le délai ; la suivante commence à la première game d'après.
 */
export function sessionsDe(db: Readonly<Database>, joueurId: string): SessionEnAttente[] {
  const siennes = db.gamesEnAttente
    .filter((g) => g.playerId === joueurId)
    .sort((a, b) => a.saisieA.localeCompare(b.saisieA) || a.id.localeCompare(b.id));
  const sessions: SessionEnAttente[] = [];
  for (const g of siennes) {
    const courante = sessions.at(-1);
    if (courante && Date.parse(g.saisieA) < Date.parse(courante.decideA)) courante.games.push(g);
    else sessions.push({ joueurId, games: [g], decideA: new Date(Date.parse(g.saisieA) + DELAI_MS).toISOString() });
  }
  return sessions;
}

/** Les sessions de toute la ligue dont l'heure est passée. */
export function sessionsEchues(db: Readonly<Database>, now = new Date()): SessionEnAttente[] {
  const joueurs = [...new Set(db.gamesEnAttente.map((g) => g.playerId))];
  return joueurs.flatMap((id) => sessionsDe(db, id)).filter((s) => Date.parse(s.decideA) <= now.getTime());
}

/**
 * Met une game de côté pour ce joueur. Rend sa session : combien de games elle
 * compte, et quand la meilleure comptera. À appeler dans une transaction.
 */
export function metEnAttente(
  db: Database,
  joueur: Player,
  saisie: { kills: number; placement: Placement; note?: string | null; meilleurKills?: number | null },
  auteur: string,
  now = new Date(),
): SessionEnAttente {
  db.gamesEnAttente.push({
    id: newId(),
    playerId: joueur.id,
    pseudo: joueur.pseudo,
    kills: saisie.kills,
    placement: saisie.placement,
    note: saisie.note ?? null,
    meilleurKills: saisie.meilleurKills ?? null,
    saisieA: now.toISOString(),
    saisiePar: auteur,
  });
  const session = sessionsDe(db, joueur.id).at(-1)!;
  audit(
    db,
    auteur,
    'GAME_EN_ATTENTE',
    joueur.id,
    `${saisie.kills} kills, ${saisie.placement === null ? 'pas top' : `Top ${saisie.placement}`} — mise de côté (${session.games.length} dans la session) : la meilleure comptera à ${session.decideA}`,
  );
  return session;
}

/** Ce qu'une session réglée est devenue. */
export interface SessionReglee {
  joueur: string;
  retenue: GameEnAttente | null;
  ecartees: number;
  game: GameEnregistree | null;
}

/**
 * Règle les sessions échues : la meilleure game de chacune devient une vraie
 * game, à l'heure où elle a été saisie ; les autres s'effacent. Un joueur qui a
 * entre-temps toutes ses games, ou qui ne joue plus, n'en reçoit pas. À appeler
 * dans une transaction.
 */
export function regleSessionsEchues(db: Database, now = new Date()): SessionReglee[] {
  const reglees: SessionReglee[] = [];
  for (const session of sessionsEchues(db, now)) {
    const joueur = db.players.find((p) => p.id === session.joueurId);
    const ids = new Set(session.games.map((g) => g.id));
    db.gamesEnAttente = db.gamesEnAttente.filter((g) => !ids.has(g.id));
    const meilleure = [...session.games].sort(
      (a, b) => scoreNu(b) - scoreNu(a) || a.saisieA.localeCompare(b.saisieA),
    )[0];
    const peut = joueur && joueur.active && !joueur.horsLigue && gamesComptees(db, joueur.id) < limiteDe(db, joueur);
    const game = peut
      ? enregistreGame(
          db,
          joueur,
          {
            kills: meilleure.kills,
            placement: meilleure.placement,
            note: meilleure.note,
            meilleurKills: meilleure.meilleurKills,
            quand: meilleure.saisieA,
          },
          'session',
        )
      : null;
    audit(
      db,
      'session',
      'SESSION_REGLEE',
      session.joueurId,
      game
        ? `Meilleure de ${session.games.length} game${session.games.length > 1 ? 's' : ''} : ${meilleure.kills} kills, ${meilleure.placement === null ? 'pas top' : `Top ${meilleure.placement}`} → ${game.game.score} pts`
        : `${session.games.length} game${session.games.length > 1 ? 's' : ''} mise${session.games.length > 1 ? 's' : ''} de côté, aucune ne compte : ${joueur ? 'il a déjà toutes ses games, ou ne joue plus' : 'joueur introuvable'}`,
    );
    reglees.push({ joueur: joueur?.pseudo ?? session.joueurId, retenue: game ? meilleure : null, ecartees: session.games.length - (game ? 1 : 0), game });
  }
  return reglees;
}

/**
 * Au premier passage après l'heure : règle les sessions échues, s'il y en a.
 * La vérification se lit en mémoire, sans rien écrire ; la transaction ne
 * s'ouvre que s'il y a quelque chose à régler. Une erreur ne casse jamais la
 * page qui l'appelle : la session se réglera au passage suivant.
 */
export async function regleLesSessionsEchues(now = new Date()): Promise<void> {
  try {
    const aRegler = await getStore().read((db) => sessionsEchues(db, now).length > 0);
    if (!aRegler) return;
    await getStore().transaction((db) => {
      regleSessionsEchues(db, now);
    });
  } catch (erreur) {
    console.error('[sessions] règlement des sessions échues', erreur);
  }
}
