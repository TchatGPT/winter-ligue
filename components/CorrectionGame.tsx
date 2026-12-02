'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { CardFrame } from '@/components/CardFrame';
import { IconCorbeille } from '@/components/icons';
import { SnowCap } from '@/components/SnowCap';
import { flakes, rarityMeta } from '@/components/ui';
import { passageDe, titrePassee } from '@/lib/domain/gamePassee';
import { GAME_LIMITS, placementPoints, TOPS } from '@/lib/domain/rules';
import type { Placement } from '@/lib/domain/types';
import { shortDateTime } from '@/lib/format';

const rienAEcouter = () => () => {};

/** Ce que la fenêtre sait de la game : ce que montre la fiche. */
export interface GameACorriger {
  id: string;
  kills: number;
  placement: number | null;
  score: number;
  skipped: boolean;
  playedAt: string;
  applied: { cardId: string; points: number }[];
  /** Les cartes jouées sur la game, même sans effet, et ce qu'elles deviendraient à la correction. */
  cartes?: {
    cardId: string;
    nom: string;
    rarity: string;
    glyph: string;
    resultat: string;
    correction: 'relue' | 'gardee' | 'bloque';
  }[];
}

/** Ce que devient la carte si la game est corrigée. */
const SUITE: Record<'relue' | 'gardee' | 'bloque', string> = {
  relue: 'Corrigée, la game relit cette carte : ses points suivent les kills et le placement.',
  gardee: 'Corrigée, la game garde ce que la carte lui a donné.',
  bloque: 'Elle a changé les kills de la game : celle-ci ne se corrige pas. Supprime-la, puis ressaisis-la.',
};

const PLACEMENTS: { valeur: Placement; nom: string }[] = [
  ...TOPS.map((t) => ({ valeur: t, nom: `Top ${t}` })),
  { valeur: null, nom: 'Pas top' },
];

const enPlacement = (p: number | null): Placement => TOPS.find((t) => t === p) ?? null;
const signe = (n: number) => (n > 0 ? `+${flakes(n)}` : `−${flakes(-n)}`);

/**
 * Corriger une game déjà saisie, pour la modération : la capture était mal
 * lue — l'IA s'est trompée de kills, de placement —, ou la game n'aurait pas
 * dû l'être.
 *
 * Les kills entre − et +, le placement en quatre boutons, et ce que la game
 * vaudra, kills et top. Le serveur fait le reste (`corrigeGame`) : le score,
 * les cartes de la game relues, et ses flocons ajustés de la différence.
 * Supprimer demande une confirmation : la game quitte le classement, ses
 * flocons sont repris, et sa carte revient au joueur (`supprimeGame`).
 */
export function CorrectionGame({
  game,
  numero,
  pseudo,
  onClose,
}: {
  game: GameACorriger;
  numero: number;
  pseudo: string;
  onClose: () => void;
}) {
  const router = useRouter();
  // Une game qui ne compte pas : au Joker, ou supprimée par une carte.
  const passage = passageDe(game);
  const navigateur = useSyncExternalStore(
    rienAEcouter,
    () => true,
    () => false,
  );
  const [kills, setKills] = useState(game.kills);
  const [placement, setPlacement] = useState<Placement>(enPlacement(game.placement));
  const [supprimer, setSupprimer] = useState(false);
  const [busy, setBusy] = useState(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const [fait, setFait] = useState<string | null>(null);

  // Échap pour fermer, et la page dessous ne défile plus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    document.addEventListener('keydown', onKey);
    const precedent = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = precedent;
    };
  }, [onClose, busy]);

  const killsValides = Number.isInteger(kills) && kills >= GAME_LIMITS.minKills && kills <= GAME_LIMITS.maxKills;
  const change = kills !== game.kills || placement !== enPlacement(game.placement);
  const nuAvant = game.kills + placementPoints(enPlacement(game.placement));
  const nuApres = killsValides ? kills + placementPoints(placement) : null;
  const cartes = game.cartes ?? [];
  /** Une carte a changé les kills de la game : elle ne se corrige pas. */
  const bloquee = cartes.some((c) => c.correction === 'bloque');

  async function envoie(methode: 'PATCH' | 'DELETE') {
    setBusy(true);
    setErreur(null);
    try {
      const reponse = await fetch('/api/games', {
        method: methode,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(methode === 'PATCH' ? { gameId: game.id, kills, placement } : { gameId: game.id }),
      });
      const charge = await reponse.json();
      if (!charge.ok) {
        setErreur(charge.error?.message ?? 'Refusé.');
        return;
      }
      if (methode === 'PATCH') {
        const c = charge.data.correction as { avant: { score: number }; flocons: number } | null;
        const score = (charge.data.game as { score: number }).score;
        setFait(
          `Game corrigée : ${c?.avant.score ?? game.score} → ${score} pts` +
            (c && c.flocons !== 0 ? ` · ${signe(c.flocons)} ❄` : '') +
            '.',
        );
      } else {
        const d = charge.data as { flocons: number; rendues: string[]; perdues: string[] };
        setFait(
          'Game supprimée.' +
            (d.flocons !== 0 ? ` ${flakes(Math.abs(d.flocons))} ❄ repris.` : '') +
            (d.rendues.length ? ` ${d.rendues.join(', ')} revient au joueur.` : '') +
            (d.perdues.length ? ` ${d.perdues.join(', ')} est perdue : il avait déjà une carte en attente.` : ''),
        );
      }
      router.refresh();
    } catch {
      setErreur('Le serveur n’a pas répondu.');
    } finally {
      setBusy(false);
    }
  }

  if (!navigateur) return null;

  return createPortal(
    <div
      className="fenetre-voile"
      role="dialog"
      aria-modal="true"
      aria-label={passage ? `Corriger la ${titrePassee(passage).toLowerCase()}` : `Corriger la game ${numero}`}
      onClick={() => !busy && onClose()}
    >
      <div className="fenetre-carte correction-fenetre glass glass-reflet relative" onClick={(e) => e.stopPropagation()}>
        <SnowCap radius="var(--r-lg)" seed={`correction-${game.id}`} epaisseur={14} />
        <button
          type="button"
          className="btn btn-sm absolute top-4 right-4 z-10"
          onClick={onClose}
          disabled={busy}
          aria-label="Fermer"
        >
          ✕
        </button>

        <header className="correction-tete">
          <p className="correction-surtitre">Modération · {pseudo}</p>
          <h2 className="correction-titre">{passage ? titrePassee(passage) : `Game ${numero}`}</h2>
          <p className="correction-sous-titre">
            {shortDateTime(game.playedAt)} · {game.score} pts aujourd’hui
            {game.skipped && ' · ne compte pas'}
          </p>
        </header>

        {fait ? (
          <div className="correction-fait">
            <p>{fait}</p>
            <button type="button" className="btn btn-ice" onClick={onClose}>
              Fermer
            </button>
          </div>
        ) : (
          <>
            <div className="correction-corps">
              <div className="correction-champ">
                <span className="correction-libelle" id="correction-kills">
                  Kills
                </span>
                <div className="duels-mise-champ correction-kills">
                  <button
                    type="button"
                    aria-label="Un kill de moins"
                    data-sens="moins"
                    disabled={busy || supprimer || kills <= GAME_LIMITS.minKills}
                    onClick={() => setKills((k) => Math.max(GAME_LIMITS.minKills, k - 1))}
                  >
                    −
                  </button>
                  <label>
                    <span className="sr-only">Kills de la game</span>
                    <input
                      type="number"
                      inputMode="numeric"
                      className="num"
                      min={GAME_LIMITS.minKills}
                      max={GAME_LIMITS.maxKills}
                      value={Number.isFinite(kills) ? kills : ''}
                      disabled={busy || supprimer}
                      aria-labelledby="correction-kills"
                      onChange={(e) => setKills(Math.floor(Number(e.target.value)))}
                    />
                  </label>
                  <button
                    type="button"
                    aria-label="Un kill de plus"
                    data-sens="plus"
                    disabled={busy || supprimer || kills >= GAME_LIMITS.maxKills}
                    onClick={() => setKills((k) => Math.min(GAME_LIMITS.maxKills, k + 1))}
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="correction-champ">
                <span className="correction-libelle" id="correction-placement">
                  Placement
                </span>
                <div className="segment correction-placement" role="group" aria-labelledby="correction-placement">
                  {PLACEMENTS.map((p) => (
                    <button
                      key={p.nom}
                      type="button"
                      aria-pressed={placement === p.valeur}
                      disabled={busy || supprimer}
                      onClick={() => setPlacement(p.valeur)}
                    >
                      {p.nom}
                    </button>
                  ))}
                </div>
              </div>

              <div className="correction-apercu" data-change={change ? '' : undefined}>
                <span>Kills et top</span>
                <strong className="num">
                  {nuAvant} pts {change && nuApres !== null && <>→ {nuApres} pts</>}
                </strong>
                <small>
                  {game.skipped
                    ? 'Cette game ne compte pas : elle ne rapporte ni points ni flocons.'
                    : 'Ses flocons suivent : la différence est ajoutée, ou reprise.'}
                </small>
              </div>

              {/* La carte jouée sur la game — même sans effet —, ce qu'elle y a
                  fait, et ce qu'elle deviendrait. */}
              <div className="correction-cartes">
                <span className="correction-libelle">
                  {cartes.length > 1 ? 'Cartes jouées sur cette game' : 'Carte jouée sur cette game'}
                </span>
                {cartes.length === 0 ? (
                  <p className="correction-sans-carte">Aucune carte n’a joué sur cette game.</p>
                ) : (
                  cartes.map((c) => (
                    <div key={c.cardId} className="correction-carte" data-correction={c.correction}>
                      <span className="correction-carte-vignette" aria-hidden="true">
                        <CardFrame cardId={c.cardId} name={c.nom} rarity={c.rarity} glyph={c.glyph} largeur="46px" />
                      </span>
                      <div className="min-w-0">
                        <p className="correction-carte-nom">
                          {c.nom} <small>{rarityMeta(c.rarity).label}</small>
                        </p>
                        {c.resultat && <p className="correction-carte-effet">{c.resultat}</p>}
                        <p className="correction-carte-suite">{SUITE[c.correction]}</p>
                      </div>
                    </div>
                  ))
                )}
              </div>

              {supprimer && (
                <div className="correction-alerte" role="alert">
                  <p>
                    <b>Supprimer cette game ?</b> Elle quitte le classement, et les flocons qu’elle a rapportés sont
                    repris.{' '}
                    {cartes.length > 0
                      ? `${cartes.map((c) => c.nom).join(', ')} revient au joueur, sauf s’il a déjà une carte en attente.`
                      : 'Aucune carte n’avait joué dessus.'}
                  </p>
                </div>
              )}
              {erreur && (
                <p className="correction-erreur" role="status">
                  {erreur}
                </p>
              )}
            </div>

            <footer className="correction-pied">
              {supprimer ? (
                <>
                  <button type="button" className="btn" disabled={busy} onClick={() => setSupprimer(false)}>
                    Annuler
                  </button>
                  <button type="button" className="btn btn-danger" disabled={busy} onClick={() => envoie('DELETE')}>
                    {busy ? 'Suppression…' : 'Oui, supprimer la game'}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn btn-danger correction-supprimer"
                    disabled={busy}
                    onClick={() => setSupprimer(true)}
                  >
                    <IconCorbeille className="h-[18px] w-[18px]" /> Supprimer la game
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={onClose}>
                    Annuler
                  </button>
                  <button
                    type="button"
                    className="btn btn-ice"
                    disabled={busy || !change || !killsValides || bloquee}
                    onClick={() => envoie('PATCH')}
                  >
                    {busy ? 'Enregistrement…' : 'Enregistrer la correction'}
                  </button>
                </>
              )}
            </footer>
          </>
        )}
      </div>
    </div>,
    document.body,
  );
}
