import { zodResolver } from '@hookform/resolvers/zod';
import {
  Alert,
  Button,
  DialogActions,
  DialogContent,
  Stack,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type TFunction } from 'i18next';
import { type FC, useEffect } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { BusyButton } from '../../../components/BusyButton.js';
import { QueryError } from '../../../components/QueryView/QueryError.js';
import { DialogWindow } from '../../../components/window/DialogWindow.js';
import { NameField } from '../fields/Name/index.js';
import { nameValueSchema } from '../fields/Name/schema.js';
import { PreviewField } from '../fields/Preview/index.js';
import { previewValueSchema } from '../fields/Preview/schema.js';

const schema = (t: TFunction) =>
  z.object({
    name: nameValueSchema(t),
    preview: previewValueSchema().optional(),
  });

type FormValue = z.infer<ReturnType<typeof schema>>;

export type EditDialogProps = {
  projectId: number;
};
export const EditDialog: FC<EditDialogProps> = (props) => {
  const { projectId } = props;

  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const project = useQuery(endpoints.project.get(projectId));
  const edit = useMutation(endpoints.project.edit(queryClient, projectId));

  const {
    reset,
    control,
    handleSubmit,
    formState: { errors },
  } = useForm<FormValue>({
    resolver: zodResolver(schema(t)),
  });

  const savedName = project.data?.name;
  const savedPreviewUrl = project.data?.previewUrl;

  useEffect(() => {
    if (savedName === undefined) return;
    reset({ name: savedName, preview: { url: savedPreviewUrl } });
  }, [savedName, savedPreviewUrl, reset]);

  const close = () => {
    routes.home.navigate();
  };

  const onSubmit = (value: FormValue) => {
    const isNameChanged = value.name !== project.data?.name;
    const isPreviewChanged = value.preview?.url !== project.data?.previewUrl;
    edit.mutate(
      {
        name: isNameChanged ? value.name : undefined,
        preview: isPreviewChanged ? value.preview?.file : undefined,
        withoutPreview: isPreviewChanged ? !value.preview?.url : undefined,
      },
      { onSuccess: close },
    );
  };

  const renderContent = () => {
    if (project.isError) {
      return <QueryError error={project.error} />;
    }
    return (
      <Stack direction='column' sx={{ gap: 4, pt: 1 }}>
        <Controller
          name='preview'
          control={control}
          render={(controlProps) => {
            const { field } = controlProps;
            return (
              <PreviewField
                value={field.value}
                setValue={field.onChange}
                name={project.data?.name}
                loading={project.isPending}
              />
            );
          }}
        />
        <Controller
          name='name'
          control={control}
          render={(controlProps) => {
            const { field } = controlProps;
            return (
              <NameField
                value={field.value}
                setValue={field.onChange}
                error={errors.name?.message}
                readOnly={project.isPending || edit.isPending}
              />
            );
          }}
        />
        {edit.isError && (
          <Alert severity='error'>
            {t('pages.projects.dialogs.edit.failed')}
          </Alert>
        )}
      </Stack>
    );
  };

  return (
    <DialogWindow
      open
      title={t('pages.projects.dialogs.edit.title')}
      onSubmit={handleSubmit(onSubmit)}
      onClose={close}
    >
      <DialogContent
        sx={{
          display: 'flex',
          flexDirection: 'column',
          gap: 3,
        }}
      >
        {renderContent()}
      </DialogContent>
      <DialogActions>
        <Button color='primary' onClick={close} disabled={edit.isPending}>
          {t('pages.projects.dialogs.edit.cancel')}
        </Button>
        <BusyButton
          type='submit'
          disabled={!project.isSuccess}
          busy={edit.isPending}
          color='primary'
          variant='contained'
        >
          {t('pages.projects.dialogs.edit.save')}
        </BusyButton>
      </DialogActions>
    </DialogWindow>
  );
};
