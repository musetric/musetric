import { type ExtSpectrogramConfig } from '../common/extConfig.js';

type LitColumnsConfig = Pick<
  ExtSpectrogramConfig,
  'litSpan' | 'columnStep' | 'windowCount'
>;

type LitColumnsPosition = {
  baseColumn: number;
  columnPhase: number;
};

export const getLitColumns = (
  config: LitColumnsConfig,
  position: LitColumnsPosition,
): [number, number] => {
  const { litSpan, columnStep, windowCount } = config;
  const { baseColumn, columnPhase } = position;
  const toColumn = (frame: number) =>
    Math.min(
      windowCount + 1,
      Math.max(-1, frame / columnStep - baseColumn - columnPhase),
    );
  return [toColumn(litSpan.fromFrame), toColumn(litSpan.toFrame)];
};
