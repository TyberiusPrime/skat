// Event log kept on the device, so that a crash can be investigated afterwards.

const KEY = 'skat.log';
const LIMIT = 400;

let lines: string[] = [];
try {
  lines = JSON.parse(localStorage.getItem(KEY) ?? '[]');
  if (!Array.isArray(lines)) lines = [];
} catch {
  /* unreadable log: start over */
}

export function log(kind: string, detail: unknown = ''): void {
  const text = detail instanceof Error ? (detail.stack ?? String(detail)) : typeof detail === 'string' ? detail : JSON.stringify(detail);
  lines.push(`${new Date().toISOString()} ${kind} ${text}`.slice(0, 2000));
  if (lines.length > LIMIT) lines = lines.slice(-LIMIT);
  try {
    localStorage.setItem(KEY, JSON.stringify(lines));
  } catch {
    /* storage full or blocked: the log stays in memory */
  }
}

export const logText = (extra: unknown): string =>
  [`Skat ${__VERSION__}`, navigator.userAgent, `${innerWidth}x${innerHeight}`, '', ...lines, '', JSON.stringify(extra)].join('\n');

export function watchErrors(): void {
  addEventListener('error', (e) => log('FEHLER', e.error ?? e.message));
  addEventListener('unhandledrejection', (e) => log('FEHLER', e.reason));
}

export function download(name: string, text: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}
