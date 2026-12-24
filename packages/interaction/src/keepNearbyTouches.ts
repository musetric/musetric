const ignoreClick = () => undefined;

export const keepNearbyTouches = (surface: HTMLElement | null) => {
  surface?.addEventListener('click', ignoreClick);
  return () => {
    surface?.removeEventListener('click', ignoreClick);
  };
};
