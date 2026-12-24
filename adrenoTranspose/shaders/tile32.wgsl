enable f16;
@group(0) @binding(0) var<storage, read> a: array<f16>;
@group(0) @binding(1) var<storage, read_write> output: array<f16>;
const rows = 51866u;
const columns = 1280u;
const tile_size = 16u;
var<workgroup> tile: array<array<f32, tile_size + 1>, tile_size>;
@compute @workgroup_size(tile_size, tile_size, 1)
fn main(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) local_id: vec3<u32>) {
  let input_col = group.y * tile_size + local_id.x;
  let input_row = group.x * tile_size + local_id.y;
  if (input_row < rows && input_col < columns) {
    tile[local_id.y][local_id.x] = f32(a[input_row * columns + input_col]);
  }
  workgroupBarrier();
  let output_col = group.x * tile_size + local_id.x;
  let output_row = group.y * tile_size + local_id.y;
  if (output_row < columns && output_col < rows) {
    output[output_row * rows + output_col] = f16(tile[local_id.x][local_id.y]);
  }
}
