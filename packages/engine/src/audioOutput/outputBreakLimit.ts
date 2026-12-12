import { readDesktopSystem } from '../audioSession/desktopSystem.js';
import { isWebKit } from '../common/webKit.js';

const breakMs = 150;
const macWebKitBreakMs = 40;

export const readOutputBreakMs = (): number =>
  isWebKit() && readDesktopSystem() === 'macos' ? macWebKitBreakMs : breakMs;
