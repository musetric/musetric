import { isLoopFixed, isTryWriting } from '@musetric/engine';
import { useQuery } from '@tanstack/react-query';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { useEngineClock } from '../../../engine/enginePosition.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { PieceEdges, type PieceEdgesProps } from '../piece/PieceEdges.js';
import { type PieceEdge, type PieceModel } from '../piece/pieceModel.js';
import { canStepLoop, stepLoop } from './loopActions.js';
import { loopPiece } from './loopPiece.js';

export type LoopEdgesProps = Omit<
  PieceEdgesProps,
  'model' | 'steps' | 'movable' | 'color'
> & {
  model?: PieceModel;
};

export const LoopEdges: FC<LoopEdgesProps> = (props) => {
  const { model = loopPiece, ...edgesProps } = props;
  const { projectId } = routes.project.useAssertMatch();
  const { t } = useTranslation();
  const subtitleQuery = useQuery(endpoints.subtitle.get(projectId));
  const subtitle = subtitleQuery.data ?? [];
  const looping = useEngineStore((state) => state.range !== undefined);
  const fixed = useEngineStore(isLoopFixed);
  const singing = useEngineClock((clock, state) => isTryWriting(state, clock));
  const hasBefore = useEngineStore((state) =>
    canStepLoop(subtitle, state, 'from'),
  );
  const hasAfter = useEngineStore((state) =>
    canStepLoop(subtitle, state, 'to'),
  );

  if (!looping) {
    return undefined;
  }

  const getOnStep = (edge: PieceEdge) => () => {
    stepLoop(subtitle, edge);
  };
  const hasLines = subtitle.length > 0;

  return (
    <PieceEdges
      {...edgesProps}
      model={model}
      movable={!fixed}
      color={singing ? 'error.main' : 'primary.main'}
      steps={{
        from: {
          label: hasLines
            ? t('pages.project.loop.previousLine')
            : t('pages.project.loop.previousPart'),
          onStep: hasBefore ? getOnStep('from') : undefined,
        },
        to: {
          label: hasLines
            ? t('pages.project.loop.nextLine')
            : t('pages.project.loop.nextPart'),
          onStep: hasAfter ? getOnStep('to') : undefined,
        },
      }}
    />
  );
};
