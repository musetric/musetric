import { api } from '@musetric/api';
import {
  createChangeName,
  requestWithAxios,
  subscribeEventSource,
} from '@musetric/api/dom';
import { type QueryClient, queryOptions } from '@tanstack/react-query';
import axios from 'axios';
import { isMissing, keepAsking } from '../keepAsking.js';
import { tellProcessingFailure } from '../processingFailure.js';
import { mutationOptions } from '../queryClient.js';

export const list = () => {
  const queryKey = ['project', 'list'];
  return queryOptions({
    ...keepAsking(queryKey),
    queryKey,
    queryFn: async (context) =>
      requestWithAxios(axios, api.project.list.base, {
        signal: context.signal,
      }),
  });
};

export const get = (projectId: number) => {
  const queryKey = ['project', 'get', projectId];
  return queryOptions({
    ...keepAsking(queryKey),
    queryKey,
    queryFn: async (context) =>
      requestWithAxios(axios, api.project.get.base, {
        params: { projectId },
        signal: context.signal,
      }),
  });
};

export const subscribeToStatus = (queryClient: QueryClient) => {
  const resync = (): void => {
    void queryClient.invalidateQueries({ queryKey: ['project'] });
  };
  const resyncWhenVisible = (): void => {
    if (document.visibilityState === 'visible') {
      resync();
    }
  };
  const applyStatus = (event: api.project.status.Event): void => {
    const applyEvent = (projectItem: api.project.Item): api.project.Item => ({
      ...projectItem,
      processing: event.processing,
    });

    queryClient.setQueryData(list().queryKey, (projects) => {
      if (!projects) {
        return projects;
      }
      return projects.map((projectItem) =>
        projectItem.id === event.projectId
          ? applyEvent(projectItem)
          : projectItem,
      );
    });

    queryClient.setQueryData(get(event.projectId).queryKey, (projectItem) => {
      if (!projectItem) {
        return projectItem;
      }
      return applyEvent(projectItem);
    });

    if (event.processing.done) {
      void queryClient.invalidateQueries({
        queryKey: get(event.projectId).queryKey,
      });
      void queryClient.invalidateQueries({ queryKey: list().queryKey });
    }
  };
  const listen = () =>
    subscribeEventSource(api.project.status.event, applyStatus, resync);

  let stopListening = listen();
  const freeze = (): void => {
    stopListening();
  };
  const resume = (): void => {
    stopListening = listen();
  };
  document.addEventListener('visibilitychange', resyncWhenVisible);
  document.addEventListener('freeze', freeze);
  document.addEventListener('resume', resume);
  return () => {
    document.removeEventListener('visibilitychange', resyncWhenVisible);
    document.removeEventListener('freeze', freeze);
    document.removeEventListener('resume', resume);
    stopListening();
  };
};

export const isUnsupportedSong = (error: unknown): boolean =>
  axios.isAxiosError(error) &&
  error.response?.status === axios.HttpStatusCode.UnsupportedMediaType;

const describeFile = (file?: File) =>
  file && [file.name, file.size, file.lastModified];

export const create = (queryClient: QueryClient) => {
  const unanswered = new Map<string, string>();
  return mutationOptions({
    mutationKey: ['project', 'create'],
    mutationFn: async (data: api.project.create.Request) => {
      const asked = JSON.stringify([
        data.name,
        describeFile(data.song),
        describeFile(data.preview),
      ]);
      const changeName = unanswered.get(asked) ?? createChangeName();
      unanswered.set(asked, changeName);
      try {
        const newProject = await requestWithAxios(
          axios,
          api.project.create.base,
          { data, changeName },
        );
        unanswered.delete(asked);
        return newProject;
      } catch (error) {
        if (axios.isAxiosError(error) && error.response) {
          unanswered.delete(asked);
        }
        throw error;
      }
    },
    onSuccess: (newProject) => {
      queryClient.setQueryData(list().queryKey, (projects = []) => [
        newProject,
        ...projects,
      ]);
    },
  });
};

export const edit = (queryClient: QueryClient, projectId: number) =>
  mutationOptions({
    mutationKey: ['project', 'edit', projectId],
    mutationFn: async (data: api.project.edit.Request) =>
      requestWithAxios(axios, api.project.edit.base, {
        params: { projectId },
        data,
      }),
    onSuccess: (newProject) => {
      queryClient.setQueryData(list().queryKey, (projects) =>
        projects?.map((x) => (x.id === newProject.id ? newProject : x)),
      );
    },
  });

export const retry = (queryClient: QueryClient, projectId: number) =>
  mutationOptions({
    ...tellProcessingFailure(() => 'retry'),
    mutationKey: ['project', 'retry', projectId],
    scope: { id: `project-retry-${projectId}` },
    mutationFn: async (data: api.project.retry.Request) =>
      requestWithAxios(axios, api.project.retry.base, {
        params: { projectId },
        data,
      }),
    onSuccess: (project) => {
      queryClient.setQueryData(get(projectId).queryKey, project);
      queryClient.setQueryData(list().queryKey, (projects) =>
        projects?.map((item) => (item.id === project.id ? project : item)),
      );
    },
  });

export const remove = (queryClient: QueryClient, projectId: number) =>
  mutationOptions({
    mutationKey: ['project', 'remove', projectId],
    mutationFn: async () => {
      try {
        await requestWithAxios(axios, api.project.remove.base, {
          params: { projectId },
        });
      } catch (error) {
        if (!isMissing(error)) {
          throw error;
        }
      }
    },
    onSuccess: () => {
      queryClient.setQueryData(list().queryKey, (projects) =>
        projects?.filter((x) => x.id !== projectId),
      );
    },
  });
