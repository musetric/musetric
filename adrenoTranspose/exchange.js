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
};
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
  'the store under an if': { guard: 'if (at < arrayLength(&input))' },
  'a tile of atomics': { word: 'atomic<u32>' },
  'in 32 dispatches of 480 groups': { pieces: 32 },
};

export const createExchange = (name) => {
  const plan = { ...base, ...exchanges[name] };
  const atomic = plan.word !== 'u32';
  const store = (place, value) =>
    atomic
      ? `atomicStore(&tile[${place}], ${value});`
      : `tile[${place}] = ${value};`;
  const load = (place) =>
    atomic ? `atomicLoad(&tile[${place}])` : `tile[${place}]`;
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
var<workgroup> tile: array<${plan.word}, ${plan.stages > 0 ? 2 : 1}u * count * spread>;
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
  shape: '16, 16',
  ids: 'let x = local.x; let y = local.y;',
  tile: 'array<array<f16, 17>, 16>',
  write: 'tile[y][x]',
  read: 'tile[x][y]',
  barrier: 'workgroupBarrier();',
  inside: 'if (row < rows && column < columns)',
  after: '',
};
export const transposes = {
  'as onnxruntime writes it': {},
  'its group in one row': {
    shape: '256',
    ids: 'let x = local.x % 16u; let y = local.x / 16u;',
  },
  'its tile in one row': {
    tile: 'array<f16, 256>',
    write: 'tile[y * 16u + x]',
    read: 'tile[x * 16u + y]',
  },
  'no if around the store': { inside: '' },
  'its barrier twice': { barrier: 'workgroupBarrier(); workgroupBarrier();' },
  'storageBarrier with it': {
    barrier: 'workgroupBarrier(); storageBarrier();',
  },
  'a second barrier at the end': { after: 'workgroupBarrier();' },
};
export const transposeShape = { rows: 4096, columns: 1280 };

export const createTranspose = (name) => {
  const plan = { ...transposeBase, ...transposes[name] };
  return `
enable f16;
@group(0) @binding(0) var<storage, read> input: array<f16>;
@group(0) @binding(1) var<storage, read_write> output: array<f16>;
const rows = ${transposeShape.rows}u;
const columns = ${transposeShape.columns}u;
var<workgroup> tile: ${plan.tile};
@compute @workgroup_size(${plan.shape})
fn main(
  @builtin(workgroup_id) group: vec3<u32>,
  @builtin(local_invocation_id) local: vec3<u32>,
) {
  ${plan.ids}
  let row = group.x * 16u + y;
  let column = group.y * 16u + x;
  ${plan.inside} {
    ${plan.write} = input[row * columns + column];
  }
  ${plan.barrier}
  output[(group.y * 16u + y) * rows + group.x * 16u + x] = ${plan.read};
  ${plan.after}
}
`;
};
