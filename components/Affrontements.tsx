'use client';

/**
 * Le salon des duels, en trois plaques.
 *
 * « Lance ton duel » : le solde et la chance aux boosters qu'il porte, la mise
 * en boutons rapides, ce qu'elle rapporte ou coûte, le bouton — et dessous ses
 * duels en attente, avec de quoi les annuler. « Duels à rejoindre » : ceux des
 * autres seulement, triés par mise ou par date, avec ce qui est à sa portée.
 * Les résultats, enfin. Sur un ordinateur, les trois plaques se partagent la
 * largeur et tiennent dans l'écran, pied compris : les listes défilent dans
 * leur plaque, qu'il y ait deux duels ou cinquante (refait le 20/10/2026).
 * Sur un téléphone, tout s'empile : les duels à rejoindre, le lancement, les
 * résultats.
 *
 * Un duel joué ne se rejoue pas, et ne se saute pas : la course se voit une
 * fois, en direct, jusqu'au bout — la fenêtre ne se ferme pas avant. Une fois
 * finie, le verdict reste à l'écran jusqu'à ce que le joueur ferme la fenêtre
 * lui-même : elle se fermait d'elle-même au bout de deux secondes et demie,
 * trop vite pour le savourer (changé le 20/10/2026). Le solde du menu et le
 * salon, eux, suivent dès la ligne d'arrivée.
 *
 * Celui qui a lancé le duel voit la course, lui aussi : dès que le sondage
 * apprend qu'on l'a relevé, l'arène s'ouvre chez lui et la course s'y joue de
 * bout en bout. Revenu sur la page dans le quart d'heure, il la voit encore ;
 * une course vue ne revient pas (le navigateur s'en souvient).
 *
 * L'arène s'ouvre par-dessus, au centre de l'écran, dès le clic : les deux
 * pères Noël se mettent en place pendant que le serveur tire le duel, puis la
 * course se joue. Il n'y a rien à faire défiler pour la regarder.
 *
 * ## Le sondage plutôt que le temps réel
 *
 * Le projet n'a pas de canal permanent, et n'en a pas besoin ici. Un duel se
 * rejoint en un clic ; deux secondes de retard sur l'affichage n'ont jamais
 * fait rater personne. Le sondage s'arrête pendant qu'un duel se joue, où il
 * ne servirait à rien.
 */

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import {
  ArenePreparation,
  BatailleArene,
  DELAI_DEPART_MS,
  DUREE_COURSE_MAX_MS,
  initiale,
  prechargeCourse3D,
  type BatailleVueClient,
  type CampApercu,
} from '@/components/BatailleArene';
import { CouronneGlace } from '@/components/CouronneGlace';
import { IconSwords, NAV_ICONS } from '@/components/icons';
import { MedailleGlace } from '@/components/MedailleGlace';
import { SnowCap } from '@/components/SnowCap';
import { reveilleSonsDuel } from '@/components/sonsDuel';
import { flakes } from '@/components/ui';
import { CHANCE, DUEL, chanceDe, libelleMultiplicateur } from '@/lib/domain/rules';
import { shortDateTime } from '@/lib/format';

/**
 * Le rythme du sondage, quand aucun de ses défis n'attend : la liste des duels
 * ouverts suit, sans charger le serveur (3 s, 17/11/2026). Un onglet caché ne
 * sonde pas ; il relit dès qu'on y revient.
 */
const SONDAGE = 3000;
/**
 * Plus serré quand un de ses défis attend : relevé, la course part au même
 * instant chez les deux joueurs, après un compte à rebours — il faut l'apprendre
 * avant qu'il ne soit fini.
 */
const SONDAGE_EN_ATTENTE = 1000;

/**
 * L'écart entre l'horloge du serveur et celle de ce navigateur, en
 * millisecondes, mesuré à chaque sondage : il cale le départ des courses.
 */
let decalage = 0;

/**
 * La course est-elle déjà finie, à l'heure du serveur ? Un duel relevé pendant
 * qu'on n'était pas là ne se rejoue pas : il s'annonce, gagné ou perdu.
 */
function courseFinie(b: BatailleVueClient): boolean {
  return b.resolueA !== null && Date.parse(b.resolueA) + DELAI_DEPART_MS - decalage + DUREE_COURSE_MAX_MS < Date.now();
}

/** L'instant du départ d'une course, à l'horloge de ce navigateur. */
function departDe(b: BatailleVueClient): number | undefined {
  if (!b.resolueA) return undefined;
  const depart = Date.parse(b.resolueA) + DELAI_DEPART_MS - decalage;
  // Découverte après la fin : elle se rejoue du début, il n'y a plus personne
  // avec qui être synchrone.
  return depart + DUREE_COURSE_MAX_MS < Date.now() ? Date.now() : depart;
}

interface Charge {
  batailles: BatailleVueClient[];
  top: BatailleVueClient[];
  balance: number | null;
  bornes: { manches: { min: number; max: number }; mise: { min: number; max: number } };
  moiId: string | null;
  /** L'heure du serveur à la lecture. */
  maintenant?: string;
  /** Les boosters cadeau encore à gagner en duel (30/11/2026), par qui les a payés. */
  cadeaux?: { pseudo: string; nombre: number }[];
}

/** La mise proposée à l'arrivée. */
const MISE_DEPART: number = DUEL.miseMin;

/** Les résultats montrés d'emblée sur un écran étroit ; le reste se déplie. */
const RESULTATS_REPLIES = 5;

/** Les défis montrés d'emblée sur un écran étroit ; le reste se déplie. */
const DEFIS_REPLIES = 3;

/** Le temps qu'un message reste à l'écran — une erreur, un peu plus. */
const DUREE_MESSAGE = 6500;
const DUREE_ERREUR = 9000;

/** Le dernier message du salon : un défi lancé ou annulé, un duel joué, une erreur. */
interface Message {
  kind: 'success' | 'error' | 'info';
  texte: string;
  /** Un numéro par message : le même texte deux fois relance le minuteur. */
  cle: number;
}

/** L'icône des boosters cadeau. */
const Cadeau = NAV_ICONS.cadeau;

/** La chance qu'un duel gagné fasse tomber un booster cadeau, en clair : « 20 % ». */
const CHANCE_CADEAU = `${Math.round(DUEL.chanceBoosterCadeau / 1000)}\u00a0%`;

/**
 * Qui offre les boosters cadeau en jeu : « BDSLaTour », « BDSLaTour (38) et
 * TheWarms_ (1) » ; au-delà de trois, les autres en un nombre.
 */
function ListeDonateurs({ donateurs }: { donateurs: { pseudo: string; nombre: number }[] }) {
  if (donateurs.length === 1) return <b>{donateurs[0].pseudo}</b>;
  const montres = donateurs.slice(0, 3);
  const autres = donateurs.length - montres.length;
  return (
    <>
      {montres.map((d, i) => (
        <span key={d.pseudo}>
          {i > 0 && (i === montres.length - 1 && autres === 0 ? ' et ' : ', ')}
          <b>{d.pseudo}</b> ({flakes(d.nombre)})
        </span>
      ))}
      {autres > 0 && ` et ${autres} autre${autres > 1 ? 's' : ''}`}
    </>
  );
}

/** Le pot : les deux mises réunies. C'est ce qui change de mains. */
const pot = (b: BatailleVueClient) => b.mise * 2;

/**
 * Le rang dans le top de la semaine : la couronne et les médailles de glace du
 * classement — la même matière, le même éclat qui passe —, sertis dans son
 * disque teinté or, argent ou cuivre (`.rang-socle`), puis un chiffre. Des
 * pastilles pleines l'ont précédé : elles n'étaient de rien d'autre sur le site.
 */
function RangTop({ rang }: { rang: number }) {
  return (
    <span className="rang-socle duels-rang" data-podium={rang <= 3 ? rang : undefined}>
      {rang === 1 ? (
        <CouronneGlace className="h-8 w-8" id="couronne-duels" />
      ) : rang <= 3 ? (
        <MedailleGlace rang={rang as 2 | 3} className="h-8 w-8" id={`medaille-${rang}-duels`} />
      ) : (
        <span className="duels-rang-chiffre" aria-hidden="true">
          {rang}
        </span>
      )}
      <span className="sr-only">{rang === 1 ? '1er' : `${rang}e`}</span>
    </span>
  );
}

/** Ce qu'on dit d'un duel joué, une fois sa fenêtre refermée. */
function bilanDe(b: BatailleVueClient, moiId: string | null): { gagne: boolean; texte: string } {
  const gagne = moiId !== null && b.vainqueurId === moiId;
  const adverse = b.camps.find((c) => c.id !== moiId);
  const contre = adverse?.pseudo ?? 'ton adversaire';
  return gagne
    ? {
        gagne,
        texte: `Duel gagné contre ${contre} : tu rafles ${flakes(pot(b))} ❄${b.boosterCadeau ? `, et un Booster cadeau payé par ${b.boosterCadeau.pseudo}` : ''}.`,
      }
    : { gagne, texte: `Duel perdu contre ${contre} : ta mise de ${flakes(b.mise)} ❄ est partie.` };
}

/* ------------------------------------------------------------------------ */
/* La mise                                                                   */
/* ------------------------------------------------------------------------ */

/**
 * Les quatre mises possibles, d'un clic. Ni « tout miser » ni montant libre
 * depuis le 02/11/2026 : le serveur n'accepte que celles-là.
 */
const MISES: readonly number[] = DUEL.mises;

/** Une mise en court, pour une plaque étroite : « 1k ». */
const miseCourte = (v: number) => (v >= 1_000 ? `${v / 1_000}k` : String(v));

/* ------------------------------------------------------------------------ */
/* La fenêtre de l'arène                                                     */
/* ------------------------------------------------------------------------ */

const rienAEcouter = () => () => {};

/**
 * Vrai une fois la page montée dans le navigateur. Le portail vise
 * `document.body`, qui n'existe pas au rendu serveur.
 */
function useNavigateur(): boolean {
  return useSyncExternalStore(
    rienAEcouter,
    () => true,
    () => false,
  );
}

function FenetreDuel({
  titre,
  ferme,
  fermable,
  large,
  pied,
  children,
}: {
  titre: string;
  ferme: () => void;
  /**
   * Faux pendant le tirage et la course : ni croix, ni clic à côté, ni Échap.
   * Un duel ne se saute pas — il se regarde jusqu'au bout.
   */
  fermable: boolean;
  /**
   * La fenêtre de la course : sur un ordinateur, la scène prend la hauteur de
   * l'écran et la fenêtre s'élargit avec elle (`.fenetre-duel`). Un message
   * d'erreur garde la fenêtre ordinaire.
   */
  large: boolean;
  pied?: React.ReactNode;
  children: React.ReactNode;
}) {
  const navigateur = useNavigateur();
  const carte = useRef<HTMLDivElement>(null);

  // Le rappel change à chaque rendu du salon ; l'écoute du clavier, elle, ne
  // doit s'installer qu'une fois — sinon le focus sauterait à chaque lancer.
  const rappel = useRef(ferme);
  const peutFermer = useRef(fermable);
  useEffect(() => {
    rappel.current = ferme;
    peutFermer.current = fermable;
  }, [ferme, fermable]);

  useEffect(() => {
    if (!navigateur) return;
    const surTouche = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && peutFermer.current) rappel.current();
    };
    window.addEventListener('keydown', surTouche);
    carte.current?.focus();
    // La page ne défile plus sous la fenêtre.
    const avant = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', surTouche);
      document.body.style.overflow = avant;
    };
  }, [navigateur]);

  // Un portail vers <body> : les plaques de verre portent un backdrop-filter,
  // qui ferait d'elles le bloc de référence d'un élément fixe. La fenêtre se
  // cale sur l'écran, pas sur la plaque.
  if (!navigateur) return null;
  return createPortal(
    <div
      className="fenetre-voile"
      role="dialog"
      aria-modal="true"
      aria-label={titre}
      onClick={fermable ? ferme : undefined}
    >
      <div
        ref={carte}
        tabIndex={-1}
        className={`fenetre-carte glass glass-reflet relative outline-none${large ? ' fenetre-duel' : ''}`}
        onClick={(e) => e.stopPropagation()}
      >
        {fermable && (
          <button type="button" className="btn btn-sm absolute top-5 right-5 z-10" onClick={ferme} aria-label="Fermer">
            ✕
          </button>
        )}
        <div className={`min-h-0 flex-1 overflow-y-auto px-4 pt-10 pb-6 sm:px-8${large ? ' lg:pt-6 lg:pb-4' : ''}`}>
          {children}
        </div>
        {pied && (
          <footer
            className={`relative flex flex-wrap justify-center gap-2 border-t border-white/15 px-4 py-4${large ? ' lg:py-3' : ''}`}
          >
            {pied}
          </footer>
        )}
      </div>
    </div>,
    document.body,
  );
}

/**
 * Le message du salon, dans un coin de l'écran : en bas à droite sur un
 * ordinateur, au-dessus de la barre de navigation sur un téléphone. Il ne
 * pousse rien dans la page, et s'en va de lui-même (voir `DUREE_MESSAGE`).
 */
function Annonce({ message, ferme }: { message: Message; ferme: () => void }) {
  const navigateur = useNavigateur();
  if (!navigateur) return null;
  return createPortal(
    <div className="duels-annonce" data-kind={message.kind} role="status" aria-live="polite">
      <p>{message.texte}</p>
      <button type="button" className="duels-annonce-fermer" onClick={ferme} aria-label="Fermer le message">
        ✕
      </button>
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------------ */
/* Le salon                                                                  */
/* ------------------------------------------------------------------------ */

type Fenetre =
  | { etat: 'attente'; jeton: number; gauche: CampApercu; droite: CampApercu; moi: 'gauche' | 'droite'; mise: number }
  | { etat: 'duel'; bataille: BatailleVueClient; anime: boolean; tour: number; fini: boolean; depart?: number }
  | { etat: 'erreur'; message: string }
  /** Un de mes duels, joué pendant mon absence : voir le replay, ou passer (17/11/2026). */
  | { etat: 'absence'; bataille: BatailleVueClient; autres: number };

type Resultat = { ok: true; data: BatailleVueClient } | { ok: false; message: string };

/** Un numéro par fenêtre ouverte : il distingue une attente, ou un visionnage, du suivant. */
let dernierNumero = 0;
const nouveauNumero = () => ++dernierNumero;

/* ------------------------------------------------------------------------ */
/* La course de celui qui a lancé le duel                                     */
/* ------------------------------------------------------------------------ */

/**
 * Un duel relevé il y a plus longtemps ne s'annonce plus : ni course, ni
 * fenêtre « pendant ton absence ».
 */
const COURSE_FRAICHE_MS = 24 * 60 * 60_000;
/**
 * Présent sur la page : sa dernière lecture date de moins que cela. Un duel
 * relevé pendant qu'on regarde se joue en direct ; sinon — page fermée, onglet
 * caché, retour sur la page —, il a été joué pendant l'absence.
 */
const PRESENCE_MS = 15_000;
const CLE_VUES = 'wl-courses-vues';
/** Sans mémoire du navigateur (navigation privée), celle de la page suffit. */
const vuesEnMemoire = new Set<string>();

function coursesVues(): string[] {
  try {
    const brut = window.localStorage.getItem(CLE_VUES);
    const lu: unknown = brut ? JSON.parse(brut) : [];
    return Array.isArray(lu) ? lu.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function marqueVue(id: string): void {
  vuesEnMemoire.add(id);
  try {
    const vues = [...coursesVues().filter((x) => x !== id), id].slice(-100);
    window.localStorage.setItem(CLE_VUES, JSON.stringify(vues));
  } catch {
    // Rien à faire : la mémoire de la page tiendra.
  }
}

/**
 * Mes duels relevés depuis peu, dont je n'ai pas vu la course : je les ai
 * lancés, quelqu'un les a relevés, et la course s'est ouverte chez lui.
 */
function coursesAMontrer(charge: Charge, maintenant: number): BatailleVueClient[] {
  if (charge.moiId === null) return [];
  const vues = new Set([...vuesEnMemoire, ...coursesVues()]);
  return charge.batailles.filter(
    (b) =>
      b.statut === 'TERMINEE' &&
      b.hoteId === charge.moiId &&
      !b.camps.some((c) => c.bot) &&
      b.resolueA !== null &&
      maintenant - Date.parse(b.resolueA) < COURSE_FRAICHE_MS &&
      !vues.has(b.id),
  );
}

/** La prochaine course en file, marquée vue : la fenêtre qui la joue. */
function prochaineCourse(file: BatailleVueClient[]): Fenetre | null {
  const b = file.shift();
  if (!b) return null;
  marqueVue(b.id);
  return { etat: 'duel', bataille: b, anime: true, tour: nouveauNumero(), fini: false, depart: departDe(b) };
}

/**
 * Attend la promesse, et au moins `ms` millisecondes : sans ce minimum, la
 * réponse arrive si vite que l'attente clignote.
 */
async function auMoins<T>(ms: number, promesse: Promise<T>): Promise<T> {
  const [valeur] = await Promise.all([promesse, new Promise((fin) => setTimeout(fin, ms))]);
  return valeur;
}

async function poste(url: string, corps: unknown): Promise<Resultat> {
  try {
    const reponse = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(corps),
      // La fenêtre ne se ferme pas pendant le tirage : un serveur muet ne doit
      // pas y laisser le joueur coincé.
      signal: AbortSignal.timeout(15_000),
    });
    const charge = await reponse.json();
    if (!charge.ok) return { ok: false, message: charge.error?.message ?? 'Action impossible.' };
    return { ok: true, data: charge.data as BatailleVueClient };
  } catch {
    return { ok: false, message: 'Le serveur n’a pas répondu. Réessaie dans un instant.' };
  }
}

export function Affrontements({
  initial,
  moiPseudo,
  visiteur = false,
  soldeMax,
}: {
  initial: Charge;
  moiPseudo: string | null;
  /** En mode visiteur : on regarde, on ne joue pas. */
  visiteur?: boolean;
  soldeMax: number;
}) {
  const [etat, setEtat] = useState<Charge>(initial);
  /**
   * Le solde du menu est rendu par le serveur : après un geste qui fait bouger
   * les flocons — un duel lancé ou annulé, une course arrivée —, la page se
   * rafraîchit pour qu'il suive. Il fallait sinon recharger la page.
   */
  const router = useRouter();
  /**
   * Le dernier message — un défi lancé, un duel joué, une erreur —, posé dans
   * un coin de l'écran (`Annonce`) : en tête du salon, il repoussait tout le
   * reste vers le bas.
   */
  const [message, setMessage] = useState<Message | null>(null);
  const annonce = useCallback(
    (kind: Message['kind'], texte: string) => setMessage({ kind, texte, cle: nouveauNumero() }),
    [],
  );
  const annonceBilan = useCallback(
    (b: { gagne: boolean; texte: string }) => annonce(b.gagne ? 'success' : 'info', b.texte),
    [annonce],
  );
  useEffect(() => {
    if (!message) return;
    const t = setTimeout(() => setMessage(null), message.kind === 'error' ? DUREE_ERREUR : DUREE_MESSAGE);
    return () => clearTimeout(t);
  }, [message]);
  // La scène 3D, préchargée quand le navigateur a fini d'afficher la page.
  useEffect(() => {
    if ('requestIdleCallback' in window) {
      const id = requestIdleCallback(prechargeCourse3D);
      return () => cancelIdleCallback(id);
    }
    const t = setTimeout(prechargeCourse3D, 800);
    return () => clearTimeout(t);
  }, []);
  const [occupe, setOccupe] = useState(false);

  /** La mise du duel qu'on monte. */
  const [mise, setMise] = useState(MISE_DEPART);

  type Onglet = 'recents' | 'miens' | 'top';
  const [onglet, setOnglet] = useState<Onglet>('recents');
  /** Toute la liste des résultats, sur un écran étroit (voir `RESULTATS_REPLIES`). */
  const [tousResultats, setTousResultats] = useState(false);
  /** Tous les duels à rejoindre, sur un écran étroit (voir `DEFIS_REPLIES`). */
  const [tousDefis, setTousDefis] = useState(false);
  /** L'ordre des duels à rejoindre : les plus grosses mises, ou les plus récents. */
  const [tri, setTri] = useState<'mises' | 'recents'>('mises');

  const [fenetre, setFenetre] = useState<Fenetre | null>(null);
  /** Les courses de mes duels relevés, en attente d'une fenêtre libre. */
  const aMontrer = useRef<BatailleVueClient[]>([]);
  /** Le dernier de mes duels joués pendant mon absence, et combien d'autres avec lui. */
  const absence = useRef<{ bataille: BatailleVueClient; autres: number } | null>(null);
  /** L'heure de la dernière lecture réussie : elle dit si j'étais sur la page. */
  const derniereLecture = useRef<number | null>(null);
  /** La fenêtre suivante : une course en direct d'abord, puis ce qui s'est joué sans moi. */
  const prochaineFenetre = useCallback((): Fenetre | null => {
    const course = prochaineCourse(aMontrer.current);
    if (course) return course;
    const a = absence.current;
    if (!a) return null;
    absence.current = null;
    return { etat: 'absence', bataille: a.bataille, autres: a.autres };
  }, []);
  /** Vrai tant qu'une fenêtre est ouverte : le sondage le lit hors du rendu. */
  const fenetreLa = useRef(false);
  useEffect(() => {
    fenetreLa.current = fenetre !== null;
  }, [fenetre]);

  // Une course qui s'ouvre sans clic — celle d'un duel relevé — n'a de son que
  // si la page a déjà reçu un geste : le premier réveille le son.
  useEffect(() => {
    const reveil = () => reveilleSonsDuel();
    window.addEventListener('pointerdown', reveil, { once: true });
    return () => window.removeEventListener('pointerdown', reveil);
  }, []);

  const moi: CampApercu = { pseudo: moiPseudo ?? 'Toi', bot: false };
  const miseMin = MISES[0];
  const solde = etat.balance;
  const joueur = etat.moiId !== null;
  const miseValide = MISES.includes(mise);
  const abordable = solde !== null && solde >= mise;
  const peutJouer = joueur && miseValide && abordable && !occupe;

  /**
   * Une lecture en cours : la suivante ne part pas tant qu'elle n'est pas
   * revenue. Demandée entre-temps (après un geste), elle repart à son retour.
   */
  const lecture = useRef(false);
  const relire = useRef(false);
  const recharge = useCallback(async (): Promise<void> => {
    if (document.hidden) return;
    if (lecture.current) {
      relire.current = true;
      return;
    }
    lecture.current = true;
    let suivant: Charge;
    try {
      const avant = Date.now();
      const reponse = await fetch('/api/affrontements', { cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      const charge = await reponse.json();
      if (!charge.ok) return;
      suivant = charge.data as Charge;
      // L'heure du serveur, rapportée au milieu de l'aller-retour.
      if (suivant.maintenant) decalage = Date.parse(suivant.maintenant) - (avant + Date.now()) / 2;
    } catch {
      // Un sondage qui échoue ne mérite pas de message : le suivant passera.
      return;
    } finally {
      lecture.current = false;
      if (relire.current) {
        relire.current = false;
        setTimeout(() => void rechargeRef.current(), 0);
      }
    }
    setEtat(suivant);

    // Un de mes duels vient d'être relevé. Si j'étais là — la page lue il y a
    // un instant —, la course se joue chez moi aussi, dès que la fenêtre est
    // libre. Sinon il a été joué pendant mon absence : une fenêtre le dit,
    // gagné ou perdu, et propose le replay (17/11/2026).
    const present = derniereLecture.current !== null && Date.now() - derniereLecture.current < PRESENCE_MS;
    derniereLecture.current = Date.now();
    const nouvelles = coursesAMontrer(suivant, Date.now());
    const manquees = nouvelles
      .filter((b) => !present || courseFinie(b))
      .sort((a, b) => (b.resolueA ?? '').localeCompare(a.resolueA ?? ''));
    for (const b of manquees) marqueVue(b.id);
    if (manquees[0]) {
      const avant = absence.current;
      absence.current = { bataille: manquees[0], autres: manquees.length - 1 + (avant ? avant.autres + 1 : 0) };
      router.refresh();
    }
    for (const b of nouvelles) {
      if (!manquees.includes(b) && !aMontrer.current.some((x) => x.id === b.id)) aMontrer.current.push(b);
    }
    if (!fenetreLa.current) {
      const suivante = prochaineFenetre();
      if (suivante) {
        fenetreLa.current = true;
        setFenetre(suivante);
      }
    }
  }, [prochaineFenetre, router]);

  const rechargeRef = useRef(recharge);
  useEffect(() => {
    rechargeRef.current = recharge;
  }, [recharge]);

  // Une lecture dès l'arrivée : un duel joué pendant l'absence s'annonce tout
  // de suite, sans attendre le premier sondage.
  useEffect(() => {
    const t = setTimeout(recharge, 0);
    // De retour sur l'onglet : une lecture tout de suite, sans attendre le sondage.
    const auRetour = () => {
      if (!document.hidden) void recharge();
    };
    document.addEventListener('visibilitychange', auRetour);
    return () => {
      clearTimeout(t);
      document.removeEventListener('visibilitychange', auRetour);
    };
  }, [recharge]);

  const fenetreOuverte = fenetre !== null;
  const jAttends = etat.moiId !== null && etat.batailles.some((b) => b.statut === 'ATTENTE' && b.hoteId === etat.moiId);
  useEffect(() => {
    if (fenetreOuverte) return;
    const t = setInterval(recharge, jAttends ? SONDAGE_EN_ATTENTE : SONDAGE);
    return () => clearInterval(t);
  }, [fenetreOuverte, jAttends, recharge]);

  /* ------------------------------ Les gestes ----------------------------- */

  const enCours = useRef(false);
  /** Le jeton de l'attente affichée ; null si la fenêtre a été fermée entre-temps. */
  const attenteOuverte = useRef<number | null>(null);

  /** Joue un duel : la fenêtre s'ouvre tout de suite, le serveur tire pendant ce temps. */
  async function joue(
    url: string,
    corps: unknown,
    apercu: { gauche: CampApercu; droite: CampApercu; moi: 'gauche' | 'droite'; mise: number },
  ) {
    if (enCours.current) return;
    enCours.current = true;
    setOccupe(true);
    setMessage(null);
    // Le contexte audio se réveille ici, pendant le geste : ouvert plus tard,
    // il naîtrait suspendu et la course serait muette.
    reveilleSonsDuel();

    const jeton = nouveauNumero();
    attenteOuverte.current = jeton;
    fenetreLa.current = true;
    setFenetre({ etat: 'attente', jeton, ...apercu });

    const resultat = await auMoins(700, poste(url, corps));

    const toujoursLa = attenteOuverte.current === jeton;
    attenteOuverte.current = null;
    if (resultat.ok) {
      const b = resultat.data;
      if (toujoursLa) {
        setFenetre({ etat: 'duel', bataille: b, anime: true, tour: nouveauNumero(), fini: false, depart: departDe(b) });
      } else {
        // Fenêtre fermée pendant le tirage : le duel est joué quand même, on le dit.
        annonceBilan(bilanDe(b, etat.moiId));
      }
    } else if (toujoursLa) {
      setFenetre({ etat: 'erreur', message: resultat.message });
    } else {
      annonce('error', resultat.message);
    }

    enCours.current = false;
    setOccupe(false);
    // La course se joue dans la fenêtre : le salon et le solde du menu attendent
    // la ligne d'arrivée (voir `marqueFini`) — rechargés tout de suite, ils
    // diraient l'issue avant elle. Sur une erreur, ils se relisent quand même :
    // un serveur qui n'a pas répondu a peut-être joué le duel.
    if (resultat.ok && toujoursLa) return;
    void recharge();
    router.refresh();
  }

  /** Un geste sans arène : ouvrir son duel, ou l'annuler. */
  async function agit(url: string, corps: unknown, succes: (b: BatailleVueClient) => string) {
    if (enCours.current) return;
    enCours.current = true;
    setOccupe(true);
    setMessage(null);
    const resultat = await poste(url, corps);
    if (resultat.ok) annonce('success', succes(resultat.data));
    else annonce('error', resultat.message);
    enCours.current = false;
    setOccupe(false);
    void recharge();
    // La mise est partie, ou revenue : le solde du menu la suit — même sur une
    // erreur, puisqu'un serveur qui n'a pas répondu a peut-être fait le geste.
    router.refresh();
  }

  const ouvreAuxJoueurs = () => {
    // Le son se réveille pendant ce clic : la course s'ouvrira sans geste,
    // quand quelqu'un relèvera le duel.
    reveilleSonsDuel();
    return agit(
      '/api/affrontements',
      { mise },
      (b) =>
        `Ton duel de ${flakes(b.mise)} ❄ est lancé : la course s’ouvrira ici dès qu’un joueur le rejoindra. Tu peux l’annuler jusque-là.`,
    );
  };

  const releve = (b: BatailleVueClient) =>
    joue(
      '/api/affrontements/rejoindre',
      { batailleId: b.id },
      { gauche: { pseudo: b.camps[0]?.pseudo ?? '?', bot: false }, droite: moi, moi: 'droite', mise: b.mise },
    );

  const annule = (b: BatailleVueClient) =>
    agit(
      '/api/affrontements/annuler',
      { batailleId: b.id },
      () => `Duel annulé : ta mise de ${flakes(b.mise)} ❄ t’est rendue.`,
    );

  function ferme() {
    attenteOuverte.current = null;
    // Fermée à la main sur le verdict, la fenêtre laisse l'issue dans le salon —
    // et la place à la course suivante, s'il y en a une en file.
    if (fenetre?.etat === 'duel') annonceBilan(bilanDe(fenetre.bataille, etat.moiId));
    const suivante = prochaineFenetre();
    fenetreLa.current = suivante !== null;
    setFenetre(suivante);
    // Le temps passé devant la fenêtre compte comme une présence : un duel
    // relevé entre-temps se joue en direct.
    if (derniereLecture.current !== null) derniereLecture.current = Date.now();
    void recharge();
  }

  /** « Voir le replay » : la course depuis le départ, le verdict déjà connu. */
  function voirReplay(b: BatailleVueClient) {
    // Le son se réveille pendant ce clic.
    reveilleSonsDuel();
    setFenetre({ etat: 'duel', bataille: b, anime: true, tour: nouveauNumero(), fini: false, depart: Date.now() });
  }

  /**
   * La ligne d'arrivée passée. Le verdict reste à l'écran : c'est le joueur qui
   * ferme la fenêtre (`ferme`), quand il l'a lu. Le salon et le solde du menu,
   * eux, suivent tout de suite — l'issue est dite, ils ne gâchent plus rien.
   */
  const marqueFini = useCallback(() => {
    setFenetre((f) => (f && f.etat === 'duel' ? { ...f, fini: true } : f));
    void recharge();
    router.refresh();
  }, [recharge, router]);

  /* ------------------------------ Les listes ----------------------------- */

  const ouverts = etat.batailles.filter((b) => b.statut === 'ATTENTE');
  /**
   * Les duels des autres, à rejoindre : les plus grosses mises en tête, ou les
   * plus récents. Les siens n'y sont pas : ils attendent sous le bouton qui
   * les a lancés, avec de quoi les annuler.
   */
  const aRejoindre = ouverts
    .filter((b) => b.hoteId !== etat.moiId)
    .sort((a, b) =>
      tri === 'mises' ? b.mise - a.mise || b.creeeA.localeCompare(a.creeeA) : b.creeeA.localeCompare(a.creeeA),
    );
  /** Mes duels en attente — `DUEL.enAttenteMax` au plus, le serveur le vérifie. */
  const mesDefis = joueur
    ? ouverts.filter((b) => b.hoteId === etat.moiId).sort((a, b) => a.creeeA.localeCompare(b.creeeA))
    : [];
  const complet = mesDefis.length >= DUEL.enAttenteMax;
  const jouees = etat.batailles.filter((b) => b.statut === 'TERMINEE');
  const miens = jouees.filter((b) => joueur && b.camps.some((c) => c.id === etat.moiId));
  const listes: Record<Onglet, { titre: string; lignes: BatailleVueClient[]; vide: string }> = {
    recents: { titre: 'Récents', lignes: jouees, vide: 'Aucun duel joué pour l’instant.' },
    miens: { titre: 'Les miens', lignes: miens, vide: 'Tu n’as encore joué aucun duel.' },
    top: { titre: 'Top 7 jours', lignes: etat.top, vide: 'Aucun duel joué ces sept derniers jours.' },
  };
  const liste = listes[onglet];

  /* ------------------------------- Le bilan ------------------------------ */

  // Le solde est plafonné : au-delà, le gain d'une victoire serait perdu.
  const gainReel =
    solde !== null && miseValide ? Math.max(0, Math.min(mise * 2, soldeMax - (solde - mise)) - mise) : mise;
  const gainPerdu = miseValide ? mise - gainReel : 0;
  const chance = solde !== null ? chanceDe(solde, soldeMax) : null;
  const totalCadeaux = (etat.cadeaux ?? []).reduce((n, d) => n + d.nombre, 0);
  /** Solde plein : ni lancer ni relever de duel tant qu'il n'est pas repassé dessous. */
  const plein = solde !== null && solde >= soldeMax;
  /** On ne peut pas miser du tout : pas de joueur derrière la session, plus assez de flocons, ou un solde plein. */
  const bloque = !joueur || solde === null || solde < miseMin || plein;
  /** On peut régler une mise : un joueur, des flocons, rien en cours. */
  const peutMiser = !bloque && !occupe;
  /** Les duels à rejoindre que son solde permet de relever. */
  const aPortee = solde === null || plein ? 0 : aRejoindre.filter((b) => b.mise <= solde).length;

  /** Une seule alerte à la fois, la plus bloquante d'abord. */
  const alerte =
    !joueur || solde === null || solde < miseMin
      ? null
      : !miseValide
        ? `La mise se choisit parmi ${MISES.map(flakes).join(', ')} ❄.`
        : !abordable
          ? `Il te manque ${flakes(mise - solde)} ❄ pour cette mise.`
          : gainPerdu > 0
              ? `Ton solde est plafonné à ${flakes(soldeMax)} ❄ : ${flakes(gainPerdu)} ❄ du gain seraient perdus.`
              : null;

  /* ------------------------------- La fenêtre ---------------------------- */

  let contenuFenetre: React.ReactNode = null;
  let piedFenetre: React.ReactNode = null;
  if (fenetre?.etat === 'attente') {
    // Le pied existe déjà pendant le tirage : sans lui, la fenêtre grandirait
    // d'un cran au départ de la course.
    piedFenetre = (
      <button type="button" className="btn btn-ghost" disabled>
        Tirage en cours…
      </button>
    );
    contenuFenetre = (
      <ArenePreparation gauche={fenetre.gauche} droite={fenetre.droite} moi={fenetre.moi} mise={fenetre.mise} />
    );
  } else if (fenetre?.etat === 'erreur') {
    contenuFenetre = (
      <div className="py-6 text-center">
        <p className="eyebrow">Duel impossible</p>
        <p className="mx-auto mt-3 max-w-md text-[16px] leading-relaxed text-ink">{fenetre.message}</p>
      </div>
    );
    piedFenetre = (
      <button type="button" className="btn btn-ice" onClick={ferme}>
        Revenir aux duels
      </button>
    );
  } else if (fenetre?.etat === 'absence') {
    const b = fenetre.bataille;
    const bilan = bilanDe(b, etat.moiId);
    const adverse = b.camps.find((c) => c.id !== etat.moiId)?.pseudo ?? 'ton adversaire';
    const n = fenetre.autres;
    contenuFenetre = (
      <div className="duel-absence" data-issue={bilan.gagne ? 'gain' : 'perte'}>
        <p className="eyebrow">Pendant ton absence</p>
        <h2 className="duel-absence-titre">Ton duel contre {adverse} a été joué</h2>
        <p className="duel-absence-issue">
          <strong>{bilan.gagne ? 'Gagné' : 'Perdu'}</strong>
          <span className="num">
            {bilan.gagne ? `+${flakes(pot(b))}` : `−${flakes(b.mise)}`} <span className="text-ice">❄</span>
          </span>
        </p>
        {bilan.gagne && b.boosterCadeau && (
          <p className="duel-absence-cadeau">
            <Cadeau className="h-5 w-5" aria-hidden="true" />
            <span>
              <b>+ 1 Booster cadeau</b>, payé par {b.boosterCadeau.pseudo} : il t’attend dans tes Boosters Perso.
            </span>
          </p>
        )}
        <p className="duel-absence-texte">Tu veux voir le replay de la course ?</p>
        {n > 0 && (
          <p className="duel-absence-autres">
            {n > 1 ? `Et ${n} autres duels joués sans toi` : 'Et un autre duel joué sans toi'} : à retrouver dans
            « Les miens ».
          </p>
        )}
      </div>
    );
    piedFenetre = (
      <>
        <button type="button" className="btn btn-ice" onClick={() => voirReplay(b)}>
          Voir le replay
        </button>
        <button type="button" className="btn btn-ghost" onClick={ferme}>
          Passer
        </button>
      </>
    );
  } else if (fenetre?.etat === 'duel') {
    const b = fenetre.bataille;
    contenuFenetre = (
      <BatailleArene
        key={fenetre.tour}
        bataille={b}
        moiId={etat.moiId}
        anime={fenetre.anime}
        depart={fenetre.depart}
        onFini={marqueFini}
      />
    );
    // Pas de raccourci vers le résultat : la course se regarde jusqu'au bout.
    // Finie, la fenêtre reste ouverte sur le verdict : c'est au joueur de la
    // fermer.
    piedFenetre = fenetre.fini ? (
      <button type="button" className="btn btn-ghost" onClick={ferme}>
        Fermer
      </button>
    ) : (
      <button type="button" className="btn btn-ghost" disabled>
        Course en cours…
      </button>
    );
  }

  /* -------------------------------- Rendu -------------------------------- */

  return (
    <div className="duels-salon">
      {/* ========================= Les duels à rejoindre =========================
          Ceux des autres, en attente d'un adversaire : qui, combien, et son
          bouton. Sur un ordinateur, au milieu et sur toute la hauteur : la
          liste défile dans sa plaque, qu'il y en ait deux ou cinquante. */}
      <section
        className="glass duels-panneau duels-defis"
        aria-labelledby="defis-titre"
        data-vide={aRejoindre.length === 0 ? '' : undefined}
      >
        <SnowCap radius="var(--r-lg)" seed="duels-rejoindre" epaisseur={16} />
        <header className="duels-panneau-tete">
          <div>
            <p className="eyebrow">
              {aRejoindre.length === 0
                ? 'Aucun adversaire en attente'
                : joueur && solde !== null && !plein
                  ? `${aPortee} à ta portée`
                  : 'En attente d’un adversaire'}
            </p>
            <h2 id="defis-titre">
              Duels à rejoindre
              <span className="duels-compte" data-actif={aRejoindre.length > 0 ? '' : undefined}>
                {aRejoindre.length}
              </span>
            </h2>
          </div>
          {aRejoindre.length > 1 && (
            <div className="segment duels-tri" role="group" aria-label="Trier les duels à rejoindre">
              <button type="button" aria-pressed={tri === 'mises'} onClick={() => setTri('mises')}>
                Grosses mises
              </button>
              <button type="button" aria-pressed={tri === 'recents'} onClick={() => setTri('recents')}>
                Récents
              </button>
            </div>
          )}
        </header>

        {aRejoindre.length === 0 ? (
          <div className="duels-vide">
            <span className="duels-vide-icone" aria-hidden="true">
              <IconSwords className="h-5 w-5" />
            </span>
            <p>
              <b>Personne n’attend d’adversaire.</b> Lance le premier duel : il s’affichera ici pour les autres
              joueurs.
            </p>
          </div>
        ) : (
          <ul className="duels-defis-liste" data-tout={tousDefis ? '' : undefined}>
            {aRejoindre.map((b) => {
              const hote = b.camps[0];
              const manque = solde !== null && solde < b.mise ? b.mise - solde : 0;
              return (
                <li key={b.id} className="duels-defi" data-hors-portee={manque > 0 || plein ? '' : undefined}>
                  <span className="orbe orbe-sm" aria-hidden="true">
                    {hote ? initiale(hote) : '?'}
                  </span>
                  <div className="duels-defi-qui">
                    <b>{hote?.pseudo ?? '?'}</b>
                    <small data-manque={manque > 0 ? '' : undefined}>
                      {manque > 0 ? `il te manque ${flakes(manque)}\u00a0❄` : `${flakes(pot(b))}\u00a0❄ au gagnant`}
                      <span className="duels-defi-date"> · {shortDateTime(b.creeeA)}</span>
                    </small>
                  </div>
                  <div className="duels-defi-mise">
                    <strong>
                      {flakes(b.mise)} <span className="text-ice">❄</span>
                    </strong>
                  </div>
                  <div className="duels-defi-action">
                    <button
                      type="button"
                      className="btn btn-ice"
                      disabled={occupe || !joueur || solde === null || manque > 0 || plein}
                      onClick={() => releve(b)}
                    >
                      {plein ? 'Solde plein' : 'Rejoindre'}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {/* Sur un écran étroit, les trois premiers ; la suite se déplie. Sur
            un ordinateur, la liste défile dans sa plaque. */}
        {aRejoindre.length > DEFIS_REPLIES && !tousDefis && (
          <button type="button" className="btn btn-ghost duels-defis-plus" onClick={() => setTousDefis(true)}>
            Voir les {aRejoindre.length} duels
          </button>
        )}
      </section>

      {/* ============================ Lance ton duel ============================
          Le solde et la chance aux boosters qu'il porte ; la mise, ce qu'elle
          rapporte ou coûte, et le bouton ; dessous, ses duels en attente, avec
          de quoi les annuler. */}
      <section className="glass duels-panneau duels-lancer" aria-labelledby="lancer-titre">
        <SnowCap radius="var(--r-lg)" seed="duels-lancer" epaisseur={18} />
        <header className="duels-panneau-tete">
          <div>
            <p className="eyebrow">Nouveau duel</p>
            <h2 id="lancer-titre">Lance ton duel</h2>
          </div>
        </header>

        {/* Des boosters cadeau en jeu (30/11/2026) : chaque victoire peut en faire tomber un. */}
        {totalCadeaux > 0 && (
          <div className="duels-cadeaux">
            <span className="duels-cadeaux-icone" aria-hidden="true">
              <Cadeau className="h-7 w-7" />
            </span>
            <div className="min-w-0">
              <p className="duels-cadeaux-titre">
                <strong className="num">{flakes(totalCadeaux)}</strong> Booster{totalCadeaux > 1 ? 's' : ''} cadeau
                à gagner
              </p>
              <p className="duels-cadeaux-qui">
                Offert{totalCadeaux > 1 ? 's' : ''} par <ListeDonateurs donateurs={etat.cadeaux ?? []} />
              </p>
              <p className="duels-cadeaux-regle">
                Chaque duel gagné : <b>{CHANCE_CADEAU} de chance</b> d’en remporter un, quelle que soit la mise.{' '}
                <b>Un par jour au plus</b> par joueur.
              </p>
            </div>
          </div>
        )}

        {solde !== null && chance !== null && (
          <div className="duels-solde" title="Miser, c’est risquer ta chance aux boosters : elle suit ton solde.">
            <p className="duels-solde-montant">
              <span>Ton solde</span>
              <strong>
                {flakes(solde)} <span className="text-ice">❄</span>
              </strong>
            </p>
            <div className="duels-solde-chance">
              <span>
                Chance<span className="duels-solde-boosters"> aux boosters</span>{' '}
                <b>{libelleMultiplicateur(chance)}</b>
              </span>
              <div className="jauge-chance" aria-hidden="true">
                <span style={{ width: `${(chance / CHANCE.max) * 100}%` }} />
              </div>
            </div>
          </div>
        )}

        {bloque ? (
          <>
            {/* La session s'est perdue en route — expirée, ou sans joueur derrière
              elle. On le dit, et on donne de quoi repartir. */}
            {!joueur && visiteur && (
              <div className="duels-avis">
                <p>
                  <strong>Tu regardes en visiteur.</strong> Pour lancer un duel ou en relever un, inscris-toi à la
                  ligue avec Twitch.
                </p>
                <a href="/api/auth/twitch?returnTo=/duels" className="btn btn-twitch no-underline">
                  M’inscrire avec Twitch
                </a>
              </div>
            )}
            {!joueur && !visiteur && (
              <div className="duels-avis">
                <p>
                  <strong>Ta session ne permet pas de jouer.</strong> Elle a expiré, ou elle n’est rattachée à aucun
                  joueur.
                </p>
                <a href="/connexion" className="btn btn-ice no-underline">
                  Se reconnecter
                </a>
              </div>
            )}
            {joueur && plein && (
              <div className="duels-avis">
                <p>
                  <strong>Ton solde est plein : {flakes(soldeMax)} ❄.</strong> Ta chance est au maximum,{' '}
                  <strong className="text-aurora">{libelleMultiplicateur(chanceDe(soldeMax, soldeMax))}</strong> : tu n’as plus
                  rien à gagner en duel.
                </p>
              </div>
            )}
            {joueur && solde !== null && solde < miseMin && (
              <div className="duels-avis">
                <p>
                  <strong>Tu n’as plus assez de flocons.</strong> Il en faut au moins {flakes(miseMin)} pour miser :
                  ils se gagnent à chaque game saisie, et avec le cadeau du jour.
                  {mesDefis.length > 0 && ' Annuler un de tes duels en attente te rend sa mise.'}
                </p>
              </div>
            )}
          </>
        ) : (
          <>
            {/* La mise : les quatre montants possibles, et à côté ce qu'elle
            rapporte ou coûte, au flocon près, avec le solde qui en résulte. */}
            <div className="duels-reglage" data-inactif={peutMiser ? undefined : ''}>
              <p className="eyebrow duels-reglage-titre" id="mise-titre">
                Ta mise
              </p>
              <div className="duels-mise-rapide" role="group" aria-labelledby="mise-titre">
                {MISES.map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={mise === v}
                    disabled={!peutMiser || (solde !== null && v > solde)}
                    onClick={() => setMise(v)}
                  >
                    <span className="mise-longue">{flakes(v)}</span>
                    <span className="mise-courte">{miseCourte(v)}</span>
                  </button>
                ))}
              </div>
              <div className="duels-issues">
                <div data-issue="gain">
                  <span>Si tu gagnes</span>
                  <strong>{miseValide ? `+${flakes(gainReel)}\u00a0❄` : '—'}</strong>
                  {miseValide && solde !== null && abordable && (
                    <small>solde {flakes(solde + gainReel)}&nbsp;❄</small>
                  )}
                </div>
                <div data-issue="perte">
                  <span>Si tu perds</span>
                  <strong>{miseValide ? `−${flakes(mise)}\u00a0❄` : '—'}</strong>
                  {miseValide && solde !== null && abordable && <small>solde {flakes(solde - mise)}&nbsp;❄</small>}
                </div>
              </div>
            </div>

            {alerte && (
              <p className="duels-alerte" role="status">
                {alerte}
              </p>
            )}
          </>
        )}

        {!bloque && (
          <button
            type="button"
            className="btn btn-ice btn-ouvrir duels-lancer-bouton"
            disabled={!peutJouer || complet}
            onClick={ouvreAuxJoueurs}
            title={
              complet
                ? `${DUEL.enAttenteMax} duels en attente au plus : attends qu’on en rejoigne un, ou annules-en un.`
                : undefined
            }
          >
            {/* Complet, le bouton le dit lui-même : la liste dessous montre les trois. */}
            {complet ? (
              `${DUEL.enAttenteMax} duels en attente`
            ) : (
              <>
                <IconSwords className="h-5 w-5" /> Lancer le duel
              </>
            )}
          </button>
        )}

        {mesDefis.length > 0 ? (
          <div className="duels-attente">
            <p className="duels-attente-titre">
              Tes duels en attente
              <b>
                {mesDefis.length} / {DUEL.enAttenteMax}
              </b>
            </p>
            <ul>
              {mesDefis.map((b) => (
                <li key={b.id}>
                  <strong>
                    {flakes(b.mise)} <span className="text-ice">❄</span>
                  </strong>
                  <small>lancé le {shortDateTime(b.creeeA)}</small>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    disabled={occupe}
                    onClick={() => annule(b)}
                    title="Annuler ce duel : ta mise t’est rendue"
                  >
                    Annuler
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          !bloque && (
            <p className="duels-lancer-note">
              Il apparaît chez les autres joueurs ; la course part dès que l’un d’eux le rejoint.
            </p>
          )
        )}
      </section>

      {/* ============================ Les résultats ============================
          Le vainqueur d'abord, toujours ; et pour un duel qu'on a joué, ce
          qu'il nous a rapporté ou coûté. */}
      <section className="glass duels-panneau duels-resultats" aria-labelledby="resultats-titre">
        <SnowCap radius="var(--r-lg)" seed="duels-resultats" epaisseur={14} />
        <header className="duels-panneau-tete">
          <div>
            <p className="eyebrow">Les derniers duels</p>
            <h2 id="resultats-titre">Résultats</h2>
          </div>
          <div className="segment" role="group" aria-label="Quels résultats afficher">
            {(['recents', 'miens', 'top'] as const)
              .filter((cle) => cle !== 'miens' || joueur)
              .map((cle) => (
                <button key={cle} type="button" aria-pressed={onglet === cle} onClick={() => setOnglet(cle)}>
                  {listes[cle].titre}
                  {listes[cle].lignes.length > 0 && <span className="compte">{listes[cle].lignes.length}</span>}
                </button>
              ))}
          </div>
        </header>
        {onglet === 'top' && <p className="duels-resultats-note">Les plus grosses mises des sept derniers jours.</p>}

        {liste.lignes.length === 0 ? (
          <p className="fil-vide mt-4 text-[15px] text-muted">{liste.vide}</p>
        ) : (
          <ul className="duels-resultats-liste" data-tout={tousResultats ? '' : undefined}>
            {liste.lignes.map((b, i) => {
              const hote = b.camps[0];
              const adverse = b.camps[1];
              const hoteGagne = b.vainqueurId !== null && b.vainqueurId === hote?.id;
              const gagnant = hoteGagne ? hote : adverse;
              const perdant = hoteGagne ? adverse : hote;
              const joue = joueur && b.camps.some((c) => c.id === etat.moiId);
              const gagne = joue && b.vainqueurId === etat.moiId;
              return (
                <li key={b.id} className="duels-resultat" data-issue={joue ? (gagne ? 'gain' : 'perte') : undefined}>
                  {onglet === 'top' && <RangTop rang={i + 1} />}
                  <div className="min-w-0 flex-1">
                    <p className="duels-resultat-phrase">
                      <b data-gagne="">{gagnant?.pseudo ?? '?'}</b>
                      <em>a battu</em>
                      <b>{perdant?.pseudo ?? '?'}</b>
                      {b.boosterCadeau && (
                        <span
                          className="duels-resultat-cadeau"
                          title={`Booster cadeau gagné, payé par ${b.boosterCadeau.pseudo}`}
                        >
                          <Cadeau className="h-4 w-4" aria-hidden="true" />
                          <span className="sr-only">et un Booster cadeau</span>
                        </span>
                      )}
                    </p>
                    <small>{shortDateTime(b.resolueA ?? b.creeeA)}</small>
                  </div>
                  <div className="duels-resultat-mise">
                    <strong>
                      {joue ? (gagne ? '+' : '−') : ''}
                      {flakes(b.mise)} <span className="text-ice">❄</span>
                    </strong>
                    <small>{joue ? (gagne ? 'gagnés' : 'perdus') : 'misés'}</small>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {/* Sous la colonne « jouer » (téléphone, tablette), la liste s'arrête aux
            cinq premiers : la suite se déplie, au lieu d'allonger la page de
            douze lignes. Sur un ordinateur, elle défile dans sa plaque. */}
        {liste.lignes.length > RESULTATS_REPLIES && !tousResultats && (
          <button type="button" className="btn btn-ghost duels-resultats-plus" onClick={() => setTousResultats(true)}>
            Voir les {liste.lignes.length} résultats
          </button>
        )}
      </section>

      {message && <Annonce key={message.cle} message={message} ferme={() => setMessage(null)} />}

      {fenetre && (
        <FenetreDuel
          titre="L’arène du duel"
          ferme={ferme}
          fermable={fenetre.etat === 'erreur' || fenetre.etat === 'absence' || (fenetre.etat === 'duel' && fenetre.fini)}
          large={fenetre.etat !== 'erreur' && fenetre.etat !== 'absence'}
          pied={piedFenetre}
        >
          {contenuFenetre}
        </FenetreDuel>
      )}
    </div>
  );
}
