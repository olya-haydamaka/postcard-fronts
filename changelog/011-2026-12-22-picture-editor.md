# 011 — Picture editor: a cut-off signature is covered with clean paint

**Date:** 2026-12-22
**Version:** 26.12.0

## What changed

- **Edit picture**, a new button under Picture, opens a second screen with the card's picture at full resolution. Two
  tools cover a signature with paint from the same picture:
  - **Patch:** draw around clean paint, then drag that piece onto the signature. It shows the finished result while it
    is dragged. It can be moved again, and another copy can be dragged from the dashed outline.
  - **Healing brush:** paint over the signature. The tool finds the clean paint by itself, or says that there is none.
- **Picture edits**, a list in the panel, shows every step. Pointing at one outlines its place on the picture, a click
  goes back to it, or forward again. Undone steps stay in the list, crossed out, until the next edit.
- **Undo, Redo and Remove all edits** stand with that list. Every edit is kept with the card at once, and can still be
  undone after a reload.
- The stage, the list and the export show the edited picture. The file itself never changes. A new picture on the card
  starts without edits.
- Cards without edits export as before, byte for byte.

## Why

- **The owner's request.** A card often crops the bottom of a painting, and the artist's signature, usually at the
  bottom right, ends up cut in half. It had to be removed in Photoshop first, and the file added again.
- **Two tools, named and working as in Photoshop** (the owner's choice): Patch, in its Destination mode, and the Spot
  Healing Brush. The brush is quick; the patch leaves the choice of paint to the artist.
- **Undo and Redo stand with the list of edits, not in the header.** There they were next to Done, and the Ukrainian
  word for Undo, «Скасувати», also means Cancel. The owner noticed it when trying the editor, and asked for the list.
- **A list of edits, not new pixels.** It takes a few KB in the card's stored record, the original stays as it is, and
  the export draws the edits at full resolution.
- **Plain TypeScript, no dependency.** Nothing is uploaded.

## Details

### Where it differs from the prototype, on purpose

- The editor is not in the handoff. It is built from the page's own controls (the owner chose that over a design
  first). Its 22 strings are listed in `tests/i18n.test.ts`. «Латка», the Ukrainian name of the Patch tool, is our own:
  no official translation was found.
- Its zoom controls sit under the picture, not over its corner as on the stage: the signature is there.

### Stored data

- A card's record in IndexedDB gains `edits`, a list of `{ kind, path, r, pieces: [{ x, y, w, h, dx, dy }] }` in the
  picture's own pixels: the area that changes, and for each box of it how far away its clean paint is. The database
  version stays; older records read as cards without edits.
- **Saved cards are redrawn from their edits.** A change to `mask.ts`, `typical.ts`, `heal.ts` or `repair.ts` in
  `src/edit/` changes them too. A checksum in `tests/edit-heal.test.ts` keeps that from happening unnoticed. The
  brush's search (`source.ts`) may change freely, because its result is what is stored.
- If the edits can't be applied (the browser has no canvas for a picture that size), the card is not exported, and a
  message says so: a covered signature never comes back in print. After a reload such a card returns with its unedited
  preview and keeps its edits.

### How

- **One place applies edits:** `src/edit/render.ts`, behind `decodeFull` and `decodePreview`. Without edits the code
  path is the old one.
- **The blend** (`heal.ts`) copies the clean paint and adds a smooth colour correction, so that it meets its
  surroundings at the edge (seamless cloning, Pérez et al. 2003). Odd stretches of the edge stay out of the
  correction, such as a letter that crosses it or the black beside the canvas: they would smear inward.
- **The brush's search** (`source.ts`) cuts a stroke into up to nine parts and compares each one, on a reduced copy,
  with the places around: the brushwork, the colour, the distance, and no colour that doesn't belong there, such as
  the signature's next letter.
  - The paint that shows between the letters is compared as well. It keeps a stroke over the edge of the canvas right.
  - In line with the stroke, beside it, a place has to match twice as well. A signature is often painted over in pieces,
    and its faint letters pass for paint: without this rule, 36 of 160 strokes over a part of a real signature took
    paint from the letters that were left. With it none of 480 copied one.
  - The best eight places are really blended, and the best result wins. Nothing is taken from under the stroke.
  - It runs in a worker: 0.2 to 0.4 s for a signature.
- **The editor keeps a layer for each edit** (`editor.ts`), also for the undone ones. An edit lies on the same edits in
  every step that has it, so its layer stays right, and going over several steps at once draws nothing anew.
- **Keys:** undo and redo follow the letter, or the key's place on a layout without Latin letters (on a Ukrainian one
  Ctrl+Z reports «я»). The page's own keys and file drops are off while the editor is open.
- **Size:** 33 kB more script (12 kB gzip), and 10 kB (4.7 kB gzip) for the search, loaded with the first stroke.

## Verification

- **Unit tests, 72 new (196 in all):** `edit-mask`, `edit-heal`, `edit-repair`, `edit-history`, `view`, and the stored
  edits in `store`. The main rules of the blend, the search and the view were broken one by one to see a test fail.
- **End-to-end, 12 new** in `e2e/editor.spec.ts`, two of them in WebKit too: both tools down to the exported TIFF, a
  reload that gives the same file, undo, the list of edits, the keys on a Ukrainian layout, two fingers, every
  language, and edits that can't be applied. The rules of the list were broken one by one as well.
- **Tried by the owner** before the commit: it looks and works well. The list of edits came out of that.
- **Exports, old build against new:** nine pictures of every format, front and back, without edits: byte for byte the
  same. With one dab of the brush, the rest of the picture is unchanged in six of them. A rotated, a Display P3 and a
  semi-transparent one differ by 1 to 3 levels of 255 (rounding).
- **Real brushwork:** eight public-domain paintings by Sisley and Pissarro, about 4000 px, their signatures covered with
  both tools and judged in the exported TIFF at 100 %, also cropped through the signature and painted over in pieces.
  They stay outside the repo.
- **A 40 MP picture** (`STRESS=1`): it opens in 0.5 to 1 s, no frame takes longer than 0.05 s while a patch is dragged,
  a brush stroke takes 0.9 s, going over five steps at once no time worth measuring, Done 0.5 s, the export 2 s. The
  page never stands still for longer than about half a second.
- **Not checked:** Firefox (not in the suite); a real touch screen (the test sends touch events); Safari on an iPad,
  whose canvases are smaller; the reload in WebKit, because Playwright's build can't store files in IndexedDB.

## Open

- A thin light strip between the canvas and a dark background may lose a bit where a stroke crosses it.
- Only places in line with a stroke are doubted. A faint second line of a signature, right above or below the stroke,
  could still be copied.
- Left out for now: a clone stamp, going to the next card inside the editor, and saving the cleaned painting as a file
  of its own.
