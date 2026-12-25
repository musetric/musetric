export const exchangeLength = 2048 * 1920;

export const places = (index, count) =>
  (index % 16) * (count / 16) + Math.floor(index / 16);

const base = {
  size: 256,
  shape: '256',
  count: 256,
  spread: 1,
  stages: 0,
  barrier: 'workgroupBarrier();',
  head: '',
  word: 'u32',
  load: 'input[at]',
  guard: '',
  pieces: 1,
  spare: 0,
};
const guard = 'if (at < arrayLength(&input))';
export const exchanges = {
  '16 x 16, as the Transpose': { shape: '16, 16' },
  '256 in one row': {},
  '4 x 64': { shape: '4, 64' },
  '128 in one row': { size: 128, shape: '128', count: 128 },
  '64 in one row': { size: 64, shape: '64', count: 64 },
  'its size an override': {
    shape: 'threads',
    head: 'override threads: u32 = 256u;',
  },
  'storageBarrier too': { barrier: 'workgroupBarrier(); storageBarrier();' },
  'the barrier twice': { barrier: 'workgroupBarrier(); workgroupBarrier();' },
  'a tile of 4096 words': { spread: 16 },
  'eight stores each, 2048 words': { count: 2048 },
  'three more exchanges in a loop': { stages: 3 },
  'values computed, not loaded': { load: '(input[0] + at)' },
  'the store under an if': { guard },
  'a tile of atomics': { word: 'atomic<u32>' },
  'in 32 dispatches of 480 groups': { pieces: 32 },
};
export const lastExchanges = {
  'a row of 272 words under an if': { spare: 16, guard },
  'a row of 272 words, no if': { spare: 16 },
  'a row of 320 words under an if': { spare: 64, guard },
  'a row of 384 words under an if': { spare: 128, guard },
  'a row of 320 pairs under an if': { spare: 64, guard, word: 'vec2<u32>' },
};

export const createExchange = (change) => {
  const plan = { ...base, ...change };
  const atomic = plan.word === 'atomic<u32>';
  const pairs = plan.word === 'vec2<u32>';
  const store = (place, value) =>
    atomic
      ? `atomicStore(&tile[${place}], ${value});`
      : `tile[${place}] = ${plan.word}(${value});`;
  const load = (place) =>
    atomic
      ? `atomicLoad(&tile[${place}])`
      : `tile[${place}]${pairs ? '.x' : ''}`;
  const loop = `for (var j = i; j < count; j += ${plan.size}u)`;
  const again = `for (var stage = 0u; stage < ${plan.stages}u; stage++) {
    ${loop} {
      ${store('count * spread - front + j * spread', load('front + place(j)'))}
    }
    ${plan.barrier}
    front = count * spread - front;
  }`;
  const code = `
${plan.head}
const count = ${plan.count}u;
const spread = ${plan.spread}u;
@group(0) @binding(0) var<storage, read> input: array<u32>;
@group(0) @binding(1) var<storage, read_write> output: array<u32>;
var<workgroup> tile: array<${plan.word}, ${plan.stages > 0 ? 2 : 1}u * count * spread + ${plan.spare}u>;
fn place(j: u32) -> u32 {
  return ((j % 16u) * (count / 16u) + j / 16u) * spread;
}
@compute @workgroup_size(${plan.shape})
fn main(
  @builtin(workgroup_id) group: vec3<u32>,
  @builtin(local_invocation_index) i: u32,
) {
  ${loop} {
    let at = group.x * count + j;
    ${plan.guard} { ${store('j * spread', plan.load)} }
  }
  ${plan.barrier}
  var front = 0u;
  ${plan.stages > 0 ? again : ''}
  ${loop} {
    output[group.x * count + j] = ${load('front + place(j)')};
  }
}
`;
  return { ...plan, code, groups: exchangeLength / plan.count / plan.pieces };
};

const transposeBase = {
  rows: 4096,
  columns: 1280,
  side: 16,
  lines: 16,
  word: 'f16',
  padding: 1,
  head: '',
  types: '',
  shape: '16, 16',
  ids: 'let x = local.x; let y = local.y;',
  tile: 'array<array<word, 17>, 16>',
  write: 'tile[y][x]',
  read: 'tile[x][y]',
  before: '',
  barrier: 'workgroupBarrier();',
  inside: 'if (row < rows && column < columns)',
  after: '',
};
const inOneRow = (step, words) => ({
  tile: `array<word, ${words}>`,
  write: `tile[y * ${step}u + x]`,
  read: `tile[x * ${step}u + y]`,
});
const twice = 'workgroupBarrier(); workgroupBarrier();';
export const transposes = {
  'as onnxruntime writes it': {},
  'its group in one row': {
    shape: '256',
    ids: 'let x = local.x % 16u; let y = local.x / 16u;',
  },
  'its tile in one row': inOneRow(16, 256),
  'no if around the store': { inside: '' },
  'its barrier twice': { barrier: twice },
  'storageBarrier with it': {
    barrier: 'workgroupBarrier(); storageBarrier();',
  },
  'a second barrier at the end': { after: 'workgroupBarrier();' },
};
const even = { tile: 'array<array<word, 16>, 32>' };
const inHalves = (rows) => ({
  types: `struct Halves {
  upper: array<array<word, 17>, 8>,
  lower: array<array<word, 17>, ${rows}>,
}`,
  tile: 'Halves',
  store: `if (y < 8u) {
      tile.upper[y][x] = input[row * columns + column];
    } else {
      tile.lower[y - 8u][x] = input[row * columns + column];
    }`,
  read: 'select(tile.lower[x % 8u][y], tile.upper[x % 8u][y], x < 8u)',
});
export const lastTransposes = {
  'as onnxruntime writes it': {},
  'no if around the store': { inside: '' },
  '16 x 16': { tile: 'array<array<word, 16>, 16>' },
  '16 x 16, no if': { tile: 'array<array<word, 16>, 16>', inside: '' },
  'one row, step of 17': inOneRow(17, 272),
  'one row, 16 values never used': inOneRow(16, 272),
  '16 x 32, half of it used': even,
  'one row, 240 values never used': inOneRow(16, 496),
  'a padding of 8': { tile: 'array<array<word, 24>, 16>' },
  'a padding of 8, in u32': {
    tile: 'array<array<word, 24>, 16>',
    word: 'u32',
  },
  'two arrays of 136 values': inHalves(8),
  'arrays of 136 and 272 values': inHalves(16),
  'rows 16 to 31 of 17 x 32': {
    tile: 'array<array<word, 17>, 32>',
    write: 'tile[y + 16u][x]',
    read: 'tile[x + 16u][y]',
  },
  'a barrier before the store': { before: 'workgroupBarrier();' },
  'both barriers twice': { before: 'workgroupBarrier();', barrier: twice },
  '16 x 32, an uneven loop of its own': {
    ...even,
    before: `for (var k = y * 16u + x; k < 272u; k += 256u) {
    tile[k / 16u][k % 16u] = 0;
  }
  workgroupBarrier();`,
  },
  'the form of 1.31.1': { side: 32, lines: 8 },
  'the form of 1.31.1, a padding of 4': { side: 32, lines: 8, padding: 4 },
  'the form of 1.31.1, a padding of 8': { side: 32, lines: 8, padding: 8 },
  'in u32': { word: 'u32' },
  'one group': { rows: 16, columns: 16 },
  '256 groups': { rows: 256, columns: 256 },
  'its waves read': {
    head: 'enable subgroups;',
    parameters:
      '@builtin(subgroup_size) size: u32, @builtin(subgroup_invocation_id) seat: u32,',
    waves: true,
    after:
      'waves[(group.y * 16u + y) * rows + group.x * 16u + x] = size * 1000u + seat;',
  },
  'as onnxruntime writes it, again': {},
};

const createHead = (plan) => `
${plan.word === 'f16' ? 'enable f16;' : ''}
${plan.head}
alias word = ${plan.word};
${plan.types}
@group(0) @binding(0) var<storage, read> input: array<word>;
@group(0) @binding(1) var<storage, read_write> output: array<word>;
${plan.waves ? '@group(0) @binding(2) var<storage, read_write> waves: array<u32>;' : ''}
const rows = ${plan.rows}u;
const columns = ${plan.columns}u;
`;
const createNewer = (plan) => `${createHead(plan)}
var<workgroup> tile: array<array<word, ${32 + plan.padding}>, 32>;
@compute @workgroup_size(32, 8)
fn main(
  @builtin(workgroup_id) group: vec3<u32>,
  @builtin(local_invocation_id) local: vec3<u32>,
) {
  let column = group.y * 32u + local.x;
  for (var j = 0u; j < 32u; j += 8u) {
    let row = group.x * 32u + local.y + j;
    if (row < rows && column < columns) {
      tile[local.y + j][local.x] = input[row * columns + column];
    }
  }
  workgroupBarrier();
  let to = group.x * 32u + local.x;
  for (var j = 0u; j < 32u; j += 8u) {
    let line = group.y * 32u + local.y + j;
    if (line < columns && to < rows) {
      output[line * rows + to] = tile[local.x][local.y + j];
    }
  }
}
`;
export const createTranspose = (change) => {
  const plan = { ...transposeBase, ...change };
  if (plan.side === 32) return { ...plan, code: createNewer(plan) };
  const code = `${createHead(plan)}
var<workgroup> tile: ${plan.tile};
@compute @workgroup_size(${plan.shape})
fn main(
  @builtin(workgroup_id) group: vec3<u32>,
  @builtin(local_invocation_id) local: vec3<u32>,
  ${plan.parameters ?? ''}
) {
  ${plan.ids}
  let row = group.x * 16u + y;
  let column = group.y * 16u + x;
  ${plan.before}
  ${plan.inside} {
    ${plan.store ?? `${plan.write} = input[row * columns + column];`}
  }
  ${plan.barrier}
  output[(group.y * 16u + y) * rows + group.x * 16u + x] = ${plan.read};
  ${plan.after}
}
`;
  return { ...plan, code };
};
