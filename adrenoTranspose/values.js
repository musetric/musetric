export const rows = 51866;
export const columns = 1280;
export const tensorBytes = rows * columns * 2;

const positive = 30720;
export const bitsOf = (index) =>
  index < positive ? 0x0400 + index : 0x8400 + index - positive;
const indexOf = (bits) => {
  const size = bits & 0x7fff;
  if (size < 0x0400 || size > 0x7bff) return undefined;
  return size - 0x0400 + (bits & 0x8000 ? positive : 0);
};

export const fillings = {
  near: {
    index: (row, column) => (row % 240) * 256 + (column % 256),
    told: (index) =>
      `row ${Math.floor(index / 256)} modulo 240, column ${index % 256} modulo 256`,
  },
  far: {
    index: (row, column) => (row >> 8) * 300 + (column % 300),
    told: (index) =>
      `rows ${Math.floor(index / 300) * 256} to ${Math.floor(index / 300) * 256 + 255}, column ${index % 300} modulo 300`,
  },
};
export const rightBits = (filling, row, column) =>
  bitsOf(fillings[filling].index(row, column));

const hex = (bits) => `0x${bits.toString(16).padStart(4, '0')}`;
const tileOf = (at) => Math.floor(at / 16);
const kindOf = (got, filling, before, row, column) => {
  if ((got & 0x7fff) === 0) return 'zero';
  if (before && got === rightBits(before, row, column))
    return 'the right value of the run before';
  if (got === rightBits(filling, row ^ 1, column))
    return 'its neighbour in the same 32-bit word';
  const index = indexOf(got);
  if (index === undefined) return 'no value of ours';
  const sameTile =
    filling === 'near'
      ? tileOf(Math.floor(index / 256)) === tileOf(row % 240) &&
        tileOf(index % 256) === tileOf(column % 256)
      : Math.floor(index / 300) === row >> 8 &&
        tileOf(column - (column % 300) + (index % 300)) === tileOf(column);
  return sameTile
    ? 'a place in the same tile of 16 x 16'
    : 'a place in another tile';
};

export const createFound = () => ({
  wrong: 0,
  first: [],
  kinds: new Map(),
  places: 0x811c9dc5,
  tiles: new Set(),
});

export const note = (found, got, filling, before, row, column) => {
  found.wrong += 1;
  for (const part of [row, column, got])
    found.places = Math.imul(found.places ^ part, 0x01000193) >>> 0;
  if (found.tiles.size < 100000)
    found.tiles.add(tileOf(row) * 80 + tileOf(column));
  const kind = kindOf(got, filling, before, row, column);
  found.kinds.set(kind, (found.kinds.get(kind) ?? 0) + 1);
  if (found.first.length < 20) {
    const index = indexOf(got);
    found.first.push(
      `row ${row}, column ${column}: ${hex(got)} in place of ${hex(rightBits(filling, row, column))}, ${kind}` +
        (index === undefined
          ? ''
          : ` (as "${filling}" it says ${fillings[filling].told(index)})`),
    );
  }
};

export const compare = (found, piece, start, filling, before, turned) => {
  const long = turned ? rows : columns;
  let outer = Math.floor(start / long);
  let inner = start % long;
  for (let at = 0; at < piece.length;) {
    const end = Math.min(piece.length, at + long - inner);
    for (; at < end; at += 1, inner += 1) {
      const row = turned ? inner : outer;
      const column = turned ? outer : inner;
      const index =
        filling === 'near'
          ? (row % 240) * 256 + (column % 256)
          : (row >> 8) * 300 + (column % 300);
      const right =
        index < positive ? 0x0400 + index : 0x8400 + index - positive;
      if (piece[at] !== right)
        note(found, piece[at], filling, before, row, column);
    }
    inner = 0;
    outer += 1;
  }
};

export const fill = (piece, start, filling, turned) => {
  const long = turned ? rows : columns;
  let outer = Math.floor(start / long);
  let inner = start % long;
  for (let at = 0; at < piece.length; at += 1) {
    const row = turned ? inner : outer;
    const column = turned ? outer : inner;
    piece[at] = rightBits(filling, row, column);
    inner += 1;
    if (inner === long) {
      inner = 0;
      outer += 1;
    }
  }
};
