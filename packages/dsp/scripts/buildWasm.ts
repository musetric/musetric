import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDirectory = join(dirname(fileURLToPath(import.meta.url)), '..');
const workspace = join(packageDirectory, '..', 'server');
const output = join(packageDirectory, 'dist');
const target = 'wasm32-unknown-unknown';

const sources = [
  ...readdirSync(join(packageDirectory, 'src'), {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name)),
  join(packageDirectory, 'Cargo.toml'),
  fileURLToPath(import.meta.url),
  join(workspace, 'Cargo.toml'),
  join(workspace, 'Cargo.lock'),
  join(workspace, 'rust-toolchain.toml'),
  join(workspace, '.cargo', 'config.toml'),
]
  .map((path) => ({
    path,
    name: relative(packageDirectory, path).replaceAll('\\', '/'),
  }))
  .sort((one, other) => one.name.localeCompare(other.name));
const digest = createHash('sha256');
for (const { path, name } of sources) {
  digest.update(`${name}\0`);
  digest.update(readFileSync(path));
  digest.update('\0');
}
const inputs = digest.digest('hex');

if (process.argv[2] === '--inputs') {
  console.log(inputs);
  process.exit(0);
}

const lockedVersion = (name: string): string => {
  const lock = readFileSync(join(workspace, 'Cargo.lock'), 'utf8');
  const found = new RegExp(`name = "${name}"\\nversion = "([^"]+)"`).exec(lock);
  if (!found) {
    throw new Error(`${name} is not in packages/server/Cargo.lock`);
  }
  return found[1];
};

const modules = [
  { name: 'capture', features: ['web-capture'] },
  { name: 'decode', features: ['web-decode'] },
  { name: 'songs', features: ['opus', 'songs', 'web-decode'] },
  { name: 'stretch', features: ['web-stretch'] },
];

const requested = process.argv.slice(2);
const unknown = requested.filter(
  (name) => !modules.some((module) => module.name === name),
);
if (unknown.length > 0) {
  throw new Error(`@musetric/dsp has no module ${unknown.join(', ')}`);
}
const wanted =
  requested.length === 0
    ? modules
    : modules.filter((module) => requested.includes(module.name));

const stampOf = (name: string): string => join(output, `${name}.inputs`);
const filesOf = (name: string): string[] =>
  [`${name}.js`, `${name}.d.ts`, `${name}_bg.wasm`, `${name}_bg.wasm.d.ts`].map(
    (file) => join(output, file),
  );
const stampFor = (features: string[]): string =>
  `${inputs} ${features.join(',')}\n`;
const isBuilt = (module: (typeof modules)[number]): boolean => {
  const { name, features } = module;
  return (
    filesOf(name).every(existsSync) &&
    existsSync(stampOf(name)) &&
    readFileSync(stampOf(name), 'utf8') === stampFor(features)
  );
};

const stale = wanted.filter((module) => !isBuilt(module));
if (stale.length === 0) {
  console.log(
    `@musetric/dsp: ${wanted.map((module) => module.name).join(', ')} already built from these sources`,
  );
  process.exit(0);
}

const bindgen = lockedVersion('wasm-bindgen');
const installed = execFileSync('wasm-bindgen', ['--version'], {
  encoding: 'utf8',
}).trim();
if (installed !== `wasm-bindgen ${bindgen}`) {
  throw new Error(
    `Found ${installed}, need ${bindgen}: cargo install wasm-bindgen-cli --version ${bindgen} --locked`,
  );
}

for (const { name, features } of stale) {
  for (const file of [stampOf(name), ...filesOf(name)]) {
    rmSync(file, { force: true });
  }
  execFileSync(
    'cargo',
    [
      'rustc',
      '--release',
      '--locked',
      '--package',
      'musetric-dsp',
      '--lib',
      '--target',
      target,
      '--crate-type',
      'cdylib',
      '--no-default-features',
      '--features',
      features.join(','),
    ],
    { cwd: workspace, stdio: 'inherit' },
  );
  execFileSync(
    'wasm-bindgen',
    [
      '--target',
      'web',
      '--out-dir',
      output,
      '--out-name',
      name,
      join(workspace, 'target', target, 'release', 'musetric_dsp.wasm'),
    ],
    { stdio: 'inherit' },
  );
  writeFileSync(stampOf(name), stampFor(features));
}
