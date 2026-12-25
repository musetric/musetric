import { TextField } from '@mui/material';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { type NameValue } from './schema.js';

export type NameFieldProps = {
  value?: NameValue;
  setValue: (value?: NameValue) => void;
  error?: string;
  readOnly?: boolean;
};
export const NameField: FC<NameFieldProps> = (props) => {
  const { value, setValue, readOnly, error } = props;

  const { t } = useTranslation();

  return (
    <TextField
      value={value ?? ''}
      size='small'
      fullWidth
      label={t('pages.projects.fields.name.label')}
      error={!!error}
      helperText={error}
      slotProps={{
        inputLabel: {
          shrink: true,
        },
        input: {
          readOnly,
          sx: { color: readOnly ? 'text.disabled' : 'text.primary' },
        },
      }}
      onChange={(event) => {
        setValue(event.target.value);
      }}
    />
  );
};
