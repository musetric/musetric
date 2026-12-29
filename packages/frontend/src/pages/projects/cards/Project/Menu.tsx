import DeleteIcon from '@mui/icons-material/Delete';
import EditIcon from '@mui/icons-material/Edit';
import MoreVertIcon from '@mui/icons-material/MoreVert';
import {
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
} from '@mui/material';
import { type api } from '@musetric/api';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { routes } from '../../../../app/router/routes.js';
import { useDropMenu } from '../../../../components/window/useDropMenu.js';

export type ProjectCardMenuProps = {
  projectInfo: api.project.Item;
};
export const ProjectCardMenu: FC<ProjectCardMenuProps> = (props) => {
  const { projectInfo } = props;

  const { t } = useTranslation();

  const { open, openMenu, closeMenu, menuProps } = useDropMenu();

  return (
    <>
      <IconButton
        data-card-menu=''
        size='small'
        aria-label={t('pages.projects.cards.menu.title')}
        onClick={openMenu}
        sx={{
          opacity: open ? 1 : 0,
          transition: 'opacity 120ms linear',
          '@media (any-pointer: coarse)': {
            width: 44,
            height: 44,
            '&::after': { content: '""', position: 'absolute', inset: 0 },
          },
        }}
      >
        <MoreVertIcon fontSize='small' />
      </IconButton>
      <Menu
        {...menuProps}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
      >
        <MenuItem
          component={routes.projectsEdit.Link}
          params={{ projectId: projectInfo.id }}
          onClick={closeMenu}
        >
          <ListItemIcon>
            <EditIcon fontSize='small' />
          </ListItemIcon>
          <ListItemText primary={t('pages.projects.cards.menu.editProject')} />
        </MenuItem>
        <MenuItem
          component={routes.projectsDelete.Link}
          params={{ projectId: projectInfo.id }}
          onClick={closeMenu}
        >
          <ListItemIcon>
            <DeleteIcon fontSize='small' />
          </ListItemIcon>
          <ListItemText
            primary={t('pages.projects.cards.menu.deleteProject')}
          />
        </MenuItem>
      </Menu>
    </>
  );
};
