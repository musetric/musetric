import { alpha, SvgIcon } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { type FC, useMemo } from 'react';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import {
  recordingWaveColumns,
  recordingWavePath,
} from './recordingWavePath.js';

export type RecordingWaveProps = {
  recordingId: number;
  active: boolean;
  height: number;
};

export const RecordingWave: FC<RecordingWaveProps> = (props) => {
  const { recordingId, active, height } = props;
  const { projectId } = routes.project.useAssertMatch();
  const wave = useQuery({
    ...endpoints.recording.wave(projectId, recordingId),
    refetchOnMount: 'always',
  });
  const path = useMemo(
    () => (wave.data ? recordingWavePath(wave.data, height) : ''),
    [wave.data, height],
  );

  return (
    <SvgIcon
      viewBox={`0 0 ${recordingWaveColumns - 1} ${height}`}
      preserveAspectRatio='none'
      aria-hidden
      sx={(theme) => ({
        display: 'block',
        width: '100%',
        height,
        fontSize: 'inherit',
        color: active
          ? theme.palette.text.primary
          : alpha(theme.palette.text.primary, 0.45),
      })}
    >
      {path && (
        <>
          <line
            x1='0'
            x2={recordingWaveColumns - 1}
            y1={height / 2}
            y2={height / 2}
            stroke='currentColor'
          />
          <path d={path} fill='currentColor' />
        </>
      )}
    </SvgIcon>
  );
};
