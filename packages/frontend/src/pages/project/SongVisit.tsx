import { type FC, type ReactNode, useLayoutEffect } from 'react';
import { useProjectStore } from './store.js';
import { keepVisit } from './visit/keepVisit.js';
import { visitSong } from './visitSong.js';

export type SongVisitProps = {
  projectId: number;
  children: ReactNode;
};

export const SongVisit: FC<SongVisitProps> = (props) => {
  const { projectId, children } = props;
  const visited = useProjectStore(
    (state) => state.visitedProjectId === projectId,
  );

  useLayoutEffect(() => {
    const leaveSong = visitSong(projectId);
    const endVisit = keepVisit(projectId);
    return () => {
      endVisit();
      leaveSong();
    };
  }, [projectId]);

  return visited ? <>{children}</> : undefined;
};
