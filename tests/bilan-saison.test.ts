import { describe, expect, it } from 'vitest';
import { emptyDatabase } from '@/lib/db/store';
import { parametresSaison } from '@/lib/domain/rules';
import { bilanSaison, DUELS_POUR_LE_TAUX } from '@/lib/services/bilanSaison';
import { ajouteDonneesFictives } from '@/lib/services/donneesFictives';
import { classementDe } from '@/lib/services/league';

/** Le bilan de la saison (18/11/2026) : ses chiffres sont ceux du classement et des games. */
function ligue(numero: number) {
  const db = emptyDatabase();
  db.config.numero = numero;
  db.config.maxGamesPerPlayer = parametresSaison(numero).games;
  ajouteDonneesFictives(db, 'test', new Date('2026-12-10T12:00:00.000Z'));
  return db;
}

describe('le bilan de la saison', () => {
  it('nomme le premier du classement, et les cinq suivants', () => {
    const db = ligue(1);
    const b = bilanSaison(db);
    const classement = classementDe(db);
    expect(b.tete[0].pseudo).toBe(classement[0].pseudo);
    expect(b.tete.map((j) => j.rang)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(b.saison.finalistes).toBe(0);
  });

  it('compte les games, les kills et les tops sur les games qui comptent', () => {
    const db = ligue(1);
    const b = bilanSaison(db);
    const comptees = db.games.filter((g) => !g.skipped);
    expect(b.games).toBe(comptees.length);
    expect(b.kills).toBe(comptees.reduce((n, g) => n + g.kills, 0));
    expect(b.top1).toBe(comptees.filter((g) => g.placement === 1).length);
    expect(b.top3).toBeGreaterThanOrEqual(b.top1);
    expect(b.killsParGame).toBeCloseTo(b.kills / b.games, 1);
    expect(b.subs).toBe(db.config.totalSubs);
  });

  it('nomme le roi des boosters, celui des duels et le meilleur taux en duel', () => {
    const db = ligue(1);
    const b = bilanSaison(db);
    const enLice = new Set(classementDe(db).map((r) => r.id));
    // Le roi des boosters : personne n'en a ouvert plus que lui.
    const ouverts = new Map<string, number>();
    for (const o of db.ouvertures) if (o.joueurId && enLice.has(o.joueurId)) ouverts.set(o.joueurId, (ouverts.get(o.joueurId) ?? 0) + 1);
    if (ouverts.size > 0) expect(b.roiDesBoosters!.boosters).toBe(Math.max(...ouverts.values()));
    // Le roi des duels : personne n'en a gagné plus que lui.
    const gagnes = new Map<string, number>();
    for (const d of db.batailles) if (d.statut === 'TERMINEE' && d.vainqueurId) gagnes.set(d.vainqueurId, (gagnes.get(d.vainqueurId) ?? 0) + 1);
    if (b.roiDesDuels) {
      expect(b.roiDesDuels.gagnes).toBe(Math.max(...gagnes.values()));
      expect(b.roiDesDuels.joues).toBeGreaterThanOrEqual(b.roiDesDuels.gagnes);
    }
    // Le meilleur taux : seulement à partir de dix duels.
    if (b.meilleurTauxDuel) {
      expect(b.meilleurTauxDuel.joues).toBeGreaterThanOrEqual(DUELS_POUR_LE_TAUX);
      expect(b.meilleurTauxDuel.taux).toBe(Math.round((b.meilleurTauxDuel.gagnes / b.meilleurTauxDuel.joues) * 100));
    }
    // Le moins de chance : jamais le même que le meilleur taux, et pas meilleur que lui.
    if (b.moinsDeChanceEnDuel) {
      expect(b.moinsDeChanceEnDuel.joues).toBeGreaterThanOrEqual(DUELS_POUR_LE_TAUX);
      expect(b.moinsDeChanceEnDuel.pseudo).not.toBe(b.meilleurTauxDuel?.pseudo);
      expect(b.moinsDeChanceEnDuel.taux).toBeLessThanOrEqual(b.meilleurTauxDuel!.taux);
    }
    // Les flocons de duel, net : la mise de l'autre gagnée, la sienne perdue.
    const net = new Map<string, number>();
    for (const d of db.batailles) {
      if (d.statut !== 'TERMINEE' || !d.adversaireId) continue;
      for (const id of [d.hoteId, d.adversaireId]) {
        if (enLice.has(id)) net.set(id, (net.get(id) ?? 0) + (d.vainqueurId === id ? d.mise : -d.mise));
      }
    }
    if (net.size > 0) {
      const valeurs = [...net.values()];
      if (Math.max(...valeurs) > 0) expect(b.plusGrosGainEnDuel!.flocons).toBe(Math.max(...valeurs));
      if (Math.min(...valeurs) < 0) expect(b.plusGrossePerteEnDuel!.flocons).toBe(-Math.min(...valeurs));
    }
    const max = Math.max(...db.players.filter((p) => enLice.has(p.id)).map((p) => p.snowflakes));
    if (max > 0) expect(b.plusGrosSolde!.flocons).toBe(max);
  });

  it('en saison 2, montre les six finalistes ; la lanterne rouge a joué au moins la moitié des games du plus assidu', () => {
    const db = ligue(2);
    const b = bilanSaison(db);
    expect(b.saison.finalistes).toBe(6);
    expect(b.tete).toHaveLength(6);
    const assidu = Math.max(...classementDe(db).map((r) => r.totals.countedGames));
    expect(b.lanterne).not.toBeNull();
    expect(b.lanterne!.games).toBeGreaterThanOrEqual(Math.floor(assidu / 2));
    expect(b.lanterne!.rang).toBeGreaterThan(6);
  });
});
