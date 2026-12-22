import { getLang } from '../i18n';
import { monthOf, NOTES, unseenNotes, type Note } from '../news/news';
import { readStored, writeStored } from '../state/storage';
import { SETTINGS_STORAGE_KEY } from '../state/store';
import { byId } from './dom';

/** The version of the newest release note this browser has shown. */
export const NEWS_STORAGE_KEY = 'haydamaka-postcard-news';

const news = () => byId<HTMLDialogElement>('news');
const remember = () => writeStored(NEWS_STORAGE_KEY, NOTES[0].version);

/** While the notes are open, the page under them ignores its keys. */
export const newsOpen = (): boolean => news().open;
export const closeNews = (): void => news().close();

/**
 * The notes to open by themselves this time: the ones a returning viewer hasn't seen. To a newcomer everything is new,
 * so they get none, now or later. Ask before anything is stored: the settings, kept since the first release and written
 * on every visit, are what tells the two apart.
 */
export function newsAtStart(): Note[] {
  if (readStored(SETTINGS_STORAGE_KEY) !== null) return unseenNotes(readStored(NEWS_STORAGE_KEY));
  remember();
  return [];
}

function buildNote(note: Note): HTMLElement {
  const { title, text } = note[getLang()];
  const el = document.createElement('article');
  const top = document.createElement('div');
  const h = document.createElement('h3');
  h.textContent = title;
  const time = document.createElement('time');
  time.dateTime = note.date;
  time.textContent = monthOf(note, getLang());
  top.append(h, time);
  el.append(top);
  for (const line of text) el.append(Object.assign(document.createElement('p'), { textContent: line }));
  return el;
}

/** Opens the window with these notes, in the page's language. */
export function showNews(notes: readonly Note[]): void {
  byId('newsList').replaceChildren(...notes.map(buildNote));
  news().showModal();
  // Not on the first control, the cross: Enter then does what the button says.
  byId('newsOk').focus();
}

/** «What's new»: the header's link opens every note. Closing the window, in whichever way, counts them as seen. */
export function bindNews(): void {
  const el = news();
  byId('newsLink').addEventListener('click', () => showNews(NOTES));
  for (const id of ['newsOk', 'newsClose']) byId(id).addEventListener('click', closeNews);
  // A click beside the window closes it, as Esc does. Not one that began inside: selecting text may end out there.
  let pressed: EventTarget | null = null;
  el.addEventListener('pointerdown', (e) => (pressed = e.target));
  el.addEventListener('click', (e) => {
    if (e.target === el && pressed === el) closeNews();
  });
  el.addEventListener('close', remember);
}
