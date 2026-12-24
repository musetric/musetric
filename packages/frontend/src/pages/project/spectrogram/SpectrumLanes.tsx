import CheckRoundedIcon from '@mui/icons-material/CheckRounded';
import ExpandMoreRoundedIcon from '@mui/icons-material/ExpandMoreRounded';
import SwapVertRoundedIcon from '@mui/icons-material/SwapVertRounded';
import {
  Box,
  Divider,
  IconButton,
  ListItemIcon,
  ListItemText,
  Menu,
  MenuItem,
  ToggleButton,
  Tooltip,
} from '@mui/material';
import { getSpectrumPart, type SpectrumPart } from '@musetric/engine';
import { type SpectrogramExpandedLane } from '@musetric/spectrogram';
import { type FC, type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../engine/engine.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { SpectrumLanesIcon } from '../../../icons/SpectrumLanesIcon.js';
import { SpectrumPartIcon } from '../../../icons/SpectrumPartIcon.js';
import { useKeepFromGestures } from '../recording/useKeepFromGestures.js';
import { pictureLabelHeight } from '../visualization/pictureLabel.js';

const expandedLanes: SpectrogramExpandedLane[] = ['lead', 'recording', 'none'];
const parts: SpectrumPart[] = ['whole', 'low', 'high'];

type Choice = {
  key: string;
  label: string;
  icon: ReactNode;
  checked: boolean;
  choose: () => void;
};

export const SpectrumLanes: FC = () => {
  const { t } = useTranslation();
  const keepFromGestures = useKeepFromGestures();
  const expandedLane = useEngineStore((state) => state.expandedSpectrumLane);
  const shownPart = useEngineStore(getSpectrumPart);
  const [anchorEl, setAnchorEl] = useState<HTMLElement>();
  const labels: Record<SpectrogramExpandedLane, string> = {
    lead: t('pages.project.spectrum.lanes.lead'),
    recording: t('pages.project.spectrum.lanes.recording'),
    none: t('pages.project.spectrum.lanes.both'),
  };
  const partLabels: Record<SpectrumPart, string> = {
    whole: t('pages.project.spectrum.parts.whole'),
    low: t('pages.project.spectrum.parts.low'),
    high: t('pages.project.spectrum.parts.high'),
  };
  const title = t('pages.project.spectrum.lanes.title', {
    lanes: labels[expandedLane],
  });
  const otherLane = expandedLane === 'recording' ? 'lead' : 'recording';
  const swapLabel =
    otherLane === 'lead'
      ? t('pages.project.spectrum.lanes.showLead')
      : t('pages.project.spectrum.lanes.showRecording');

  const renderChoice = (choice: Choice) => (
    <MenuItem
      key={choice.key}
      role='menuitemradio'
      aria-checked={choice.checked}
      selected={choice.checked}
      onClick={() => {
        setAnchorEl(undefined);
        choice.choose();
      }}
    >
      <ListItemIcon>{choice.icon}</ListItemIcon>
      <ListItemText primary={choice.label} />
      {choice.checked && (
        <CheckRoundedIcon fontSize='small' color='primary' sx={{ ml: 2 }} />
      )}
    </MenuItem>
  );

  return (
    <>
      <Box ref={keepFromGestures} sx={{ display: 'flex', gap: 0.5 }}>
        <Tooltip title={title}>
          <Box
            sx={{
              display: 'flex',
              height: pictureLabelHeight,
              borderRadius: 1,
              bgcolor: 'background.default',
            }}
          >
            <ToggleButton
              size='small'
              color='primary'
              value='lanes'
              selected={anchorEl !== undefined}
              aria-label={title}
              aria-haspopup='menu'
              aria-expanded={anchorEl !== undefined}
              sx={{
                py: 0,
                px: 0.75,
                gap: 0.25,
                '@media (any-pointer: coarse)': {
                  '&::after': {
                    content: '""',
                    position: 'absolute',
                    inset: '-10px 0',
                  },
                },
              }}
              onClick={(event) => {
                setAnchorEl(event.currentTarget);
              }}
            >
              <SpectrumLanesIcon
                expandedLane={expandedLane}
                sx={{ fontSize: 14 }}
              />
              <ExpandMoreRoundedIcon sx={{ fontSize: 16 }} />
            </ToggleButton>
          </Box>
        </Tooltip>
        {expandedLane !== 'none' && (
          <Tooltip title={swapLabel}>
            <Box
              sx={{
                display: 'flex',
                height: pictureLabelHeight,
                borderRadius: 1,
                bgcolor: 'background.default',
              }}
            >
              <IconButton
                aria-label={swapLabel}
                sx={{
                  px: 0.75,
                  py: 0,
                  border: 1,
                  borderColor: 'divider',
                  borderRadius: 1,
                  color: 'text.primary',
                  '@media (any-pointer: coarse)': {
                    '&::after': {
                      content: '""',
                      position: 'absolute',
                      inset: '-10px 0',
                    },
                  },
                }}
                onClick={() => {
                  engine.view.setExpandedSpectrumLane(otherLane);
                }}
              >
                <SwapVertRoundedIcon sx={{ fontSize: 16 }} />
              </IconButton>
            </Box>
          </Tooltip>
        )}
      </Box>
      <Menu
        anchorEl={anchorEl}
        open={anchorEl !== undefined}
        onClose={() => {
          setAnchorEl(undefined);
        }}
      >
        {expandedLanes.map((lane) =>
          renderChoice({
            key: lane,
            label: labels[lane],
            icon: <SpectrumLanesIcon expandedLane={lane} fontSize='small' />,
            checked: lane === expandedLane,
            choose: () => {
              engine.view.setExpandedSpectrumLane(lane);
            },
          }),
        )}
        <Divider />
        {parts.map((part) =>
          renderChoice({
            key: part,
            label: partLabels[part],
            icon: <SpectrumPartIcon part={part} fontSize='small' />,
            checked: part === shownPart,
            choose: () => {
              engine.view.chooseSpectrumPart(part);
            },
          }),
        )}
      </Menu>
    </>
  );
};
