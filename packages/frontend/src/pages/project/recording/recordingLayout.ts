import { windowEdge } from '../../../components/window/windowSizes.js';

export const recordingCheckSize = 16;

const nameWidth = 80;

export const recordingGap = 8;

export const recordingRowHeight = 44;

export const recordingRulerHeight = 18;

export const recordingErrorHeight = 20;

export const recordingTextSize = 13;

export const recordingColumns = `${recordingCheckSize}px ${nameWidth}px minmax(0, 1fr)`;

export const recordingWaveLeft =
  windowEdge + recordingCheckSize + nameWidth + 2 * recordingGap;
