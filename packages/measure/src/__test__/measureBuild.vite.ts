import { createHash } from 'node:crypto';
import { globSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePath, type Plugin } from 'vite';

const packageRoot = fileURLToPath(new URL('../..', import.meta.url));
const pageConfigPath = resolve(packageRoot, 'tsconfig.injected.json');
const hashLength = 16;

const injectedPath = (name: string) =>
  normalizePath(resolve(packageRoot, 'src/__test__/injected', `${name}.ts`));

export const hashMeasureSources = (): string => {
  const pageConfig: { include: string[] } = JSON.parse(
    readFileSync(pageConfigPath, 'utf8'),
  );
  const names = pageConfig.include
    .flatMap((pattern) =>
      globSync(pattern.replace('${configDir}/', ''), { cwd: packageRoot }),
    )
    .map(normalizePath)
    .toSorted((left, right) => (left < right ? -1 : 1));
  const hash = createHash('sha256');
  for (const name of names) {
    hash.update(`${name}\0`);
    hash.update(readFileSync(resolve(packageRoot, name)));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, hashLength);
};

const findInjected = (path: string, pagePath: string) => {
  if (path === pagePath) {
    return ['page'];
  }
  if (path.endsWith('/spectrogram.worker.ts')) {
    return ['requestWorker', 'spectrogramWorker'];
  }
  return path.endsWith('.worker.ts') ? ['requestWorker'] : [];
};

const createPlugin = (pageEntry: string): Plugin => {
  const pagePath = normalizePath(pageEntry);
  return {
    name: 'measure-build',
    config: () => ({
      define: {
        'import.meta.env.frontendMeasureSources':
          JSON.stringify(hashMeasureSources()),
      },
    }),
    transform: (code, id) => {
      const [path] = id.split('?');
      const injected = findInjected(path, pagePath);
      if (injected.length === 0) {
        return undefined;
      }
      return injected
        .map((name) => `import ${JSON.stringify(injectedPath(name))};`)
        .concat(code)
        .join('');
    },
  };
};

export const measureBuild = (pageEntry: string): Plugin[] =>
  process.env.frontendMeasure === 'true' ? [createPlugin(pageEntry)] : [];
