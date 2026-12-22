import { findSources } from './source';

/** The brush's search runs here: it takes a few tenths of a second, and the page must not stand still that long. */
self.onmessage = (e: MessageEvent<Parameters<typeof findSources>>) => {
  self.postMessage(findSources(...e.data));
};
