import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

const usage = `usage: pnpm read:log <serial> [--development] [--out <file>]

  <serial>       the phone with USB debugging, as adb devices lists it; Musetric has to run there
  --development  reads the log of Musetric Dev instead of the published app
  --out <file>   where the log goes (default: musetric-log-<serial>.txt)`;

const publishedPort = 47206;
const developmentPort = 47205;

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    development: { type: 'boolean', default: false },
    out: { type: 'string' },
  },
});
if (positionals.length !== 1) {
  console.error(usage);
  process.exit(1);
}
const [serial] = positionals;
const devicePort = values.development ? developmentPort : publishedPort;
const out = resolve(values.out ?? `musetric-log-${serial}.txt`);

const adb = (...args: string[]) =>
  execFileSync('adb', ['-s', serial, ...args], { encoding: 'utf8' }).trim();

const port = adb('forward', 'tcp:0', `tcp:${devicePort}`);
try {
  const response = await fetch(`http://127.0.0.1:${port}/api/log`);
  if (!response.ok) {
    throw new Error(`the app answered with ${response.status}`);
  }
  const log = await response.text();
  writeFileSync(out, log);
  console.log(`${log.split('\n').length - 1} lines in ${out}`);
} catch (error) {
  console.error('Could not read the log; open Musetric on the phone', error);
  process.exitCode = 1;
} finally {
  adb('forward', '--remove', `tcp:${port}`);
}
