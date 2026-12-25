/* eslint-disable @typescript-eslint/no-empty-object-type */
/* eslint-disable @typescript-eslint/consistent-type-assertions */
import { type AxiosInstance, type AxiosRequestConfig } from 'axios';
import { type z } from 'zod';
import { apiMultipart } from './apiMultipart.dom.js';
import { type ApiRoute, type RequestMethod } from './apiRoute.js';
import { getArrayBufferViewConstructor } from './arrayBufferView.js';

const revalidated: AxiosRequestConfig = {
  adapter: 'fetch',
  fetchOptions: { cache: 'no-cache' },
};

export const createChangeName = (): string => {
  const numbers = crypto.getRandomValues(new Uint32Array(4));
  return `"${numbers.join('-')}"`;
};

type AxiosParams<ParamsSchema> = ParamsSchema extends z.ZodVoid
  ? {}
  : { params: z.infer<ParamsSchema> };

type AxiosRequest<RequestSchema> = RequestSchema extends z.ZodVoid
  ? {}
  : { data: z.infer<RequestSchema> };

type AxiosTransfer = Pick<AxiosRequestConfig, 'signal' | 'onUploadProgress'> & {
  changeName?: string;
};

export type RequestWithAxiosOptions<ParamsSchema, RequestSchema> =
  AxiosParams<ParamsSchema> & AxiosRequest<RequestSchema> & AxiosTransfer;

export const requestWithAxios = async <
  Method extends RequestMethod,
  Path extends string,
  ParamsSchema,
  RequestSchema,
  ResponseSchema,
>(
  axios: AxiosInstance,
  route: ApiRoute<Method, Path, ParamsSchema, RequestSchema, ResponseSchema>,
  options: RequestWithAxiosOptions<ParamsSchema, RequestSchema>,
) => {
  const arrayConstructor = getArrayBufferViewConstructor(route.responseSchema);
  const { params } = options as { params: z.infer<ParamsSchema> };
  const { data } = options as { data: z.infer<RequestSchema> };
  const { signal, onUploadProgress, changeName } = options;
  const requestData = route.isMultipart
    ? apiMultipart.data(data as object)
    : data;

  const response = await axios.request<z.infer<ResponseSchema>>({
    method: route.method,
    url: route.endpoint(params),
    data: requestData,
    responseType: arrayConstructor ? 'arraybuffer' : 'json',
    signal,
    onUploadProgress,
    ...(route.method === 'get'
      ? revalidated
      : { headers: { 'Idempotency-Key': changeName ?? createChangeName() } }),
  });

  if (arrayConstructor) {
    const arrayBuffer = response.data as ArrayBuffer;
    return new arrayConstructor(arrayBuffer);
  }
  return response.data;
};
