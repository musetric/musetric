import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { type PieceEdge, type PieceStep } from '../piece/pieceModel.js';
import { canStepLoop, stepLoop } from './loopActions.js';

export const useLoopSteps = (): Record<PieceEdge, PieceStep> => {
  const { projectId } = routes.project.useAssertMatch();
  const { t } = useTranslation();
  const subtitleQuery = useQuery(endpoints.subtitle.get(projectId));
  const subtitle = subtitleQuery.data ?? [];
  const hasBefore = useEngineStore((state) =>
    canStepLoop(subtitle, state, 'from'),
  );
  const hasAfter = useEngineStore((state) =>
    canStepLoop(subtitle, state, 'to'),
  );
  const hasLines = subtitle.length > 0;

  return {
    from: {
      label: hasLines
        ? t('pages.project.loop.previousLine')
        : t('pages.project.loop.previousPart'),
      onStep: hasBefore
        ? () => {
            stepLoop(subtitle, 'from');
          }
        : undefined,
    },
    to: {
      label: hasLines
        ? t('pages.project.loop.nextLine')
        : t('pages.project.loop.nextPart'),
      onStep: hasAfter
        ? () => {
            stepLoop(subtitle, 'to');
          }
        : undefined,
    },
  };
};
