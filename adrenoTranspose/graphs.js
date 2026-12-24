import { columns, rows } from './values.js';

const joined = (parts) => Uint8Array.from(parts.flatMap((part) => [...part]));
const varint = (value) => {
  const bytes = [];
  let rest = value;
  while (rest > 127) {
    bytes.push((rest % 128) + 128);
    rest = Math.floor(rest / 128);
  }
  return [...bytes, rest];
};
const number = (field, value) => joined([varint(field * 8), varint(value)]);
const message = (field, value) => {
  const body =
    typeof value === 'string' ? new TextEncoder().encode(value) : value;
  return joined([varint(field * 8 + 2), varint(body.length), body]);
};

const float16 = 10;
const tensor = (name, dims) => {
  const shape = joined(dims.map((dim) => message(1, number(1, dim))));
  const type = message(1, joined([number(1, float16), message(2, shape)]));
  return joined([message(1, name), message(2, type)]);
};
const node = (type, inputs, output) =>
  joined([
    ...inputs.map((name) => message(1, name)),
    message(2, output),
    message(3, `${type}_small`),
    message(4, type),
  ]);
const model = (name, nodes, inputs, output) => {
  const graph = joined([
    ...nodes.map((one) => message(1, one)),
    message(2, name),
    ...inputs.map((one) => message(11, one)),
    message(12, output),
  ]);
  const opset = joined([message(1, ''), number(2, 17)]);
  return joined([
    number(1, 8),
    message(2, 'musetric 1052 H14'),
    message(7, graph),
    message(8, opset),
  ]);
};

const embedding = tensor('E', [rows, columns]);
const turned = tensor('T', [columns, rows]);
const state = tensor('A', [4, 1, columns]);
const logits = tensor('L', [4, 1, rows]);
const transpose = node('Transpose', ['E'], 'T');
const product = node('MatMul', ['A', 'T'], 'L');
export const graphs = {
  transpose: model('transpose', [transpose], [embedding], turned),
  matmul: model('matmul', [product], [state, turned], logits),
  pair: model('pair', [transpose, product], [embedding, state], logits),
};
