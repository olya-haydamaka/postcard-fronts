import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LANGS, type Lang } from '../src/i18n';
import { isNewer, monthOf, NOTES, unseenNotes } from '../src/news/news';

const root = new URL('../', import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
const langs = Object.keys(LANGS) as Lang[];
const numbers = (s: string) => s.match(/\d+/g) ?? [];

describe('the release notes', () => {
  it('stand newest first, one per version, and none is ahead of the app', () => {
    const app = (JSON.parse(read('package.json')) as { version: string }).version;
    expect(isNewer(NOTES[0].version, app)).toBe(false);
    NOTES.slice(1).forEach((n, i) => expect(isNewer(NOTES[i].version, n.version), n.version).toBe(true));
  });

  it('each belong to a changelog entry with the same version and date (the release on GitHub links to it)', () => {
    const entries = readdirSync(new URL('changelog/', root)).map((f) => read(`changelog/${f}`));
    for (const { version, date } of NOTES) {
      const [entry, ...more] = entries.filter((e) => e.includes(`**Version:** ${version}\n`));
      expect(entry, version).toContain(`**Date:** ${date}\n`);
      expect(more, version).toEqual([]);
    }
  });

  it('are written in every language: as many sentences, the same numbers, nothing left in English', () => {
    for (const n of NOTES) {
      for (const l of langs) {
        const where = `${n.version} ${l}`;
        expect(n[l].title.trim(), where).not.toBe('');
        expect(n[l].text, where).toHaveLength(n.en.text.length);
        n[l].text.forEach((line, i) => {
          expect(line.trim(), where).not.toBe('');
          expect(numbers(line), where).toEqual(expect.arrayContaining(numbers(n.en.text[i])));
          if (l !== 'en') expect(line, where).not.toBe(n.en.text[i]);
        });
        if (l !== 'en') expect(n[l].title, where).not.toBe(n.en.title);
      }
    }
  });

  it('name the picture editor and its section as the page does', () => {
    const editor = NOTES.find((n) => n.version === '26.12.0')!;
    for (const l of langs) {
      const text = editor[l].text.join(' ');
      expect(text, l).toContain(LANGS[l].edit);
      expect(text, l).toContain(LANGS[l].sPic);
    }
  });

  it('are dated by month, in the language of the page', () => {
    const date = '2026-12-01'; // the first day: still December west of Greenwich
    expect(langs.map((l) => monthOf({ date }, l))).toEqual([
      'грудень 2026',
      'December 2026',
      'grudzień 2026',
      'Dezember 2026',
      '2026年12月',
      'diciembre de 2026',
      'décembre 2026',
    ]);
  });
});

describe('which notes are new to a viewer', () => {
  const versions = (seen: unknown) => unseenNotes(seen, all).map((n) => n.version);
  const all = ['27.1.0', '26.12.0', '26.9.3', '26.9.0'].map((version) => ({ ...NOTES[0], version }));

  it('compares versions number by number', () => {
    expect(isNewer('26.10.0', '26.9.0')).toBe(true);
    expect(isNewer('26.9.0', '26.10.0')).toBe(false);
    expect(isNewer('26.10.10', '26.10.9')).toBe(true);
    expect(isNewer('27.1.0', '26.12.5')).toBe(true);
    expect(isNewer('26.10.0', '26.10.0')).toBe(false);
  });

  it('those after the newest one seen', () => {
    expect(versions('26.9.3')).toEqual(['27.1.0', '26.12.0']);
    expect(versions('27.1.0')).toEqual([]);
    // A version without a note, and one from a build taken back since.
    expect(versions('26.11.2')).toEqual(['27.1.0', '26.12.0']);
    expect(versions('27.3.0')).toEqual([]);
  });

  it('all but the first release, for someone from before there were notes', () => {
    for (const none of [null, undefined, '', 26, {}, 'soon', '26.12']) {
      expect(versions(none), JSON.stringify(none)).toEqual(['27.1.0', '26.12.0', '26.9.3']);
    }
  });
});
