import { useRequest } from 'ahooks';
import { useSelector } from 'react-redux';
import type { Options, Service } from 'ahooks/lib/useRequest/src/types';
import type { StoreState } from '@/store';

/** 切换来源后重新请求详情，并隔离各来源的 SWR 缓存。 */
export function useDataSourceRequest<Data, Params extends any[]>(service: Service<Data, Params>, options?: Options<Data, Params>) {
  const source = useSelector((state: StoreState) => state.setting.systemSetting.fundApiTypeSetting);
  return useRequest(service, {
    ...options,
    cacheKey: options?.cacheKey ? `${options.cacheKey}:source:${source}` : undefined,
    refreshDeps: [source, ...(options?.refreshDeps || [])],
  });
}
