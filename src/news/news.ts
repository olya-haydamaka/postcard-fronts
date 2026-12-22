import type { Lang } from '../i18n';
import notes from './notes.json' with { type: 'json' };

/** What a version brought to the people who use the tool: a title and a few sentences, in every language. */
export type Note = { version: string; date: string } & Record<Lang, { title: string; text: string[] }>;

/**
 * The release notes, newest first. Most versions have none: a note is for a change that people notice or have to act on
 * (changelog/README.md). After a deploy, scripts/release-notes.mjs publishes the English ones on GitHub.
 */
export const NOTES: readonly Note[] = notes;

/** Whether version a came after b. The parts are numbers: 26.10.0 came after 26.9.0. */
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

/**
 * The notes someone who has used the tool before hasn't seen, given the version of the newest one they have. No such
 * version is known for a visit from before there were notes: then it is all of them but the first release's.
 */
export function unseenNotes(seen: unknown, all: readonly Note[] = NOTES): Note[] {
  const last = typeof seen === 'string' && /^\d+\.\d+\.\d+$/.test(seen) ? seen : all[all.length - 1].version;
  return all.filter((n) => isNewer(n.version, last));
}

/** A note's month: «грудень 2026». Ukrainian dates end in «р.» (of the year), which is too much here. */
export function monthOf(note: Pick<Note, 'date'>, lang: Lang): string {
  const month = new Intl.DateTimeFormat(lang, { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return month.format(new Date(note.date)).replace(/\s*р\.$/, '');
}
