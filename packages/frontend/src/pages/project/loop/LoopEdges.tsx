import { isLoopFixed } from '@musetric/engine';
import { useQuery } from '@tanstack/react-query';
import { type FC } from 'react';
import { useTranslation } from 'react-i18next';
import { endpoints } from '../../../api/index.js';
import { routes } from '../../../app/router/routes.js';
import { useEngineStore } from '../../../engine/useEngineStore.js';
import { PieceEdges, type PieceEdgesProps } from '../piece/PieceEdges.js';
import { type PieceEdge } from '../piece/pieceModel.js';
import { canStepLoop, stepLoop } from './loopActions.js';
import { loopPiece } from './loopPiece.js';

export type LoopEdgesProps = Pick<
  PieceEdgesProps,
  'arrowLift' | 'arrowsHidden'
>;

export const LoopEdges: FC<LoopEdgesProps> = (props) => {
  const { arrowLift, arrowsHidden } = props;
  const { projectId } = routes.project.useAssertMatch();
  const { t } = useTranslation();
  const subtitleQuery = useQuery(endpoints.subtitle.get(projectId));
  const subtitle = subtitleQuery.data ?? [];
  const looping = useEngineStore((state) => state.range !== undefined);
  const fixed = useEngineStore(isLoopFixed);
  const singing = useEngineStore((state) => state.loopTryPhase === 'writing');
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
      model={loopPiece}
      movable={!fixed}
      color={singing ? 'error.main' : 'primary.main'}
      arrowLift={arrowLift}
      arrowsHidden={arrowsHidden}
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
