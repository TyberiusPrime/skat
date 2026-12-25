// The table: shows the state, takes the human player's actions and lets the computers play.

import './style.css';
import { Brain } from './ai/client.ts';
import { EQUAL, type GameChoice } from './ai/skatzero.ts';
import type { TrickChance } from './ai/trick.ts';
import type { Hint } from './ai/worker.ts';
import { type Card, type Contract, matadors, sortHand, sumPoints, trickWinner } from './engine/cards.ts';
import {
  type Action, type Announcement, announcementError, apply, BASE, currentTrick, type GameState, legalPlays, newDeal, next, nextBid, nullValue,
  type Play, type Player, viewFor,
} from './engine/game.ts';
import { download, log, logText, watchErrors } from './log.ts';
import { load, save, SERIES, type Settings } from './store.ts';
import { cardName, cardSvg, contractName, suitIcon, symbols } from './ui/cards.ts';
import { loadPictures } from './ui/faces.ts';
import { reviewHtml, reviewSteps, reviewTitle } from './ui/review.ts';
import { drawChart, LEVEL_NAMES, statsCsv, statsHtml } from './ui/stats.ts';

const ME: Player = 0;
const NAMES = ['Du', 'Frieda', 'Emil'];
/** [pause before a computer acts, how long a finished trick stays, how long it takes to be collected] in ms */
const SPEED = { langsam: [1100, 2300, 800], normal: [650, 1300, 550], schnell: [250, 600, 300] };
const FLY = 260; // a card on its way to the table, see .trick .new

watchErrors();
const data = load();
const nothingAnnounced: Announcement = { game: 'G', hand: false, ouvert: false, schneider: false, schwarz: false };

/** Things that need not survive a reload. */
const ui = {
  said: ['', '', ''],
  selected: [] as Card[], // cards to discard, or the lifted card
  plan: null as Announcement | null, // what I am about to announce
  hint: null as Hint | null,
  hintBusy: false,
  /** a completed trick stays on the table until this is cleared */
  lingering: false,
  thinking: false,
  /** when the latest card was played, so that redrawing does not restart its animation */
  playedAt: 0,
  error: '',
  loaded: 0,
  modal: '' as '' | 'menu' | 'list' | 'stats' | 'settings' | 'help' | 'last' | 'review',
  reviewAt: 0, // position in the review
  statsFilter: 'alle',
};

const app = document.querySelector<HTMLElement>('#app')!;
document.body.insertAdjacentHTML('afterbegin', symbols);
loadPictures().catch((e) => log('FEHLER Kartenbilder', e));
const dialog = document.querySelector<HTMLDialogElement>('dialog')!;

const brain = new Brain((share) => {
  ui.loaded = share;
  render();
});

// ---------------------------------------------------------------------------
// Course of the game

let updated = false; // a newer version has been downloaded
let run = 0; // raising it stops a running loop
let skipWait: (() => void) | null = null;

const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    skipWait = () => {
      clearTimeout(timer);
      resolve();
    };
  });

function startDeal(): void {
  if (updated) {
    // switch between two deals, where nothing can get lost
    sessionStorage.setItem('skat.update', '1');
    return location.reload();
  }
  if (data.series.length >= SERIES) data.series = [];
  data.state = newDeal((data.series.length % 3) as Player);
  data.memory = [{}, {}, {}];
  data.hints = 0;
  ui.said = ['', '', ''];
  resetInput();
  log('Neues Spiel', { stufe: data.settings.level, state: data.state });
  save(data);
  void loop();
}

function resetInput(): void {
  ui.selected = [];
  ui.plan = null;
  ui.hint = null;
  ui.error = '';
}

function describe(s: GameState, a: Action): string {
  switch (a.t) {
    case 'bid':
      return String(nextBid(s.bidding.value));
    case 'hold':
      return 'Ja';
    case 'pass':
      return 'Passe';
    case 'declare':
      return contractName(a.contract);
    default:
      return '';
  }
}

function perform(action: Action): void {
  const s = data.state!;
  const p = s.turn;
  log(NAMES[p], action);
  const after = apply(s, action);
  if (s.phase === 'bid') ui.said[p] = describe(s, action);
  if (action.t === 'declare') ui.said = [0, 1, 2].map((i) => (i === p ? describe(s, action) : ''));
  if (action.t === 'play') {
    ui.said = ['', '', ''];
    ui.playedAt = performance.now();
  }
  data.state = after;
  ui.lingering = action.t === 'play' && after.trace.length % 3 === 0;
  if (after.phase === 'done' || after.phase === 'passed') record(after);
  resetInput();
  save(data);
}

/** Add a finished deal to the score list and the statistics. */
function record(s: GameState): void {
  const r = s.result;
  const scores = r?.scores ?? [0, 0, 0];
  data.series.push({ declarer: s.declarer, title: s.contract ? contractName(s.contract) : 'Eingepasst', won: r?.won ?? false, scores });
  const solo = s.declarer === ME;
  data.history.push({
    at: Date.now(),
    level: data.settings.level,
    role: r ? (solo ? 'solo' : 'defender') : 'passed',
    game: s.contract?.game ?? null,
    won: r ? r.won === solo : false,
    score: scores[ME],
    hints: data.hints,
  });
  log('Ergebnis', r ?? 'eingepasst');
}

const active = (s: GameState | null): s is GameState => !!s && s.phase !== 'done' && s.phase !== 'passed';

/** Let the computers act until it is the human's turn or the deal is over. */
async function loop(): Promise<void> {
  const mine = ++run;
  const current = () => mine === run;
  const [pause, linger, collect] = SPEED[data.settings.speed];
  render();
  try {
    while (current()) {
      if (ui.lingering) {
        await wait(linger);
        if (!current()) return;
        await collectTrick(collect);
        if (!current()) return;
        ui.lingering = false;
        render();
      }
      const s = data.state;
      if (!active(s)) break;
      if (s.turn === ME) {
        // the last card plays itself
        if (s.phase !== 'play' || s.hands[ME].length > 1) break;
        await wait(pause);
        if (!current()) return;
        perform({ t: 'play', card: s.hands[ME][0] });
        render();
        continue;
      }
      ui.thinking = true;
      render();
      const p = s.turn;
      const [decision] = await Promise.all([
        brain.decide(viewFor(s, p), s.bidding.awaiting, data.settings.level, data.memory[p]),
        wait(pause),
      ]);
      if (!current()) return;
      data.memory[p] = decision.memory;
      ui.thinking = false;
      perform(decision.action);
      render();
    }
  } catch (e) {
    if (!current()) return;
    log('FEHLER', e);
    ui.error = 'Die Computerspieler antworten gerade nicht.';
  }
  ui.thinking = false;
  render();
}

/** The three cards slide together and move to the pile of the player who won them. */
async function collectTrick(duration: number): Promise<void> {
  const cards = [...app.querySelectorAll<HTMLElement>('.trick .card')];
  const pile = app.querySelector(`.pile[data-p="${lastTrick(data.state!).winner}"]`)?.getBoundingClientRect();
  if (!cards.length || !pile || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const middle = app.querySelector('.trick')!.getBoundingClientRect();
  const to = (box: { left: number; top: number; width: number; height: number }, r: DOMRect) =>
    `${box.left + box.width / 2 - r.left - r.width / 2}px, ${box.top + box.height / 2 - r.top - r.height / 2}px`;
  for (const card of cards) {
    const r = card.getBoundingClientRect();
    card.animate(
      [
        { transform: 'none', rotate: getComputedStyle(card).rotate },
        { transform: `translate(${to(middle, r)}) scale(0.9)`, rotate: '0deg', offset: 0.35, easing: 'ease-in' },
        { transform: `translate(${to(pile, r)}) scale(0.18)`, rotate: '0deg' },
      ],
      { duration, easing: 'ease-out', fill: 'forwards' },
    );
  }
  await wait(duration);
}

function act(action: Action): void {
  const s = data.state;
  if (!active(s) || s.turn !== ME || ui.lingering) return;
  try {
    perform(action);
  } catch (e) {
    log('FEHLER', e);
    ui.error = e instanceof Error ? e.message : String(e);
    render();
    return;
  }
  void loop();
}

async function askHint(): Promise<void> {
  const s = data.state;
  if (!active(s) || s.turn !== ME || ui.lingering || ui.hintBusy) return;
  if (ui.hint) {
    ui.hint = null;
    render();
    return;
  }
  ui.hintBusy = true;
  render();
  try {
    const hint = await brain.hint(viewFor(s, ME));
    if (data.state === s) {
      ui.hint = hint;
      data.hints++;
      save(data);
      if (hint.t === 'declare') adopt(hint.games[0].choice, hint.games[0].discard);
      if (hint.t === 'skat' && s.phase === 'declare') adopt(hint.advice.choice, []);
    }
  } catch (e) {
    log('FEHLER Tipp', e);
    ui.error = 'Der Tipp konnte nicht berechnet werden.';
  }
  ui.hintBusy = false;
  render();
}

/** Preselect the recommended game; the player still has to confirm it. */
function adopt(choice: GameChoice, discard: Card[]): void {
  ui.plan = { ...nothingAnnounced, ...choice, hand: data.state!.hands[ME].length === 10 };
  ui.selected = [...discard];
}

function tapCard(card: Card): void {
  const s = data.state;
  if (ui.lingering) {
    skipWait?.();
    return;
  }
  if (!active(s) || s.turn !== ME) return;
  if (s.phase === 'declare' && s.hands[ME].length === 12) {
    if (ui.selected.includes(card)) ui.selected = ui.selected.filter((c) => c !== card);
    else ui.selected = [...ui.selected, card].slice(-2);
    render();
  } else if (s.phase === 'play' && legalPlays(s).includes(card)) {
    if (data.settings.confirm && ui.selected[0] !== card) {
      ui.selected = [card];
      render();
    } else act({ t: 'play', card });
  }
}

// ---------------------------------------------------------------------------
// Drawing the table

/** The latest complete trick. */
function lastTrick(s: GameState): { plays: Play[]; winner: Player; points: number } {
  const end = s.trace.length - (s.trace.length % 3);
  const plays = s.trace.slice(end - 3, end);
  const cards = plays.map((x) => x.c);
  return { plays, winner: plays[trickWinner(cards, s.contract!.game)].p, points: sumPoints(cards) };
}

function tricksOf(s: GameState, p: Player): number {
  let n = 0;
  for (let i = 0; i + 3 <= s.trace.length; i += 3) {
    const plays = s.trace.slice(i, i + 3);
    if (plays[trickWinner(plays.map((x) => x.c), s.contract!.game)].p === p) n++;
  }
  // the trick on the table is counted once it has been collected
  return ui.lingering && lastTrick(s).winner === p ? n - 1 : n;
}

/** Tricks a player has taken; also the place where collected cards fly to. */
function pileHtml(s: GameState, p: Player): string {
  if (!s.contract) return '';
  const n = tricksOf(s, p);
  return `<span class="pile${n ? '' : ' none'}" data-p="${p}" role="img" aria-label="${n === 1 ? '1 Stich' : `${n} Stiche`}"><i></i>${n}</span>`;
}

const button = (what: string, label: string, options: { arg?: string; main?: boolean; off?: boolean; pressed?: boolean } = {}) =>
  `<button data-do="${what}"${options.arg !== undefined ? ` data-arg="${options.arg}"` : ''}${options.main ? ' class="main"' : ''}${options.off ? ' disabled' : ''}${options.pressed !== undefined ? ` aria-pressed="${options.pressed}"` : ''}>${label}</button>`;

// an estimate never claims certainty
const chancePercent = (p: number) => Math.min(99, Math.max(1, Math.round(100 * p)));

function gameLabel(a: Pick<Announcement, 'game'> & Partial<Announcement>): string {
  const suit = 'DHSC'.indexOf(a.game);
  return `${suit >= 0 ? suitIcon(suit) : ''}<span>${contractName(a)}</span>`;
}

/** The game used for sorting my cards. */
function sortingGame(s: GameState): Contract | null {
  return s.contract?.game ?? (s.turn === ME && s.phase === 'declare' ? (ui.plan?.game ?? null) : null);
}

function seatHtml(p: Player): string {
  const s = data.state!;
  const roles = [];
  if (s.dealer === p) roles.push('Geber');
  if (next(s.dealer) === p && s.phase === 'bid') roles.push('Vorhand');
  if (s.declarer === p) roles.push('Alleinspieler');
  const open = s.contract?.ouvert && s.declarer === p && s.phase === 'play';
  const cards = open
    ? `<div class="open">${sortHand(s.hands[p], s.contract!.game).map((c) => `<span class="card" role="img" aria-label="${cardName(c)}">${cardSvg(c)}</span>`).join('')}</div>`
    : `<div class="backs" role="img" aria-label="${s.hands[p].length} Karten">${s.hands[p].map(() => '<i></i>').join('')}</div>`;
  const busy = ui.thinking && s.turn === p;
  const taking = ui.lingering && lastTrick(s).winner === p;
  return `<section class="seat p${p}${s.turn === p && active(s) && !ui.lingering ? ' turn' : ''}${taking ? ' taking' : ''}${s.declarer === p ? ' solo' : ''}">
    <div class="line"><div class="who"><b>${NAMES[p]}</b><small>${roles.join(' · ') || '&nbsp;'}</small></div>${pileHtml(s, p)}</div>${cards}
    <div class="bubble" aria-live="polite">${ui.said[p] || (busy ? '<em class="dots"><i></i><i></i><i></i></em>' : '')}</div></section>`;
}

function trickHtml(): string {
  const s = data.state!;
  if (s.phase !== 'play' && !ui.lingering) return '';
  const plays = ui.lingering ? lastTrick(s).plays : currentTrick(s);
  const winner = ui.lingering ? lastTrick(s).winner : -1;
  const age = performance.now() - ui.playedAt;
  return `<div class="trick${ui.lingering ? ' complete' : ''}">${plays
    .map((x, i) => {
      const flying = i === plays.length - 1 && age < FLY;
      return `<div class="card at${x.p}${x.p === winner ? ' winner' : ''}${flying ? ' new' : ''}"${flying ? ` style="animation-delay:-${age.toFixed(0)}ms"` : ''} role="img" aria-label="${NAMES[x.p]}: ${cardName(x.c)}">${cardSvg(x.c)}</div>`;
    })
    .join('')}</div>`;
}

/** What the recommended card means for the trick on the table. */
function trickOutlook(s: GameState, card: Card, chance: TrickChance): string {
  const solo = s.declarer === ME;
  if (chance.certain) {
    const plays = [...currentTrick(s), { p: ME, c: card }];
    const cards = plays.map((x) => x.c);
    const { p } = plays[trickWinner(cards, s.contract!.game)];
    const points = plays.length === 3 ? ` (${sumPoints(cards)} Augen)` : '';
    return p === ME ? `Der Stich gehört sicher dir${points}.` : `Der Stich geht sicher an ${NAMES[p]}${!solo && p !== s.declarer ? ', deinen Partner' : ''}${points}.`;
  }
  // only roughly known: steps of five
  const about = (x: number) => (x > 0.95 ? 'über 95 %' : x < 0.05 ? 'unter 5 %' : `etwa ${5 * Math.round(20 * x)} %`);
  if (s.contract!.game === 'N') {
    return solo ? `Gefahr, den Stich zu bekommen: ${about(chance.declarer)}.` : `Chance, dass ${NAMES[s.declarer]} den Stich nehmen muss: ${about(chance.declarer)}.`;
  }
  if (solo) return `Stichgewinnchance: ${about(chance.declarer)}.`;
  return `Stichgewinnchance mit ${NAMES[3 - s.declarer]}: ${about(1 - chance.declarer)}.`;
}

const gameChance = (p: number) => `Spielgewinnchance: ${p > 0.985 ? 'über 98' : p < 0.015 ? 'unter 2' : `etwa ${chancePercent(p)}`} %.`;

function hintHtml(): string {
  const h = ui.hint;
  if (!h) return '';
  let text = '';
  if (h.t === 'bid') {
    text = h.limit ? `Bis <b>${h.limit}</b> reizen. Am ehesten ein Spiel mit <b>${contractName(h.game)}</b>.` : 'Mit diesem Blatt besser <b>passen</b>.';
  } else if (h.t === 'skat') {
    text = h.advice.hand ? `<b>${contractName({ ...h.advice.choice, hand: true })}</b> spielen.` : 'Den <b>Skat aufnehmen</b>.';
  } else if (h.t === 'declare') {
    const [a, b] = h.games;
    text = `<b>${contractName(a.choice)}</b>, dazu ${a.discard.map(cardName).join(' und ')} drücken. Spielgewinnchance: etwa ${chancePercent(a.chance)} %. Zweite Wahl: ${contractName(b.choice)} mit ${chancePercent(b.chance)} %.`;
  } else {
    const [a, b] = h.cards;
    const twins = h.cards.filter((x) => x.value === a.value); // see equalise()
    const best = twins.map((x) => `<b>${cardName(x.move)}</b>`).join(' oder ') + (twins.length > 1 ? ' spielen, das ist gleichwertig.' : ' spielen.');
    const similar = h.cards.some((x) => x.value !== a.value && Math.abs(x.value - a.value) < EQUAL);
    if (!b) text = `<b>${cardName(a.move)}</b> ist die einzige erlaubte Karte.`;
    else if (similar && (a.chance > 0.985 || a.chance < 0.015)) text = `${best} Das Spiel ist praktisch entschieden, so hältst du deine Augen zusammen.`;
    else text = `${best}${similar ? ' Mit ≈ markierte Karten sind etwa gleich gut.' : ''}`;
    text += ` ${trickOutlook(data.state!, a.move, h.trick)} <span>${gameChance(a.chance)}</span>`;
  }
  return `<p class="advice" role="status">${text.replaceAll(' %', '&nbsp;%')}</p>`;
}

function bidPanel(s: GameState): string {
  const { awaiting, value, stage, bidder } = s.bidding;
  if (awaiting === 'hold') {
    return `<p>${NAMES[bidder]} reizt <b>${value}</b>. Hältst du mit?</p><div class="row">${button('pass', 'Passe')}${button('hold', `Ja, ${value}`, { main: true })}</div>`;
  }
  const text = stage === 2 ? 'Alle haben gepasst. Willst du für 18 spielen?' : `Du reizt gegen ${NAMES[s.bidding.holder]}.`;
  const offer = nextBid(value);
  return `<p>${text}</p><div class="row">${button('pass', 'Passe')}${offer ? button('bid', `${offer} sagen`, { main: true }) : ''}</div>`;
}

function declarePanel(s: GameState): string {
  const hand = s.hands[ME].length === 10;
  const plan = ui.plan;
  const games = (['C', 'S', 'H', 'D', 'G', 'N'] as Contract[]).map((g) => button('game', gameLabel({ game: g }), { arg: g, pressed: plan?.game === g }));
  const toggles: string[] = [];
  const toggle = (key: 'ouvert' | 'schneider' | 'schwarz', label: string) => toggles.push(button('toggle', label, { arg: key, pressed: !!plan?.[key] }));
  if (plan?.game === 'N') toggle('ouvert', 'Ouvert');
  else if (plan && hand) {
    toggle('schneider', 'Schneider angesagt');
    toggle('schwarz', 'Schwarz angesagt');
    toggle('ouvert', 'Ouvert');
  }
  let note = `Gereizt bis ${s.bidding.value}.`;
  let error: string | null = null;
  if (plan) {
    error = announcementError(plan, hand, s.bidding.value);
    if (error) note = error;
    else if (plan.game !== 'N') {
      const levels = matadors(s.hands[ME], plan.game).count + 1 + (hand ? 1 : 0) + [plan.schneider, plan.schwarz].filter(Boolean).length * 2 + (plan.ouvert ? 1 : 0);
      const value = levels * BASE[plan.game];
      note = `Spielwert ${hand ? 'nach deinen Karten ' : ''}${value}, gereizt bis ${s.bidding.value}.`;
      if (value < s.bidding.value) note += ' Achtung, überreizt: Das reicht nur mit Schneider oder Schwarz.';
    } else note = `Spielwert ${nullValue(hand, plan.ouvert)}, gereizt bis ${s.bidding.value}.`;
  }
  const missing = hand ? 0 : 2 - ui.selected.length;
  const title = hand ? 'Handspiel: Was spielst du?' : missing ? `Wähle noch ${missing === 1 ? 'eine Karte' : 'zwei Karten'} zum Drücken und dein Spiel.` : 'Gedrückt wird, was angehoben ist.';
  return `<p>${title}</p><div class="games">${games.join('')}</div>${toggles.length ? `<div class="row">${toggles.join('')}</div>` : ''}
    <p class="note">${note}</p><div class="row">${button('declare', plan ? `${contractName({ ...plan, hand })} spielen` : 'Spiel ansagen', { main: true, off: !plan || !!error || missing > 0 })}</div>`;
}

function resultPanel(s: GameState): string {
  const last = data.series.length >= SERIES;
  const nextButton = button('next', last ? 'Neue Serie beginnen' : 'Nächstes Spiel', { main: true });
  const reviewButton = button('review', 'Rückblick', { arg: '0' });
  if (s.phase === 'passed') return `<h2>Eingepasst</h2><p>Niemand wollte spielen.</p><div class="row">${reviewButton}${nextButton}</div>`;
  const r = s.result!;
  const a = s.contract!;
  const solo = s.declarer === ME;
  const title = solo ? (r.won ? 'Gewonnen!' : 'Leider verloren') : r.won ? `${NAMES[s.declarer]} gewinnt` : 'Gegenspiel gewonnen!';
  let sum: string;
  if (a.game === 'N') sum = `Spielwert ${r.value}`;
  else if (r.overbid) sum = `überreizt, gewertet mit ${r.value}`;
  else {
    const steps = [`${r.withTop ? 'mit' : 'ohne'} ${r.matadors}`, `Spiel ${r.matadors + 1}`];
    if (a.hand) steps.push('Hand');
    if (a.schneider) steps.push('Schneider angesagt');
    else if (r.schneider) steps.push('Schneider');
    if (a.schwarz) steps.push('Schwarz angesagt');
    else if (r.schwarz) steps.push('Schwarz');
    if (a.ouvert) steps.push('Ouvert');
    sum = `${steps.join(', ')}: ${r.multiplier} × ${BASE[a.game]} = ${r.value}`;
  }
  const points = a.game === 'N' ? (r.won ? 'Der Alleinspieler blieb ohne Stich.' : 'Der Alleinspieler musste einen Stich nehmen.') : `${r.declarerPoints} zu ${120 - r.declarerPoints} Augen`;
  return `<h2>${title}</h2><p><b>${contractName(a)}</b> von ${solo ? 'dir' : NAMES[s.declarer]}. ${points}</p><p class="note">${sum}</p>
    <div class="scores">${NAMES.map((n, p) => `<span>${n} <b>${signed(r.scores[p])}</b></span>`).join('')}</div>
    <div class="skat"><span>Skat</span>${s.skat.map((c) => `<span class="card" role="img" aria-label="${cardName(c)}">${cardSvg(c)}</span>`).join('')}</div>
    <div class="row">${button('list', 'Liste')}${reviewButton}${nextButton}</div>`;
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n).replace('-', '−'));

function panelHtml(): string {
  const s = data.state!;
  if (ui.error) return `<div class="panel"><p>${ui.error}</p><div class="row">${button('log', 'Fehlerprotokoll sichern')}${button('retry', 'Noch einmal versuchen', { main: true })}</div></div>`;
  if (ui.lingering) return '';
  if (!active(s)) return `<div class="panel result">${resultPanel(s)}</div>`;
  if (s.turn !== ME || s.phase === 'play') return '';
  let inner = '';
  if (s.phase === 'bid') inner = bidPanel(s);
  else if (s.phase === 'skat') {
    inner = `<p>Du spielst bei <b>${s.bidding.value}</b>.</p><div class="row">${button('hand', 'Hand spielen')}${button('pickup', 'Skat aufnehmen', { main: true })}</div>`;
  } else inner = declarePanel(s);
  return `<div class="panel">${inner}${hintHtml()}</div>`;
}

function statusHtml(): string {
  const s = data.state!;
  if (ui.loaded < 1 && !ui.error) return `<div class="loading" role="status">Computerspieler werden geladen <progress max="1" value="${ui.loaded}"></progress></div>`;
  if (ui.lingering) {
    const { winner, points } = lastTrick(s);
    return `<p class="taken" role="status">${winner === ME ? 'Dein Stich' : `Stich für ${NAMES[winner]}`}<small>${points} Augen</small></p>`;
  }
  if (s.phase !== 'play') return '';
  if (ui.hint) return hintHtml();
  if (s.turn === ME) return `<p class="yours">Du bist dran</p>`;
  return '';
}

function handHtml(): string {
  const s = data.state!;
  const cards = sortHand(s.hands[ME], sortingGame(s));
  const playing = s.phase === 'play' && s.turn === ME && !ui.lingering;
  const discarding = s.phase === 'declare' && s.turn === ME && cards.length === 12;
  const legal = playing ? legalPlays(s) : cards;
  const rated = ui.hint?.t === 'play' ? ui.hint.cards : [];
  return `<div class="hand" style="--n:${cards.length}">${cards
    .map((c) => {
      const own = rated.length > 1 ? rated.find((r) => r.move === c) : undefined;
      const cost = own ? Math.abs(own.value - rated[0].value) : 0;
      let mark = '';
      if (own && own.value === rated[0].value) mark = '<span class="cost top" title="beste Karte">★</span>';
      else if (own && cost < EQUAL) mark = '<span class="cost" title="etwa gleich gut">≈</span>';
      else if (own) mark = `<span class="cost" title="kostet im Schnitt ${Math.round(cost)} Punkte">−${Math.round(cost)}</span>`;
      const classes = ['card', legal.includes(c) ? '' : 'blocked', ui.selected.includes(c) ? 'up' : '', rated[0]?.move === c ? 'best' : ''];
      return `<button class="${classes.filter(Boolean).join(' ')}" data-do="card" data-arg="${c}" aria-label="${cardName(c)}"${discarding ? ` aria-pressed="${ui.selected.includes(c)}"` : ''}${(playing && legal.includes(c)) || discarding || ui.lingering ? '' : ' aria-disabled="true"'}>${cardSvg(c)}${mark}</button>`;
    })
    .join('')}</div>`;
}

function render(): void {
  const s = data.state;
  if (!s) return;
  const focused = document.activeElement instanceof HTMLElement && app.contains(document.activeElement) ? document.activeElement.dataset : null;
  const totals = [0, 1, 2].map((p) => data.series.reduce((sum, e) => sum + e.scores[p], 0));
  const number = data.series.length + (active(s) ? 1 : 0);
  const canHint = active(s) && s.turn === ME && !ui.lingering && ui.loaded >= 1;
  const mine = s.declarer === ME ? 'Alleinspieler' : s.dealer === ME ? 'Geber' : next(s.dealer) === ME && s.phase === 'bid' ? 'Vorhand' : '';
  app.innerHTML = `
    <header><button data-do="menu" aria-label="Menü" class="icon"><svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg></button>
      <span class="series">Spiel ${number}<small> von ${SERIES}</small><small class="build">${__VERSION__.split(' (')[0]}</small></span>
      ${s.contract ? `<strong class="contract">${gameLabel(s.contract)}<small>${s.declarer === ME ? 'du' : NAMES[s.declarer]}, gereizt ${s.bidding.value}</small></strong>` : `<strong class="contract">${s.phase === 'bid' ? (s.bidding.value ? `Reizen: ${s.bidding.value}` : 'Reizen') : ''}</strong>`}
      <button class="totals" data-do="list" aria-label="Liste öffnen">${NAMES.map((n, p) => `<span><small>${n}</small> ${totals[p]}</span>`).join('')}</button></header>
    <main>${seatHtml(1)}${seatHtml(2)}<div class="centre">${trickHtml()}${panelHtml()}</div></main>
    <div class="tools${ui.lingering && lastTrick(s).winner === ME ? ' taking' : ''}"><span class="me">${mine ? `<b>${mine}</b>` : ''}${pileHtml(s, ME)}${ui.said[ME] ? `<span class="bubble">${ui.said[ME]}</span>` : ''}</span><div class="status">${statusHtml()}</div>
      ${button('last', 'Letzter Stich', { off: s.phase !== 'play' || s.trace.length < 3 })}
      ${button('hint', ui.hintBusy ? 'Rechnet …' : 'Tipp', { off: !canHint || ui.hintBusy, pressed: !!ui.hint, main: true })}</div>
    ${handHtml()}`;
  document.documentElement.dataset.colours = data.settings.fourColours ? '4' : '2';
  if (focused?.do) app.querySelector<HTMLElement>(`[data-do="${focused.do}"]${focused.arg !== undefined ? `[data-arg="${focused.arg}"]` : ''}`)?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------------------
// Dialogs

function listHtml(): string {
  const sums = [0, 0, 0];
  const rows = data.series.map((e, i) => {
    e.scores.forEach((x, p) => (sums[p] += x));
    const who = e.declarer < 0 ? '' : `${NAMES[e.declarer]}: `;
    return `<tr><td>${i + 1}</td><td>${who}${e.title}${e.declarer < 0 ? '' : e.won ? ', gewonnen' : ', verloren'}</td>${sums.map((x, p) => `<td${e.scores[p] ? ' class="changed"' : ''}>${x}</td>`).join('')}</tr>`;
  });
  return `<p>Eine Serie hat ${SERIES} Spiele. Gewertet wird nach Seeger-Fabian wie im Turnier: gewonnen Spielwert + 50, verloren doppelter Spielwert und −50, dazu 40 für jeden Gegenspieler.</p>
    <table><thead><tr><th>Nr.</th><th>Spiel</th>${NAMES.map((n) => `<th>${n}</th>`).join('')}</tr></thead><tbody>${rows.join('') || '<tr><td colspan="5">Noch kein Spiel beendet.</td></tr>'}</tbody></table>
    <div class="actions"><button data-do="new-series" class="danger">Neue Serie beginnen</button></div>`;
}

function settingsHtml(): string {
  const set = data.settings;
  const segment = (key: keyof Settings, label: string, options: [string, string][], note = '') =>
    `<fieldset><legend>${label}</legend><div class="segments">${options
      .map(([v, name]) => `<button data-do="set" data-arg="${key}:${v}" aria-pressed="${String(set[key]) === v}">${name}</button>`)
      .join('')}</div>${note ? `<small>${note}</small>` : ''}</fieldset>`;
  return (
    segment('level', 'Spielstärke der Computer', Object.entries(LEVEL_NAMES), {
      leicht: 'Reizt unsicher und spielt oft nicht die beste Karte.',
      mittel: 'Spielt ordentlich, macht aber kleine Fehler.',
      schwer: 'SkatZero ohne Einschränkung. Sehr stark.',
    }[set.level]) +
    segment('speed', 'Tempo', [['langsam', 'Langsam'], ['normal', 'Normal'], ['schnell', 'Schnell']]) +
    segment('confirm', 'Karte ausspielen', [['false', 'Einmal tippen'], ['true', 'Zweimal tippen']], 'Zweimal tippen schützt vor Versehen: Der erste Tipp hebt die Karte nur an.') +
    segment('fourColours', 'Kartenfarben', [['false', 'Schwarz und Rot'], ['true', 'Vierfarbig']], 'Vierfarbig wie beim Turnierblatt: Pik grün, Karo orange.')
  );
}

const HELP = `<p>Du spielst mit französischem Blatt nach den Turnierregeln der Internationalen Skatordnung gegen Frieda und Emil. Die Computer sehen nur ihre eigenen Karten.</p>
  <h3>Bedienung</h3><ul><li><b>Tipp</b> zeigt in jeder Lage den besten Zug. Beim Ausspielen trägt die beste Karte einen Stern, etwa gleich gute ein ≈. Bei den anderen steht, wie viele Punkte (Seeger-Fabian) sie im Schnitt kosten. Die Stichgewinnchance gilt für den Stich auf dem Tisch, die Spielgewinnchance für das ganze Spiel. Beide sind geschätzt.</li>
  <li>Nach einem Stich kannst du auf den Tisch tippen, um sofort weiterzuspielen.</li><li><b>Rückblick</b> nach dem Spiel zeigt alle Karten offen und jeden Stich noch einmal, Karte für Karte.</li><li>Am PC: <kbd>T</kbd> Tipp, <kbd>L</kbd> letzter Stich, Karten mit <kbd>Tab</kbd> und <kbd>Enter</kbd>, im Rückblick <kbd>←</kbd> und <kbd>→</kbd>.</li>
  <li>Der Spielstand wird nach jeder Karte gespeichert.</li></ul>
  <h3>Wenn etwas nicht stimmt</h3><p>Das Fehlerprotokoll enthält die letzten Spielzüge und Fehler. Es bleibt auf diesem Gerät, bis du es sicherst und weitergibst.</p><div class="actions"><button data-do="log">Fehlerprotokoll sichern</button></div>
  <h3>Über</h3><p>Die Computerspieler nutzen <a href="https://github.com/Jimboom7/SkatZero" target="_blank" rel="noopener">SkatZero</a> (MIT-Lizenz). ${__VERSION__}.</p>`;

function openModal(which: typeof ui.modal): void {
  ui.modal = which;
  const s = data.state!;
  let title = '';
  let body = '';
  if (which === 'menu') {
    title = 'Skat';
    body = `<nav>${button('settings', 'Einstellungen')}${button('stats', 'Statistik', { arg: ui.statsFilter })}${button('list', 'Liste')}${button('help', 'Hilfe')}</nav><p class="version">${__VERSION__}</p>`;
  } else if (which === 'list') [title, body] = ['Liste', listHtml()];
  else if (which === 'stats') [title, body] = ['Statistik', statsHtml(data.history, ui.statsFilter)];
  else if (which === 'settings') [title, body] = ['Einstellungen', settingsHtml()];
  else if (which === 'help') [title, body] = ['Hilfe', HELP];
  else if (which === 'review') [title, body] = [reviewTitle(s, NAMES), reviewHtml(s, ui.reviewAt, NAMES)];
  else if (which === 'last') {
    const { plays: trick, winner, points } = lastTrick(s);
    title = 'Letzter Stich';
    body = `<div class="lasttrick">${trick.map((x) => `<figure><span class="card${x.p === winner ? ' winner' : ''}" role="img" aria-label="${cardName(x.c)}">${cardSvg(x.c)}</span><figcaption>${NAMES[x.p]}</figcaption></figure>`).join('')}</div><p>${winner === ME ? 'Dein Stich' : `Stich für ${NAMES[winner]}`}, ${points} Augen.</p>`;
  }
  dialog.className = which;
  dialog.innerHTML = `<div class="head"><h2>${title}</h2><button data-do="close" class="icon" aria-label="Schließen"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div><div class="body">${body}</div>`;
  if (!dialog.open) dialog.showModal();
  const chart = dialog.querySelector<HTMLElement>('#chart');
  if (chart) drawChart(chart, data.history, ui.statsFilter);
}

/** Show position `at` of the finished deal. */
function showReview(at: number): void {
  const s = data.state;
  if (!s || active(s) || at < 0 || at >= reviewSteps(s).length) return;
  const label = dialog.open && dialog.contains(document.activeElement) ? document.activeElement!.textContent : null;
  ui.reviewAt = at;
  openModal('review');
  // the buttons were redrawn: keep the focus on the one just used
  [...dialog.querySelectorAll<HTMLElement>('.steps button:enabled')].find((b) => b.textContent === label)?.focus({ preventScroll: true });
}

function changeSetting(arg: string): void {
  const [key, value] = arg.split(':');
  Object.assign(data.settings, { [key]: value === 'true' ? true : value === 'false' ? false : value });
  if (key === 'level') data.memory = [{}, {}, {}];
  save(data);
  render();
  openModal('settings');
  if (key === 'speed' || key === 'level') void loop();
}

const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');

function command(what: string, arg: string): void {
  const s = data.state!;
  switch (what) {
    case 'card':
      return tapCard(Number(arg));
    case 'bid':
    case 'hold':
    case 'pass':
    case 'hand':
    case 'pickup':
      return act({ t: what });
    case 'game':
      ui.plan = { ...nothingAnnounced, game: arg as Contract, hand: s.hands[ME].length === 10 };
      return render();
    case 'toggle': {
      const plan = ui.plan!;
      const key = arg as 'ouvert' | 'schneider' | 'schwarz';
      plan[key] = !plan[key];
      if (plan.game !== 'N') {
        // each level includes the ones below it
        const order = ['schneider', 'schwarz', 'ouvert'] as const;
        const at = order.indexOf(key);
        order.forEach((k, i) => {
          if (plan[key] ? i < at : i > at) plan[k] = plan[key];
        });
      }
      return render();
    }
    case 'declare':
      if (ui.plan) act({ t: 'declare', contract: ui.plan, discard: s.hands[ME].length === 12 ? ui.selected : undefined });
      return;
    case 'next':
      return startDeal();
    case 'retry':
      ui.error = '';
      return void loop();
    case 'hint':
      return void askHint();
    case 'stats':
      ui.statsFilter = arg || 'alle';
      return openModal('stats');
    case 'menu':
    case 'list':
    case 'settings':
    case 'help':
    case 'last':
      return openModal(what);
    case 'review':
      return showReview(Number(arg));
    case 'set':
      return changeSetting(arg);
    case 'close':
      return dialog.close();
    case 'log':
      return download(`skat-protokoll-${stamp()}.txt`, logText({ state: data.state, settings: data.settings }));
    case 'export-stats':
      return download(`skat-statistik-${stamp()}.csv`, statsCsv(data.history));
    case 'reset-stats':
      if (!confirm('Die gesamte Statistik löschen?')) return;
      data.history = [];
      save(data);
      return openModal('stats');
    case 'new-series':
      if (!confirm('Die Liste löschen und mit Spiel 1 neu beginnen?')) return;
      data.series = [];
      dialog.close();
      return startDeal();
  }
}

document.addEventListener('click', (e) => {
  const target = e.target as Element;
  const hit = target.closest<HTMLElement>('button[data-do], tr[data-do]');
  if (hit) return command(hit.dataset.do!, hit.dataset.arg ?? '');
  if (target === dialog) dialog.close();
  else if (ui.lingering && target.closest('main')) skipWait?.();
});

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (dialog.open && ui.modal === 'review' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
    e.preventDefault();
    return showReview(ui.reviewAt + (e.key === 'ArrowRight' ? 1 : -1));
  }
  if (dialog.open) return;
  if (e.key === 't') void askHint();
  if (e.key === 'l' && data.state?.phase === 'play' && data.state.trace.length >= 3) openModal('last');
});

let resizeTimer = 0;
addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = window.setTimeout(() => {
    const chart = dialog.open && dialog.querySelector<HTMLElement>('#chart');
    if (chart) drawChart(chart, data.history, ui.statsFilter);
  }, 150);
});

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // the very first installation also changes the controller, but is no update
  if (navigator.serviceWorker.controller) navigator.serviceWorker.addEventListener('controllerchange', () => (updated = true));
  navigator.serviceWorker.register('./sw.js').catch((e) => log('Offline-Modus nicht verfügbar', e));
}

/** Did this page load because startDeal() switched to a new version? */
function fromUpdate(): boolean {
  const flag = sessionStorage.getItem('skat.update');
  sessionStorage.removeItem('skat.update');
  return flag !== null;
}

log('Start', __VERSION__);
if (data.state && (active(data.state) || !fromUpdate())) {
  void brain.ready().catch(() => {}); // loop() reports the error
  void loop();
} else startDeal();
// load even when the human bids first
brain.ready().catch((e) => {
  log('FEHLER Laden', e);
  ui.error = 'Die Computerspieler konnten nicht geladen werden. Ist das Internet erreichbar?';
  render();
});
