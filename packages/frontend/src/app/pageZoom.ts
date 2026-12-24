const zoomKeys = new Set(['+', '=', '-', '_', '0']);
const touchScreenGestures = ['gesturestart', 'gesturechange', 'gestureend'];
const trackpadGestures = ['gesturestart', 'gestureend'];

export const blockPageZoom = (): void => {
  window.addEventListener(
    'wheel',
    (event) => {
      if (event.ctrlKey) {
        event.preventDefault();
      }
    },
    { passive: false },
  );
  window.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && zoomKeys.has(event.key)) {
      event.preventDefault();
    }
  });
  const safariGestures =
    navigator.maxTouchPoints > 1 ? touchScreenGestures : trackpadGestures;
  for (const type of safariGestures) {
    document.addEventListener(type, (event) => {
      event.preventDefault();
    });
  }
};
