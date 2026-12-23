import {
  blockNextClick,
  isPointerInputType,
  isPrimaryPointerButton,
} from '@musetric/interaction';

const slop = 8;
const maxMilliseconds = 350;

export const subscribeStillPress = (
  element: HTMLElement,
  onPress: () => void,
): (() => void) => {
  let listening: AbortController | undefined = undefined;

  const stop = () => {
    listening?.abort();
    listening = undefined;
  };

  const handleDown = (press: PointerEvent) => {
    stop();
    if (
      !press.isPrimary ||
      !isPointerInputType(press.pointerType) ||
      !isPrimaryPointerButton(press)
    ) {
      return;
    }
    listening = new AbortController();
    const options = { capture: true, signal: listening.signal };
    window.addEventListener('pointerdown', stop, options);
    window.addEventListener('pointercancel', stop, options);
    window.addEventListener(
      'pointermove',
      (event) => {
        const distance = Math.hypot(
          event.clientX - press.clientX,
          event.clientY - press.clientY,
        );
        if (distance > slop) {
          stop();
        }
      },
      options,
    );
    window.addEventListener(
      'pointerup',
      (event) => {
        stop();
        if (event.timeStamp - press.timeStamp < maxMilliseconds) {
          blockNextClick(window);
          onPress();
        }
      },
      options,
    );
  };

  element.addEventListener('pointerdown', handleDown);
  return () => {
    stop();
    element.removeEventListener('pointerdown', handleDown);
  };
};
