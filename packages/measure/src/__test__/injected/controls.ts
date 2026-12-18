import { type MeasureInput } from '../measureInput.js';
import { wait } from './samples.js';

const playIconPath = 'M8 6.82v10.36';
const stopIconPath = 'M8 6h8c1.1 0 2 .9 2 2v8';
const microphoneIconPath = 'M12 14c1.66 0 3-1.34 3-3V5';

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

const linkPollMs = 100;
const linkTimeoutMs = 10_000;

export const waitForLink = async (path: string, name: string) => {
  for (let waited = 0; waited <= linkTimeoutMs; waited += linkPollMs) {
    const link = document.querySelector(`a[href="${path}"]`);
    if (link) {
      return link;
    }
    await wait(linkPollMs);
  }
  throw new Error(`The page shows no link ${name} to tap`);
};

export const tapAt = (element: Element): MeasureInput => {
  element.scrollIntoView({ block: 'nearest' });
  const rect = element.getBoundingClientRect();
  return {
    kind: 'tap',
    x: rect.left + rect.width / 2,
    y: rect.top + rect.height / 2,
  };
};

export const readNotices = (): string =>
  [...document.querySelectorAll('[role="alert"]')]
    .map((alert) => alert.textContent.trim())
    .filter((text) => text.length > 0)
    .join(' | ');
