import { type CalibrationClick } from '@musetric/engine';

export const getLastJudgedClick = (
  clicks: CalibrationClick[],
): CalibrationClick | undefined =>
  clicks.findLast((click) => click !== 'pending');
