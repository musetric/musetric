import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { endpoints } from '../../api/index.js';

export type QueueOrder = {
  asked: number[];
  reorder: (projectIds: number[]) => void;
  beginDrag: () => void;
  endDrag: () => void;
};

export const useQueueOrder = (): QueueOrder => {
  const queryClient = useQueryClient();
  const order = useMutation(endpoints.processing.order(queryClient));
  const [asked, setAsked] = useState<number[]>([]);
  const draggedRef = useRef<number[]>(undefined);

  const send = (projectIds: number[]) => {
    order.mutate(
      { projectIds },
      {
        onSettled: () => {
          if (!draggedRef.current?.length) {
            setAsked([]);
          }
        },
      },
    );
  };

  return {
    asked,
    reorder: (projectIds) => {
      setAsked(projectIds);
      if (draggedRef.current) {
        draggedRef.current = projectIds;
      } else {
        send(projectIds);
      }
    },
    beginDrag: () => {
      draggedRef.current = [];
    },
    endDrag: () => {
      const dragged = draggedRef.current;
      draggedRef.current = undefined;
      if (dragged?.length) {
        send(dragged);
      }
    },
  };
};
