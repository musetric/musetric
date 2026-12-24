import { type RefObject, useLayoutEffect, useRef, useState } from 'react';

const createLayer = () => document.createElement('div');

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
    const putUnderWindows = () => {
      document.body.prepend(layer);
    };
    const putOverOpenWindows = () => {
      document.body.append(layer);
    };
    let shown: Element | undefined = undefined;
    const place = () => {
      const failure = failures.firstElementChild ?? undefined;
      if (failure === shown) {
        return;
      }
      shown = failure;
      if (failure) {
        putOverOpenWindows();
      } else {
        putUnderWindows();
      }
    };
    putUnderWindows();
    place();
    const observer = new MutationObserver(place);
    observer.observe(failures, { childList: true });
    return () => {
      observer.disconnect();
      layer.remove();
    };
  }, [layer]);

  return { layer, failuresRef };
};
