import stretchWasmUrl from '@musetric/dsp/stretch.wasm?url';

export const compileStretch = async (): Promise<WebAssembly.Module> =>
  fetch(stretchWasmUrl)
    .then(async (response) => response.arrayBuffer())
    .then(WebAssembly.compile);
