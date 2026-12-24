import { TextField } from '@mui/material';
import { getStandingFrequencyRange } from '@musetric/engine';
import { normalizeSpectrogramMaxFrequency } from '@musetric/spectrogram';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { engine } from '../../../../engine/engine.js';
import { useEngineStore } from '../../../../engine/useEngineStore.js';

export const MaxFrequencyField: FC = () => {
  const { t } = useTranslation();
  const maxFrequency = useEngineStore(
    (state) => getStandingFrequencyRange(state).maxFrequency,
  );

  return (
    <TextField
      key={maxFrequency}
      size='small'
      type='number'
      label={t('pages.project.settings.fields.maxFrequency.label')}
      defaultValue={maxFrequency}
      onBlur={(event) => {
        const rawValue = Number(event.target.value);
        if (Number.isNaN(rawValue) || rawValue === maxFrequency) return;

        const { minFrequency } = getStandingFrequencyRange(engine.store.get());
        const nextMaxFrequency = normalizeSpectrogramMaxFrequency(
          rawValue,
          minFrequency,
        );
        engine.view.chooseFrequencyRange({
          minFrequency,
          maxFrequency: nextMaxFrequency,
        });
      }}
      slotProps={{
        input: {
          onKeyDown: (event) => {
            if (event.key === 'Enter') {
              event.currentTarget.blur();
            }
          },
        },
      }}
    />
  );
};
