import { SvgIcon, type SvgIconProps } from '@mui/material';
import { type SpectrumPart } from '@musetric/engine';

const top = 3.5;
const height = 17;
const partHeight = height / 2;

export type SpectrumPartIconProps = SvgIconProps & {
  part: SpectrumPart;
};

export const SpectrumPartIcon = (props: SpectrumPartIconProps) => {
  const { part, ...iconProps } = props;

  return (
    <SvgIcon {...iconProps}>
      <rect
        x='3'
        y={top}
        width='18'
        height={height}
        rx='2'
        fill='currentColor'
        opacity={0.3}
      />
      <rect
        x='3'
        y={part === 'low' ? top + height - partHeight : top}
        width='18'
        height={part === 'whole' ? height : partHeight}
        rx='2'
        fill='currentColor'
      />
    </SvgIcon>
  );
};
