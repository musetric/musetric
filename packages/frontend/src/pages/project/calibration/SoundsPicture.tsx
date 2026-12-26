import VolumeOffRoundedIcon from '@mui/icons-material/VolumeOffRounded';
import VolumeUpRoundedIcon from '@mui/icons-material/VolumeUpRounded';
import { Box, Button, Stack } from '@mui/material';
import { type FC, type ReactNode } from 'react';

export type PictureSound = {
  name: string;
  color: string;
  heard: boolean;
  onPress?: () => void;
};

export type SoundsPictureProps = {
  sounds?: readonly [PictureSound, PictureSound];
  children: ReactNode;
};

export const SoundsPicture: FC<SoundsPictureProps> = (props) => {
  const { sounds, children } = props;

  return (
    <Stack
      sx={{
        height: '100%',
        borderRadius: 2,
        overflow: 'hidden',
        bgcolor: 'common.black',
      }}
    >
      {sounds && (
        <Stack
          direction='row'
          sx={{ flex: 'none', height: 36, justifyContent: 'space-between' }}
        >
          {sounds.map((sound) => (
            <Button
              key={sound.name}
              size='small'
              aria-pressed={sound.heard}
              disabled={!sound.onPress}
              startIcon={
                sound.heard ? <VolumeUpRoundedIcon /> : <VolumeOffRoundedIcon />
              }
              onClick={sound.onPress}
              sx={{
                px: 2.5,
                color: sound.heard ? sound.color : 'text.disabled',
              }}
            >
              {sound.name}
            </Button>
          ))}
        </Stack>
      )}
      <Box
        sx={{
          position: 'relative',
          flex: '1 1 0',
          minHeight: 0,
          display: 'grid',
          placeItems: 'center',
        }}
      >
        {children}
      </Box>
    </Stack>
  );
};
