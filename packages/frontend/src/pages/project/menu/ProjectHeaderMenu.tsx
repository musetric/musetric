import MenuIcon from '@mui/icons-material/Menu';
import { IconButton, Menu, Tooltip } from '@mui/material';
import { type FC, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { AudioSettingsMenuItem } from './AudioSettingsMenuItem.js';
import { MixdownMenuItem } from './MixdownMenuItem.js';
import { SaveLogMenuItem } from './SaveLogMenuItem.js';
import { SpectrogramSettingsMenuItem } from './SpectrogramSettingsMenuItem.js';

export const ProjectHeaderMenu: FC = () => {
  const { t } = useTranslation();
  const realtimeFailed = useEngineStore(
    (state) => state.statuses.realtime === 'error',
  );
  const [anchorEl, setAnchorEl] = useState<HTMLButtonElement>();

  return (
    <>
      <Tooltip title={t('pages.project.menu.title')}>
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
          onClick={(event) => {
            setAnchorEl(event.currentTarget);
          }}
        >
          <MenuIcon fontSize='small' />
        </IconButton>
      </Tooltip>
      <Menu
        anchorEl={anchorEl}
        open={Boolean(anchorEl)}
        onClose={() => setAnchorEl(undefined)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <MixdownMenuItem
          closeMenu={() => {
            setAnchorEl(undefined);
          }}
        />
        <AudioSettingsMenuItem
          closeMenu={() => {
            setAnchorEl(undefined);
          }}
        />
        <SpectrogramSettingsMenuItem
          closeMenu={() => {
            setAnchorEl(undefined);
          }}
        />
        <SaveLogMenuItem
          closeMenu={() => {
            setAnchorEl(undefined);
          }}
        />
      </Menu>
    </>
  );
};
