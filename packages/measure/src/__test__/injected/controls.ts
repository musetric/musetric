import { type MeasureInput } from '../measureInput.js';
import { type InputBridge } from './input.js';
import { epochNow, wait } from './samples.js';

const playIconPath = 'M8 6.82v10.36';
const stopIconPath = 'M8 6h8c1.1 0 2 .9 2 2v8';
const microphoneIconPath = 'M12 14c1.66 0 3-1.34 3-3V5';
const menuIconPath = 'M3 18h18v-2H3zm0-5h18v-2H3zm0-7v2h18V6z';

const findIconButton = (iconPath: string, name: string) => {
  const button = document
    .querySelector(`path[d^="${iconPath}"]`)
    ?.closest('button');
  if (!button) {
    throw new Error(`The page shows no ${name} button to tap`);
  }
  return button;
};

export const findPlayButton = () => findIconButton(playIconPath, 'Play');

export const findPlaybackButton = (playing: boolean) =>
  playing
    ? findIconButton(stopIconPath, 'Stop')
    : findIconButton(playIconPath, 'Play');

export const findRecordButton = () =>
  findIconButton(microphoneIconPath, 'Record');

export const findMenuButton = () => findIconButton(menuIconPath, 'menu');

export const findCloseButton = (root: ParentNode) => {
  const button = root.querySelector('button[aria-label="Close"]');
  if (!button) {
    throw new Error('The window shows no close button to tap');
  }
  return button;
};

const shownPollMs = 100;
const shownTimeoutMs = 10_000;

export const waitForElement = async <Shown extends Element>(
  find: () => Shown | undefined,
  name: string,
) => {
  for (let waited = 0; waited <= shownTimeoutMs; waited += shownPollMs) {
    const shown = find();
    if (shown) {
      return shown;
    }
    await wait(shownPollMs);
  }
  throw new Error(`The page shows no ${name}`);
};

export const waitForLink = async (path: string, name: string) =>
  waitForElement(
    () => document.querySelector(`a[href="${path}"]`) ?? undefined,
    `link ${name} to tap`,
  );

export const tapAt = (element: Element): MeasureInput => {
  element.scrollIntoView({ block: 'nearest' });
  const rect = element.getBoundingClientRect();
  return {
    kind: 'tap',
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
};

const watchClick = (button: Element) => {
  const clicked = Promise.withResolvers<number>();
  const listener = (event: Event) => {
    if (event.target instanceof Node && button.contains(event.target)) {
      clicked.resolve(epochNow());
    }
  };
  document.addEventListener('click', listener, { capture: true });
  return {
    clicked: clicked.promise,
    stop: () => {
      document.removeEventListener('click', listener, { capture: true });
    },
  };
};

export const tapClicked = async (
  send: InputBridge['send'],
  button: Element,
) => {
  const click = watchClick(button);
  const tapped = send(tapAt(button));
  const clickedAt = await Promise.race([
    click.clicked,
    tapped.then(() => undefined),
  ]);
  click.stop();
  return { clickedAt, tapped };
};

export const readNotices = (): string =>
  [...document.querySelectorAll('[role="alert"]')]
    .map((alert) => alert.textContent.trim())
    .filter((text) => text.length > 0)
    .join(' | ');
