import PauseRoundedIcon from '@mui/icons-material/PauseRounded';
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import { IconButton, Slider, Stack, Typography } from '@mui/material';
import { type FC, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDuration } from '../../../common/formatDuration.js';

export type SongPlayerProps = {
  url: string;
};
export const SongPlayer: FC<SongPlayerProps> = (props) => {
  const { url } = props;
  const { t } = useTranslation();
  const audioRef = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      if (!audio) return;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    };
  }, []);

  return (
    <Stack direction='row' sx={{ alignItems: 'center', gap: 2 }}>
      <audio
        ref={audioRef}
        src={url}
        preload='metadata'
        onTimeUpdate={(event) => {
          setCurrentTime(event.currentTarget.currentTime);
        }}
        onLoadedMetadata={(event) => {
          const rawDuration = event.currentTarget.duration;
          setDuration(Number.isFinite(rawDuration) ? rawDuration : 0);
        }}
        onPlay={() => {
          setPlaying(true);
        }}
        onPause={() => {
          setPlaying(false);
        }}
      />
      <IconButton
        size='small'
        aria-label={
          playing
            ? t('pages.projects.songPlayer.pause')
            : t('pages.projects.songPlayer.play')
        }
        onClick={() => {
          const audio = audioRef.current;
          if (!audio) return;
          if (audio.paused) void audio.play();
          else audio.pause();
        }}
      >
        {playing ? <PauseRoundedIcon /> : <PlayArrowRoundedIcon />}
      </IconButton>
      <Slider
        size='small'
        sx={{ flex: 1 }}
        min={0}
        max={duration || 1}
        value={currentTime}
        onChange={(_, value) => {
          if (!audioRef.current) return;
          audioRef.current.currentTime = value;
          setCurrentTime(value);
        }}
      />
      <Typography
        variant='caption'
        sx={{ color: 'text.secondary', width: 72, textAlign: 'right' }}
      >
        {`${formatDuration(currentTime)} / ${formatDuration(duration)}`}
      </Typography>
    </Stack>
  );
};
