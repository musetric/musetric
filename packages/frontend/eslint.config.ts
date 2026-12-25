import { type Config, config } from '@musetric/eslint-config';

const configs: Config = [
  ...config(),
  {
    files: ['src/**/*.tsx'],
    ignores: ['src/components/window/**'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@mui/material',
              importNames: [
                'Dialog',
                'DialogTitle',
                'Drawer',
                'Modal',
                'Popover',
                'SwipeableDrawer',
              ],
              message:
                'Open a window by a component of components/window: it gives the window its title and the cross in its corner',
            },
          ],
        },
      ],
    },
  },
];

export default configs;
