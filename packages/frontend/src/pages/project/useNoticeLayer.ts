import { type Theme } from '@mui/material';
import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { findOverlays } from '../../app/systemBack.js';

const createLayer = () => document.createElement('div');

const keepFocus = (event: FocusEvent) => {
  event.stopPropagation();
};

export const noticeLevel = {
  '[data-window="over"] > &, [data-window="under"] > &:focus-within': {
    zIndex: (theme: Theme) => theme.zIndex.snackbar + 1,
  },
  '[data-window="under"] > &:not(:focus-within)': { zIndex: -2 },
};

export type NoticeLayer = {
  layer: HTMLElement;
  failuresRef: RefObject<HTMLDivElement | null>;
};

export const useNoticeLayer = (): NoticeLayer => {
  const [layer] = useState(createLayer);
  const failuresRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const failures = failuresRef.current;
    if (!failures) {
      return undefined;
    }

    const putOnPage = (windowOpen: boolean) => {
      delete layer.dataset.window;
      if (windowOpen) {
        layer.setAttribute('aria-hidden', 'true');
      } else {
        layer.removeAttribute('aria-hidden');
      }
      if (layer.parentElement !== document.body) {
        document.body.prepend(layer);
      }
    };
    const putInWindow = (overlay: Element, level: 'over' | 'under') => {
      layer.dataset.window = level;
      layer.removeAttribute('aria-hidden');
      if (layer.parentElement !== overlay) {
        overlay.insertBefore(layer, overlay.lastElementChild);
      }
    };

    let shown: Element | undefined = undefined;
    let openWhenItCame: Element[] = [];
    const place = () => {
      const failure = failures.firstElementChild ?? undefined;
      const overlays = findOverlays();
      if (failure !== shown) {
        shown = failure;
        openWhenItCame = overlays;
      }
      const top = overlays.at(-1);
      if (!failure || !top) {
        putOnPage(top !== undefined);
        return;
      }
      putInWindow(top, openWhenItCame.includes(top) ? 'over' : 'under');
    };

    place();
    const observer = new MutationObserver(place);
    observer.observe(failures, { childList: true });
    observer.observe(document.body, { childList: true });
    layer.addEventListener('focusin', keepFocus);
    return () => {
      observer.disconnect();
      layer.removeEventListener('focusin', keepFocus);
      layer.remove();
    };
  }, [layer]);

  return { layer, failuresRef };
};
