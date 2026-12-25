import { toKnownText } from './knownText.js';
import { pageLog } from './pageLog.js';

const controls = [
  'button',
  'a',
  'input',
  'label',
  'canvas',
  '[role="button"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="slider"]',
  '[role="switch"]',
  '[role="tab"]',
].join(',');
const partsLimit = 20;
const fields = 'input:not([type="range"]), textarea, [contenteditable]';

const readName = (element: Element): string | undefined => {
  const inside = [...element.querySelectorAll('*')].slice(0, partsLimit);
  const names = [
    element.getAttribute('aria-label'),
    element.getAttribute('title'),
    element.textContent,
    ...inside.map((part) => part.textContent),
  ];
  for (const name of names) {
    const known = name ? toKnownText(name) : undefined;
    if (known) {
      return known;
    }
  }
  return undefined;
};

const describe = (element: Element): string => {
  const role = element.getAttribute('role') ?? element.localName;
  const name = readName(element);
  if (name) {
    return `${role} "${name}"`;
  }
  const around = element.parentElement?.closest('[aria-label]');
  const place = around ? readName(around) : undefined;
  return place ? `${role} without a known name in "${place}"` : role;
};

export const logPresses = (): void => {
  window.addEventListener(
    'click',
    (event) => {
      const { target } = event;
      const control =
        target instanceof Element ? target.closest(controls) : undefined;
      if (control) {
        pageLog.write(`press: ${describe(control)}`);
      }
    },
    true,
  );
  window.addEventListener(
    'keydown',
    (event) => {
      const { target } = event;
      const typing = target instanceof Element && target.matches(fields);
      if (!typing && !event.repeat) {
        pageLog.write(`key: ${event.code}`);
      }
    },
    true,
  );
};
