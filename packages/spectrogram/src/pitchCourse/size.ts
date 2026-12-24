const usualRows = 20;
const leastRowHeight = 14;
const mostRowHeight = 22;
const thinnestRowHeight = 8.5;

export const getUsualSize = (height: number, wholeSize: number): number => {
  const rowHeight = Math.min(
    mostRowHeight,
    Math.max(leastRowHeight, height / usualRows),
  );
  const size = height / rowHeight;
  return wholeSize <= height / leastRowHeight
    ? Math.max(size, wholeSize)
    : size;
};

export const getThinnestSize = (height: number): number =>
  height / thinnestRowHeight;
