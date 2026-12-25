const slack = 1;
const nothing = 'inset(100%)';

export type Edges = Pick<DOMRect, 'top' | 'bottom'>;

const isLongerThan = (line: Edges, view: Edges): boolean =>
  line.bottom - line.top > view.bottom - view.top;

export type LineEdges = {
  box: Edges;
  rows: readonly Edges[];
};

export const getWholeClip = (line: LineEdges, view: Edges): string => {
  const { box, rows } = line;
  const whole = rows.filter(
    (row) => row.top >= view.top - slack && row.bottom <= view.bottom + slack,
  );
  if (whole.length === rows.length) {
    return '';
  }
  if (whole.length === 0 || !isLongerThan(box, view)) {
    return nothing;
  }
  const start = Math.min(...whole.map((row) => row.top));
  const end = Math.max(...whole.map((row) => row.bottom));
  return `inset(${start - box.top}px 0 ${box.bottom - end}px)`;
};

export const getRiseToWhole = (
  lines: readonly LineEdges[],
  view: Edges,
): number | undefined =>
  lines
    .flatMap((line) => {
      const rise = line.box.top - view.top;
      return isLongerThan(line.box, view)
        ? line.rows.map((row) => row.top - line.rows[0].top + rise)
        : [rise];
    })
    .reduce<number | undefined>(
      (nearest, rise) =>
        nearest !== undefined && Math.abs(nearest) <= Math.abs(rise)
          ? nearest
          : rise,
      undefined,
    );

const readRows = (line: HTMLElement): DOMRect[] => {
  const range = document.createRange();
  range.selectNodeContents(line);
  const boxes = Array.from(range.getClientRects()).filter(
    (row) => row.width > 0,
  );
  const least = Math.min(...boxes.map((row) => row.height));
  return boxes.filter((row) => row.height < 2 * least);
};

const readLines = (
  lines: readonly HTMLElement[],
  view: Edges,
): (LineEdges | undefined)[] =>
  lines.map((line) => {
    const box = line.getBoundingClientRect();
    return box.bottom > view.top && box.top < view.bottom
      ? { box, rows: readRows(line) }
      : undefined;
  });

export const showWholeLines = (
  lines: readonly HTMLElement[],
  element: HTMLElement,
): void => {
  const view = element.getBoundingClientRect();
  const clips = readLines(lines, view).map((line) =>
    line ? getWholeClip(line, view) : '',
  );
  for (const [index, line] of lines.entries()) {
    line.style.clipPath = clips[index];
  }
};

export const showEveryLine = (lines: readonly HTMLElement[]): void => {
  for (const line of lines) {
    line.style.clipPath = '';
  }
};

export const readRiseToWhole = (
  lines: readonly HTMLElement[],
  element: HTMLElement,
): number => {
  const view = element.getBoundingClientRect();
  const seen = readLines(lines, view).filter((line) => line !== undefined);
  const rise = getRiseToWhole(seen, view) ?? 0;
  return Math.abs(rise) > slack ? rise : 0;
};
