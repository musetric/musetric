import MenuIcon from '@mui/icons-material/Menu';
import { Box, IconButton, Menu, Tooltip } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useDropMenu } from '../../../components/window/useDropMenu.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { AudioSettingsMenuItem } from './AudioSettingsMenuItem.js';
import { MixdownMenuItem } from './MixdownMenuItem.js';
import { SpectrogramSettingsMenuItem } from './SpectrogramSettingsMenuItem.js';

export const ProjectHeaderMenu: FC = () => {
  const { t } = useTranslation();
  const realtimeFailed = useEngineStore(
    (state) => state.statuses.realtime === 'error',
  );
  const { openMenu, closeMenu, menuProps } = useDropMenu();

  return (
    <>
      <Tooltip title={t('pages.project.menu.title')}>
        <Box sx={{ display: 'flex' }}>
          <IconButton
            size='small'
            sx={{
              p: 0.5,
              '@media (any-pointer: coarse)': {
                width: 44,
                height: 44,
                mx: '-10px',
                '&::after': { content: '""', position: 'absolute', inset: 0 },
              },
            }}
            disabled={realtimeFailed}
            aria-label={t('pages.project.menu.title')}
            onClick={openMenu}
          >
            <MenuIcon fontSize='small' />
          </IconButton>
        </Box>
      </Tooltip>
      <Menu
        {...menuProps}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <MixdownMenuItem closeMenu={closeMenu} />
        <AudioSettingsMenuItem closeMenu={closeMenu} />
        <SpectrogramSettingsMenuItem closeMenu={closeMenu} />
      </Menu>
    </>
  );
};
