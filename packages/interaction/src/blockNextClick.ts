const clickBlockMs = 400;

export const blockNextClick = (target: Window | HTMLElement): void => {
  const controller = new AbortController();
  target.addEventListener(
    'click',
    (event) => {
      event.stopImmediatePropagation();
      event.preventDefault();
      controller.abort();
    },
    { capture: true, signal: controller.signal },
  );
  setTimeout(() => {
    controller.abort();
  }, clickBlockMs);
};
