// The table: shows the state, takes the human player's actions and lets the computers play.

import './style.css';
import { Brain } from './ai/client.ts';
import type { GameChoice } from './ai/skatzero.ts';
import type { Hint } from './ai/worker.ts';
import { type Card, type Contract, matadors, sortHand, sumPoints, trickWinner } from './engine/cards.ts';
import {
  type Action, type Announcement, announcementError, apply, BASE, currentTrick, type GameState, legalPlays, newDeal, next, nextBid, nullValue,
  type Player, viewFor,
} from './engine/game.ts';
import { download, log, logText, watchErrors } from './log.ts';
import { load, save, SERIES, type Settings } from './store.ts';
import { cardName, cardSvg, contractName, suitIcon, symbols } from './ui/cards.ts';
import { drawChart, LEVEL_NAMES, statsCsv, statsHtml } from './ui/stats.ts';

const ME: Player = 0;
const NAMES = ['Du', 'Frieda', 'Emil'];
const SPEED = { langsam: [1100, 2400], normal: [650, 1500], schnell: [250, 800] };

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
  error: '',
  loaded: 0,
  modal: '' as '' | 'menu' | 'list' | 'stats' | 'settings' | 'help' | 'last',
  statsFilter: 'alle',
};

const app = document.querySelector<HTMLElement>('#app')!;
document.body.insertAdjacentHTML('afterbegin', symbols);
const dialog = document.querySelector<HTMLDialogElement>('dialog')!;

const brain = new Brain((share) => {
  ui.loaded = share;
  render();
});

// ---------------------------------------------------------------------------
// Course of the game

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
  if (action.t === 'play') ui.said = ['', '', ''];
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
  const [pause, linger] = SPEED[data.settings.speed];
  render();
  try {
    while (current()) {
      if (ui.lingering) {
        await wait(linger);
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
  return `<section class="seat p${p}${s.turn === p && active(s) ? ' turn' : ''}${s.declarer === p ? ' solo' : ''}">
    <div class="who"><b>${NAMES[p]}</b><small>${roles.join(' · ') || '&nbsp;'}</small></div>${cards}
    <div class="bubble" aria-live="polite">${ui.said[p] || (busy ? '<em class="dots"><i></i><i></i><i></i></em>' : '')}</div></section>`;
}

function trickHtml(): string {
  const s = data.state!;
  if (s.phase !== 'play' && !ui.lingering) return '';
  const plays = ui.lingering ? s.trace.slice(-3) : currentTrick(s);
  const winner = ui.lingering ? plays[trickWinner(plays.map((x) => x.c), s.contract!.game)].p : -1;
  return `<div class="trick">${plays
    .map((x, i) => `<div class="card at${x.p}${x.p === winner ? ' winner' : ''}${i === plays.length - 1 ? ' new' : ''}" role="img" aria-label="${NAMES[x.p]}: ${cardName(x.c)}">${cardSvg(x.c)}</div>`)
    .join('')}</div>`;
}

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
    text = `<b>${contractName(a.choice)}</b>, dazu ${a.discard.map(cardName).join(' und ')} drücken. Gewinnchance etwa ${chancePercent(a.chance)} %. Zweite Wahl: ${contractName(b.choice)} mit ${chancePercent(b.chance)} %.`;
  } else {
    const [a, b] = h.cards;
    text = `<b>${cardName(a.move)}</b> spielen.`;
    if (!b) text = `<b>${cardName(a.move)}</b> ist die einzige erlaubte Karte.`;
    else if (Math.abs(a.value - b.value) < 1) text = `<b>${cardName(a.move)}</b> oder <b>${cardName(b.move)}</b>, beide sind etwa gleich gut.`;
    text += ` Gewinnchance etwa ${chancePercent(a.chance)} %.`;
  }
  return `<p class="advice" role="status">${text}</p>`;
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
  if (s.phase === 'passed') return `<h2>Eingepasst</h2><p>Niemand wollte spielen.</p><div class="row">${nextButton}</div>`;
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
    <div class="row">${button('list', 'Liste')}${nextButton}</div>`;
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
  if (s.phase !== 'play' || ui.lingering) return '';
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
      const chance = rated.find((r) => r.move === c);
      const classes = ['card', legal.includes(c) ? '' : 'blocked', ui.selected.includes(c) ? 'up' : '', rated[0]?.move === c ? 'best' : ''];
      return `<button class="${classes.filter(Boolean).join(' ')}" data-do="card" data-arg="${c}" aria-label="${cardName(c)}"${discarding ? ` aria-pressed="${ui.selected.includes(c)}"` : ''}${(playing && legal.includes(c)) || discarding || ui.lingering ? '' : ' aria-disabled="true"'}>${cardSvg(c)}${chance ? `<span class="chance">${chancePercent(chance.chance)} %</span>` : ''}</button>`;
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
  const points = s.phase === 'play' && s.contract!.game !== 'N' ? `<span>Stiche: Alleinspieler ${s.tricks[0]}, Gegner ${s.tricks[1]}</span>` : '';
  app.innerHTML = `
    <header><button data-do="menu" aria-label="Menü" class="icon"><svg viewBox="0 0 24 24"><path d="M4 6h16M4 12h16M4 18h16"/></svg></button>
      <span class="series">Spiel ${number}<small> von ${SERIES}</small></span>
      ${s.contract ? `<strong class="contract">${gameLabel(s.contract)}<small>${s.declarer === ME ? 'du' : NAMES[s.declarer]}, gereizt ${s.bidding.value}</small></strong>` : `<strong class="contract">${s.phase === 'bid' ? (s.bidding.value ? `Reizen: ${s.bidding.value}` : 'Reizen') : ''}</strong>`}
      <button class="totals" data-do="list" aria-label="Liste öffnen">${NAMES.map((n, p) => `<span><small>${n}</small> ${totals[p]}</span>`).join('')}</button></header>
    <main>${seatHtml(1)}${seatHtml(2)}<div class="centre">${trickHtml()}${panelHtml()}</div></main>
    <div class="tools"><span class="me">${mine ? `<b>${mine}</b>` : ''}${ui.said[ME] ? `<span class="bubble">${ui.said[ME]}</span>` : ''}${points}</span><div class="status">${statusHtml()}</div>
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
  <h3>Bedienung</h3><ul><li><b>Tipp</b> zeigt in jeder Lage den besten Zug. Beim Ausspielen steht auf jeder Karte die geschätzte Gewinnchance deiner Seite.</li>
  <li>Nach einem Stich kannst du auf den Tisch tippen, um sofort weiterzuspielen.</li><li>Am PC: <kbd>T</kbd> Tipp, <kbd>L</kbd> letzter Stich, Karten mit <kbd>Tab</kbd> und <kbd>Enter</kbd>.</li>
  <li>Der Spielstand wird nach jeder Karte gespeichert.</li></ul>
  <h3>Wenn etwas nicht stimmt</h3><p>Das Fehlerprotokoll enthält die letzten Spielzüge und Fehler. Es bleibt auf diesem Gerät, bis du es sicherst und weitergibst.</p><div class="actions"><button data-do="log">Fehlerprotokoll sichern</button></div>
  <h3>Über</h3><p>Die Computerspieler nutzen <a href="https://github.com/Jimboom7/SkatZero" target="_blank" rel="noopener">SkatZero</a> (MIT-Lizenz). Version ${__VERSION__}.</p>`;

function openModal(which: typeof ui.modal): void {
  ui.modal = which;
  const s = data.state!;
  let title = '';
  let body = '';
  if (which === 'menu') {
    title = 'Skat';
    body = `<nav>${button('settings', 'Einstellungen')}${button('stats', 'Statistik', { arg: ui.statsFilter })}${button('list', 'Liste')}${button('help', 'Hilfe')}</nav>`;
  } else if (which === 'list') [title, body] = ['Liste', listHtml()];
  else if (which === 'stats') [title, body] = ['Statistik', statsHtml(data.history, ui.statsFilter)];
  else if (which === 'settings') [title, body] = ['Einstellungen', settingsHtml()];
  else if (which === 'help') [title, body] = ['Hilfe', HELP];
  else if (which === 'last') {
    const end = s.trace.length - (s.trace.length % 3);
    const trick = s.trace.slice(end - 3, end);
    const winner = trick[trickWinner(trick.map((x) => x.c), s.contract!.game)].p;
    title = 'Letzter Stich';
    body = `<div class="lasttrick">${trick.map((x) => `<figure><span class="card${x.p === winner ? ' winner' : ''}" role="img" aria-label="${cardName(x.c)}">${cardSvg(x.c)}</span><figcaption>${NAMES[x.p]}</figcaption></figure>`).join('')}</div><p>${winner === ME ? 'Dein Stich' : `Stich für ${NAMES[winner]}`}, ${sumPoints(trick.map((x) => x.c))} Augen.</p>`;
  }
  dialog.className = which;
  dialog.innerHTML = `<div class="head"><h2>${title}</h2><button data-do="close" class="icon" aria-label="Schließen"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div><div class="body">${body}</div>`;
  if (!dialog.open) dialog.showModal();
  const chart = dialog.querySelector<HTMLElement>('#chart');
  if (chart) drawChart(chart, data.history, ui.statsFilter);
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
  const hit = target.closest<HTMLButtonElement>('button[data-do]');
  if (hit) return command(hit.dataset.do!, hit.dataset.arg ?? '');
  if (target === dialog) dialog.close();
  else if (ui.lingering && target.closest('main')) skipWait?.();
});

document.addEventListener('keydown', (e) => {
  if (dialog.open || e.ctrlKey || e.metaKey || e.altKey) return;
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
  navigator.serviceWorker.register('./sw.js').catch((e) => log('Offline-Modus nicht verfügbar', e));
}

log('Start', __VERSION__);
if (data.state) {
  void brain.ready().catch(() => {}); // loop() reports the error
  void loop();
} else startDeal();
// load even when the human bids first
brain.ready().catch((e) => {
  log('FEHLER Laden', e);
  ui.error = 'Die Computerspieler konnten nicht geladen werden. Ist das Internet erreichbar?';
  render();
});
