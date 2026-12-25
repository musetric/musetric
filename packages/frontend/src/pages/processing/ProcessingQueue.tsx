import { Stack, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { Reorder } from 'framer-motion';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../api/index.js';
import { QueryError } from '../../components/QueryView/QueryError.js';
import { ProcessingRow } from './ProcessingRow.js';
import { failed, finished, inOrder, queued } from './queue.js';
import { useQueueOrder } from './useQueueOrder.js';

export const ProcessingQueue: FC = () => {
  const { t } = useTranslation();
  const projectList = useQuery(endpoints.project.list());
  const { asked, reorder, beginDrag, endDrag } = useQueueOrder();
  const projects = projectList.data ?? [];
  const waiting = inOrder(queued(projects), asked);

  if (projectList.isError) {
    return <QueryError error={projectList.error} />;
  }

  const settled = [
    { title: t('pages.processing.failed'), items: failed(projects) },
    { title: t('pages.processing.finished'), items: finished(projects) },
  ];

  return (
    <Stack sx={{ gap: 3 }}>
      <Stack sx={{ gap: 1 }}>
        <Typography variant='h6'>{t('pages.processing.queue')}</Typography>
        {waiting.length === 0 && (
          <Typography variant='body2' sx={{ color: 'text.secondary' }}>
            {t('pages.processing.queueEmpty')}
          </Typography>
        )}
        <Reorder.Group
          axis='y'
          as='div'
          values={waiting.map((item) => item.id)}
          onReorder={reorder}
          style={{ display: 'grid', gap: '8px' }}
        >
          {waiting.map((projectItem) => (
            <Reorder.Item
              key={projectItem.id}
              value={projectItem.id}
              as='div'
              onDragStart={beginDrag}
              onDragEnd={endDrag}
            >
              <ProcessingRow projectItem={projectItem} draggable />
            </Reorder.Item>
          ))}
        </Reorder.Group>
      </Stack>
      {settled
        .filter((section) => section.items.length > 0)
        .map((section) => (
          <Stack key={section.title} sx={{ gap: 1 }}>
            <Typography variant='h6'>{section.title}</Typography>
            {section.items.map((projectItem) => (
              <ProcessingRow
                key={projectItem.id}
                projectItem={projectItem}
                draggable={false}
              />
            ))}
          </Stack>
        ))}
    </Stack>
  );
};
