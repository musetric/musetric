import stretchWasmUrl from '@musetric/dsp/stretch.wasm?url';

export type CompileStretch = () => Promise<WebAssembly.Module>;

export const createStretchCompiler = (): CompileStretch => {
  let compiling: Promise<WebAssembly.Module> | undefined = undefined;
  return async () => {
    compiling ??= fetch(stretchWasmUrl)
      .then(async (response) => response.arrayBuffer())
      .then(WebAssembly.compile)
      .catch((error: unknown) => {
        compiling = undefined;
        throw error;
      });
    return compiling;
  };
};
