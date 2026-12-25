import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import { stripTypeScriptTypes } from 'node:module';
import path from 'node:path';

const here = import.meta.dirname;
const port = Number(process.env.PORT ?? 4766);
const given = process.argv.slice(2);
const packageOf = (folder) => {
  const places = [
    folder,
    path.join(folder, 'packages/ai/node_modules/onnxruntime-web'),
    path.join(folder, 'node_modules/onnxruntime-web'),
  ];
  const found = places.find((place) =>
    fs.existsSync(path.join(place, 'dist/ort.webgpu.bundle.min.mjs')),
  );
  if (!found)
    throw new Error(`no onnxruntime-web in ${folder}, run pnpm install there`);
  return {
    folder: found,
    version: JSON.parse(
      fs.readFileSync(path.join(found, 'package.json'), 'utf8'),
    ).version,
  };
};
const packages = given.map(packageOf);
if (!packages.some(({ version }) => version === '1.30.0'))
  packages.unshift(packageOf(path.dirname(here)));
if (!packages.some(({ version }) => version === '1.30.0'))
  throw new Error('onnxruntime-web 1.30.0 is needed');

const types = {
  html: 'text/html',
  js: 'text/javascript',
  mjs: 'text/javascript',
  wasm: 'application/wasm',
  wgsl: 'text/plain',
};
const files = new Map([['/', path.join(here, 'index.html')]]);
for (const name of [
  'main.js',
  'graphs.js',
  'values.js',
  'own.html',
  'own.js',
  'reference.js',
  'exchange.js',
])
  files.set(`/${name}`, path.join(here, name));
const sourceOf = (pathname) => {
  if (!/^\/packages\/\w+\/src\/[\w./]+\.js$/.test(pathname)) return undefined;
  const file = path.join(path.dirname(here), pathname.replace(/\.js$/, '.ts'));
  return fs.existsSync(file) ? file : undefined;
};
for (const name of fs.readdirSync(path.join(here, 'shaders')))
  files.set(`/shaders/${name}`, path.join(here, 'shaders', name));
const told = [];
for (const { folder, version } of packages) {
  for (const name of [
    'ort.webgpu.bundle.min.mjs',
    'ort-wasm-simd-threaded.asyncify.wasm',
  ]) {
    const file = path.join(folder, 'dist', name);
    files.set(`/ort/${version}/${name}`, file);
    told.push(
      `onnxruntime-web ${version} ${name}: sha256 ${crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16)}`,
    );
  }
}

const adb = async (...words) =>
  new Promise((resolve, reject) => {
    execFile('adb', ['shell', ...words], { timeout: 5000 }, (error, text) =>
      error ? reject(error) : resolve(text),
    );
  });
const readHeat = async () => {
  if (process.env.NO_ADB) return { known: false, why: 'adb is not asked' };
  try {
    const thermal = await adb('dumpsys', 'thermalservice');
    const battery = await adb('dumpsys', 'battery');
    const status = thermal.match(/Thermal Status: (\d+)/)?.[1];
    if (status === undefined)
      return { known: false, why: 'no thermal status in the answer of adb' };
    const current = thermal.slice(
      Math.max(0, thermal.indexOf('Current temperatures')),
    );
    const skin = current.match(/mValue=([\d.]+), mType=3\b/)?.[1];
    const tenths = battery.match(/temperature: (\d+)/)?.[1];
    return {
      known: true,
      status: Number(status),
      skin: skin && Number(skin),
      battery: tenths && Number(tenths) / 10,
    };
  } catch (error) {
    return {
      known: false,
      why: error.code === 'ENOENT' ? 'adb is not found' : 'adb gave no answer',
    };
  }
};

const zeroing = 'VK_KHR_zero_initialize_workgroup_memory';
const readDriver = async () => {
  if (process.env.NO_ADB) return ['not known, adb is not asked'];
  try {
    const text = await adb('cmd', 'gpu', 'vkjson');
    const { devices } = JSON.parse(text.slice(text.indexOf('{')));
    return devices.flatMap((device) => {
      const { deviceName, apiVersion, driverVersion } = device.properties;
      const has = device.extensions.some(
        ({ extensionName }) => extensionName === zeroing,
      );
      const info = JSON.stringify(device).match(/"driverInfo":"([^"]*)"/)?.[1];
      const hex = (value) => `0x${Number(value).toString(16)}`;
      return [
        `${deviceName}, Vulkan ${hex(apiVersion)}, driver ${hex(driverVersion)}, ${info ?? 'no driverInfo'}`,
        `${zeroing}: ${has ? 'yes' : 'no'}`,
      ];
    });
  } catch (error) {
    return [
      `not known, ${error.code === 'ENOENT' ? 'adb is not found' : 'no answer that can be read'}`,
    ];
  }
};

fs.mkdirSync(path.join(here, 'reports'), { recursive: true });
let report;
const serve = async (request, response) => {
  const { pathname, searchParams } = new URL(request.url, 'http://localhost');
  const answer = (code, type, body) =>
    response
      .writeHead(code, { 'content-type': type, 'cache-control': 'no-store' })
      .end(body);
  if (request.method === 'POST' && pathname === '/report') {
    let text = '';
    request.setEncoding('utf8');
    for await (const part of request) text += part;
    if (report === undefined) {
      report = path.join(
        here,
        'reports',
        `${searchParams.get('page') === 'own' ? 'own' : 'proof'}-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`,
      );
      console.log(`writing ${path.relative(process.cwd(), report)}`);
    }
    fs.appendFileSync(report, text);
    process.stdout.write(text);
    return answer(200, 'text/plain', 'written');
  }
  if (request.method === 'POST' && pathname === '/end') {
    answer(200, 'text/plain', 'ended');
    console.log(`the report is whole: ${path.relative(process.cwd(), report)}`);
    report = undefined;
    if (process.env.ONCE) server.close(() => process.exit(0));
    return undefined;
  }
  if (pathname === '/heat')
    return answer(200, 'application/json', JSON.stringify(await readHeat()));
  if (pathname === '/driver')
    return answer(200, 'application/json', JSON.stringify(await readDriver()));
  if (pathname === '/facts')
    return answer(
      200,
      'application/json',
      JSON.stringify({
        told,
        versions: packages.map(({ version }) => version),
      }),
    );
  if (pathname === '/empty.js')
    return answer(200, 'text/javascript', 'export {};');
  const source = sourceOf(pathname);
  if (source)
    return answer(
      200,
      'text/javascript',
      stripTypeScriptTypes(fs.readFileSync(source, 'utf8')),
    );
  const file = files.get(pathname);
  if (request.method !== 'GET' || !file)
    return answer(404, 'text/plain', 'not here');
  return answer(
    200,
    types[path.extname(file).slice(1)] ?? 'text/plain',
    fs.readFileSync(file),
  );
};
const server = http.createServer((request, response) => {
  serve(request, response).catch((error) => {
    console.error(`${request.method} ${request.url}: ${error.stack}`);
    if (!response.headersSent) response.writeHead(500);
    response.end();
  });
});
server.listen(port, '127.0.0.1', () =>
  console.log(`http://localhost:${port}/ is ready`),
);
