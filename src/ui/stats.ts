// Long-term statistics of the human player.

import type { Contract } from '../engine/cards.ts';
import type { Played } from '../store.ts';
import { GAME_NAMES } from './cards.ts';

const percent = (part: number, whole: number) => (whole ? `${Math.round((100 * part) / whole)} %` : '–');
const signed = (n: number) => (n > 0 ? `+${n}` : String(n).replace('-', '−'));

export const LEVEL_NAMES = { leicht: 'Leicht', mittel: 'Mittel', schwer: 'Schwer' };

export function statsHtml(all: Played[], filter: string): string {
  const rows = filter === 'alle' ? all : all.filter((x) => x.level === filter);
  const solo = rows.filter((x) => x.role === 'solo');
  const defence = rows.filter((x) => x.role === 'defender');
  const won = (x: Played[]) => x.filter((r) => r.won).length;
  const total = rows.reduce((s, r) => s + r.score, 0);
  const tiles: [string, string, string][] = [
    ['Spiele', String(rows.length), `${rows.filter((x) => x.role === 'passed').length} eingepasst`],
    ['Alleinspiele gewonnen', percent(won(solo), solo.length), `${won(solo)} von ${solo.length}`],
    ['Gegenspiele gewonnen', percent(won(defence), defence.length), `${won(defence)} von ${defence.length}`],
    ['Alleinspieler', percent(solo.length, rows.length), 'Anteil aller Spiele'],
    ['Punkte je 36 Spiele', rows.length ? signed(Math.round((36 * total) / rows.length)) : '–', 'nach Seeger-Fabian'],
    ['Tipps benutzt', String(rows.reduce((s, r) => s + r.hints, 0)), `in ${rows.filter((r) => r.hints).length} Spielen`],
  ];
  const filters = [['alle', 'Alle Stufen'], ...Object.entries(LEVEL_NAMES)];
  const byGame = (Object.keys(GAME_NAMES) as Contract[]).map((g) => {
    const x = solo.filter((r) => r.game === g);
    const score = x.reduce((s, r) => s + r.score, 0);
    const share = x.length ? (100 * won(x)) / x.length : 0;
    return `<tr><th scope="row">${GAME_NAMES[g]}</th><td>${x.length}</td><td class="meter"><i style="width:${share}%"></i></td><td>${percent(won(x), x.length)}</td><td>${x.length ? signed(Math.round(score / x.length)) : '–'}</td></tr>`;
  });
  return `
    <div class="segments" role="group" aria-label="Spielstärke">${filters
      .map(([k, name]) => `<button data-do="stats" data-arg="${k}" aria-pressed="${k === filter}">${name}</button>`)
      .join('')}</div>
    <dl class="tiles">${tiles.map(([a, b, c]) => `<div><dt>${a}</dt><dd>${b}</dd><small>${c}</small></div>`).join('')}</dl>
    <h3>Punkteverlauf</h3>
    ${rows.length > 1 ? '<div class="chart" id="chart"></div>' : '<p>Der Verlauf erscheint nach zwei Spielen.</p>'}
    <h3>Alleinspiele nach Spielart</h3>
    <table><thead><tr><th>Spiel</th><th>Anzahl</th><th colspan="2">gewonnen</th><th>Ø Punkte</th></tr></thead><tbody>${byGame.join('')}</tbody></table>
    <div class="actions"><button data-do="export-stats">Als CSV sichern</button><button data-do="reset-stats" class="danger">Statistik löschen</button></div>`;
}

/** Cumulative score as a line with a crosshair; hover, touch or arrow keys read single values. */
export function drawChart(host: HTMLElement, all: Played[], filter: string): void {
  const rows = filter === 'alle' ? all : all.filter((x) => x.level === filter);
  const sums: number[] = [0];
  for (const r of rows) sums.push(sums[sums.length - 1] + r.score);
  const width = Math.max(260, host.clientWidth);
  const height = 190;
  const left = 52, right = 14, top = 12, bottom = 26;
  const low = Math.min(0, ...sums);
  const high = Math.max(0, ...sums);
  const rough = Math.max(1, (high - low) / 3);
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(10, [1, 2, 5, 10].map((m) => m * power).find((m) => m >= rough)!);
  const y0 = Math.floor(low / step) * step;
  const y1 = Math.max(y0 + step, Math.ceil(high / step) * step);
  const x = (i: number) => left + ((width - left - right) * i) / (sums.length - 1);
  const y = (v: number) => top + ((height - top - bottom) * (y1 - v)) / (y1 - y0);
  let grid = '';
  for (let v = y0; v <= y1; v += step) {
    grid += `<line class="${v === 0 ? 'zero' : 'grid'}" x1="${left}" x2="${width - right}" y1="${y(v)}" y2="${y(v)}"/><text x="${left - 8}" y="${y(v) + 4}" text-anchor="end">${v.toLocaleString('de-DE')}</text>`;
  }
  // long histories: at most one point per pixel
  const every = Math.ceil(sums.length / width);
  const points = sums.map((v, i) => [i, v]).filter(([i]) => i % every === 0 || i === sums.length - 1);
  host.innerHTML = `<svg width="${width}" height="${height}" tabindex="0" role="img" aria-label="Punktesumme nach ${rows.length} Spielen: ${sums[sums.length - 1]}">${grid}
    <text x="${left}" y="${height - 6}">0</text><text x="${width - right}" y="${height - 6}" text-anchor="end">${rows.length} Spiele</text>
    <path d="M${points.map(([i, v]) => `${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('L')}"/>
    <g class="cross" hidden><line y1="${top}" y2="${height - bottom}"/><circle r="5"/></g></svg><output></output>`;
  const svg = host.querySelector('svg')!;
  const cross = host.querySelector<SVGGElement>('.cross')!;
  const out = host.querySelector('output')!;
  let at = sums.length - 1;
  const show = (i: number) => {
    at = Math.min(sums.length - 1, Math.max(0, i));
    cross.removeAttribute('hidden');
    cross.setAttribute('transform', `translate(${x(at)} 0)`);
    cross.querySelector('circle')!.setAttribute('cy', String(y(sums[at])));
    out.textContent = at ? `Nach Spiel ${at}: ${signed(sums[at])} (${signed(rows[at - 1].score)})` : 'Beginn: 0';
  };
  svg.onpointermove = svg.onpointerdown = (e) => show(Math.round(((e.offsetX - left) / (width - left - right)) * (sums.length - 1)));
  svg.onkeydown = (e) => {
    if (e.key === 'ArrowLeft') show(at - 1);
    else if (e.key === 'ArrowRight') show(at + 1);
  };
}

export const statsCsv = (all: Played[]): string =>
  ['zeit;stufe;rolle;spiel;gewonnen;punkte;tipps', ...all.map((r) => [new Date(r.at).toISOString(), r.level, r.role, r.game ? GAME_NAMES[r.game] : '', r.won ? 1 : 0, r.score, r.hints].join(';'))].join('\n');
