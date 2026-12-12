import { readDesktopSystem } from '../audioSession/desktopSystem.js';
import { isWebKit } from '../common/webKit.js';

const breakMs = 150;
const windowsChromiumBreakMs = 100;
const macWebKitBreakMs = 40;

const isChromium = (): boolean => navigator.userAgent.includes('Chrome/');

export const readOutputBreakMs = (): number => {
  const system = readDesktopSystem();
  if (system === 'windows' && isChromium()) {
    return windowsChromiumBreakMs;
  }
  return system === 'macos' && isWebKit() ? macWebKitBreakMs : breakMs;
};
