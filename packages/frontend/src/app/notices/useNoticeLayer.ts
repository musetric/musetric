import { type Theme } from '@mui/material';
import { useLayoutEffect, useState } from 'react';
import { findOverlays } from '../systemBack.js';

const createLayer = () => document.createElement('div');

const keepFocus = (event: FocusEvent) => {
  event.stopPropagation();
};

export const noticeLevel = {
  zIndex: (theme: Theme) => theme.zIndex.snackbar,
  '[data-window="over"] > &, [data-window="under"] > &:focus-within': {
    zIndex: (theme: Theme) => theme.zIndex.snackbar + 1,
  },
  '[data-window="under"] > &:not(:focus-within)': { zIndex: -2 },
};

export const useNoticeLayer = (urgentId: string | undefined): HTMLElement => {
  const [layer] = useState(createLayer);

  useLayoutEffect(() => {
    const openWhenItCame = findOverlays();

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

    const place = () => {
      const top = findOverlays().at(-1);
      if (urgentId === undefined || !top) {
        putOnPage(top !== undefined);
        return;
      }
      putInWindow(top, openWhenItCame.includes(top) ? 'over' : 'under');
    };

    place();
    const observer = new MutationObserver(place);
    observer.observe(document.body, { childList: true });
    return () => {
      observer.disconnect();
    };
  }, [layer, urgentId]);

  useLayoutEffect(() => {
    layer.addEventListener('focusin', keepFocus);
    return () => {
      layer.removeEventListener('focusin', keepFocus);
      layer.remove();
    };
  }, [layer]);

  return layer;
};
