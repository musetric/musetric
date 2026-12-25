import { startFaultLog } from '@musetric/engine';

const nameDigits = 4;

const createPageName = () =>
  crypto.randomUUID().replaceAll('-', '').slice(0, nameDigits);

export const pageLog = startFaultLog(`page ${createPageName()}`, window);
