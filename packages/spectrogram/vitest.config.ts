import { playwright } from '@vitest/browser-playwright';
import { defaultClientConditions, defaultServerConditions } from 'vite';
import { defineConfig } from 'vitest/config';

const hasGpu = process.platform !== 'linux';

export default defineConfig({
  resolve: {
    conditions: defaultClientConditions.concat('monorepo'),
  },
  ssr: {
    resolve: {
      conditions: defaultServerConditions.concat('monorepo'),
    },
  },
  test: {
    dir: 'src',
    exclude: hasGpu ? [] : ['**/fundamentalFrequency/**', '**/comparison/**'],
    browser: {
      enabled: hasGpu,
      headless: true,
      provider: playwright({
        launchOptions: {
          channel: 'chromium',
          args: [
            '--enable-unsafe-webgpu',
            '--disable-webgpu-blocklist',
            '--ignore-gpu-blocklist',
            '--force_high_performance_gpu',
          ],
        },
        contextOptions: {
          colorScheme: 'dark',
        },
      }),
      instances: [{ browser: 'chromium' }],
    },
  },
});
