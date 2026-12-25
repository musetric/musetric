export const cancelPointersWhenLeft = (): void => {
  const pressed = new Map<number, PointerEvent>();
  const forget = (event: PointerEvent) => {
    pressed.delete(event.pointerId);
  };
  window.addEventListener(
    'pointerdown',
    (event) => {
      pressed.set(event.pointerId, event);
    },
    true,
  );
  window.addEventListener('pointerup', forget, true);
  window.addEventListener('pointercancel', forget, true);
  window.addEventListener('pagehide', () => {
    for (const press of pressed.values()) {
      press.target?.dispatchEvent(new PointerEvent('pointercancel', press));
    }
    pressed.clear();
  });
};
