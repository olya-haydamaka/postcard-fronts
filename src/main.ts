// The styles are linked from index.html (src/styles/index.css), so they are in before the first paint.
import { outputPx } from './config/format';
import { preset } from './config/preset';
import { applyLangToDom, getLang } from './i18n';
import { BACK_FONT } from './render/back-g';
import { S } from './state/store';
import {
  addFiles,
  addSample,
  clearList,
  dropOnSlot,
  editCurrent,
  exportAll,
  exportCurrent,
  removeCurrent,
  replaceCurrent,
  restoreWork,
} from './ui/actions';
import { byId } from './ui/dom';
import { bindEditor } from './ui/editor';
import { bindGlobal } from './ui/global';
import { bindNews, newsAtStart, showNews } from './ui/news';
import { bindPanel, renderPanel } from './ui/panel';
import { bindSections } from './ui/sections';
import { bindList, renderThumb } from './ui/slot-list';
import { bindStage, renderStage } from './ui/stage';
import { hideSplash, splashProgress } from './ui/splash';
import { refreshAll, select, selectSlot, update } from './ui/view';

function applyLang(): void {
  applyLangToDom();
  byId<HTMLSelectElement>('lang').value = getLang();
  S.slots.forEach(renderThumb);
  renderPanel();
}

/** The back preview is drawn on a canvas, which can't wait for fonts by itself: redraw once they are in. */
async function loadCanvasFonts(): Promise<void> {
  try {
    // Cyrillic and Latin, so titles and names in either script are ready.
    await document.fonts.load(`500 40px ${BACK_FONT}`, `${S.back.artist} ABC АБВ`);
    await document.fonts.load(`italic 400 40px ${BACK_FONT}`, `«Назва Title» ${S.back.website}`);
  } catch {
    // A font failure must never block the tool.
  }
  renderStage();
}

function boot(): void {
  // First of all: it looks at what the browser has stored, before the page stores anything itself.
  const news = newsAtStart();

  // Everything is bound before anything is awaited, so a file picked right away is never lost.
  const f = preset.format;
  const px = outputPx(f);
  byId('spec').textContent = `${f.widthMm} × ${f.heightMm} mm · ${f.dpi} dpi · ${px.w} × ${px.h} px · RGB TIFF`;

  bindSections();
  bindList({ onSelect: selectSlot, onDropFile: (sl, file) => void dropOnSlot(sl, file) });
  bindStage(update);
  bindPanel({
    update,
    refreshAll,
    renderStage,
    edit: () => void editCurrent(),
    replace: (file) => void replaceCurrent(file),
    remove: removeCurrent,
    exportOne: () => void exportCurrent(),
  });
  bindEditor();
  bindNews();
  bindGlobal({
    addFiles: (files) => void addFiles(files),
    exportAll: () => void exportAll(),
    applyLang,
    select,
    update,
  });
  byId('clearAll').addEventListener('click', clearList);
  const sample = byId<HTMLButtonElement>('sample');
  sample.addEventListener('click', () => {
    sample.disabled = true;
    void addSample().finally(() => (sample.disabled = false));
  });
  applyLang();
  renderStage();
  renderPanel();
  // The splash covers the page until the saved work is back and the back's fonts are in.
  void Promise.allSettled([restoreWork(splashProgress), loadCanvasFonts()])
    .then(hideSplash)
    .then((shown) => {
      // As the page appears, so nothing gets clicked in between.
      if (shown && news.length) showNews(news);
    });
}

boot();
