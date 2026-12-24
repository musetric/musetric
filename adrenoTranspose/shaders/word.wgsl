enable f16;
@group(0) @binding(0) var<storage, read> a: array<f16>;
@group(0) @binding(1) var<storage, read_write> output: array<u32>;
const rows = 51866u;
const columns = 1280u;
const tile_size = 16u;
var<workgroup> tile: array<array<f16, tile_size + 1>, tile_size>;
@compute @workgroup_size(tile_size, tile_size, 1)
fn main(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) local_id: vec3<u32>) {
  let input_col = group.y * tile_size + local_id.x;
  let input_row = group.x * tile_size + local_id.y;
  if (input_row < rows && input_col < columns) {
    tile[local_id.y][local_id.x] = a[input_row * columns + input_col];
  }
  workgroupBarrier();
  let left = local_id.x * 2u;
  let output_col = group.x * tile_size + left;
  let output_row = group.y * tile_size + local_id.y;
  if (local_id.x < tile_size / 2u && output_row < columns && output_col < rows) {
    output[(output_row * rows + output_col) / 2u] = bitcast<u32>(vec2<f16>(tile[left][local_id.y], tile[left + 1u][local_id.y]));
  }
}
