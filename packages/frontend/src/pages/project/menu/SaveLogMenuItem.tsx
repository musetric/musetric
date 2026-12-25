import { ListItemText, MenuItem } from '@mui/material';
import { isRecording } from '@musetric/engine';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { saveLog } from '../../../log/saveLog.js';

export type SaveLogMenuItemProps = {
  closeMenu: () => void;
};

export const SaveLogMenuItem: FC<SaveLogMenuItemProps> = (props) => {
  const { t } = useTranslation();
  const recording = useEngineStore(isRecording);

  return (
    <MenuItem
      disabled={recording}
      onClick={() => {
        props.closeMenu();
        void saveLog();
      }}
    >
      <ListItemText primary={t('pages.project.menu.saveLog')} />
    </MenuItem>
  );
};
