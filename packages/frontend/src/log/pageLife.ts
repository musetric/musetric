import { readDeviceBridge } from './deviceBridge.js';
import { pageLog } from './pageLog.js';

const beatMs = 1_000;
const longGapMs = 2_000;
const lifeEvents = ['pageshow', 'online', 'offline'] as const;
const pageStates = ['freeze', 'resume'] as const;

const leave = () => {
  pageLog.leave(navigator.sendBeacon.bind(navigator));
};

const describePage = () => {
  const { userAgent, hardwareConcurrency } = navigator;
  const { width, height } = window.screen;
  const offset = -new Date().getTimezoneOffset() / 60;
  return `the page starts: ${window.location.pathname}, ${userAgent}, ${hardwareConcurrency} cores, screen ${width}x${height} by ${window.devicePixelRatio}, time zone UTC${offset < 0 ? '' : '+'}${offset}`;
};

const logBeats = () => {
  let last = performance.now();
  let { pathname } = window.location;
  setInterval(() => {
    if (window.location.pathname !== pathname) {
      ({ pathname } = window.location);
      pageLog.write(`the page went to ${pathname}`);
    }
    const now = performance.now();
    const gap = now - last - beatMs;
    last = now;
    if (gap >= longGapMs && document.visibilityState === 'visible') {
      pageLog.write(`the page stood still for ${Math.round(gap)} ms`, 'warn');
    }
  }, beatMs);
};

export const logPageLife = (): void => {
  pageLog.write(describePage());
  const device = readDeviceBridge();
  if (device) {
    pageLog.write(`device: ${device.readDevice()}`);
    pageLog.write(`last ends of the app: ${device.readLastEnds()}`);
  }
  document.addEventListener('visibilitychange', () => {
    pageLog.write(`the page is ${document.visibilityState}`);
    if (document.visibilityState === 'hidden') {
      leave();
    }
  });
  for (const type of lifeEvents) {
    window.addEventListener(type, () => {
      pageLog.write(`page event: ${type}`);
    });
  }
  for (const type of pageStates) {
    document.addEventListener(type, () => {
      pageLog.write(`page event: ${type}`);
      leave();
    });
  }
  window.addEventListener('pagehide', () => {
    pageLog.write('page event: pagehide');
    leave();
  });
  logBeats();
};
