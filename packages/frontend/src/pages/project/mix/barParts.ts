export const fullWidth = 190;
const gapWidth = 11;
export const overWidth = 95;
export const fullMarkPlace = fullWidth + gapWidth / 2;
export const overLeft = fullWidth + gapWidth;
export const volumeBarWidth = overLeft + overWidth;

export const thumbSize = 18;
const thumbReach = 14;

export const getGrip = (thumb: number, pressed: number) =>
  Math.abs(thumb - pressed) <= thumbReach ? thumb - pressed : 0;

export const toShare = (width: number) => `${(width / volumeBarWidth) * 100}%`;

const solid = 'linear-gradient(black, black)';

export const getNotchedMask = (percent: number, every: number) => {
  const step = `${(every / percent) * 100}%`;
  return {
    maskImage: `${solid}, ${solid}, repeating-linear-gradient(to right, transparent 0 1px, black 1px calc(${step} - 1px), transparent calc(${step} - 1px) ${step})`,
    maskPosition: 'left, right, center',
    maskSize: '2px 100%, 2px 100%, 100% 100%',
    maskRepeat: 'no-repeat',
  };
};
