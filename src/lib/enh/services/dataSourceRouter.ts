import { FundApiType } from '@/utils/enums';
import { getDataSource } from '@/utils/dataSourcePreference';
import { logDataSource } from '@/utils/dataSourceLog';
import type { DataSourceTrace } from '@lib/dataSourceTrace';

export const sourceNames = {
  [FundApiType.Eastmoney]: '东方财富（天天基金）',
  [FundApiType.Tencent]: '腾讯证券',
  [FundApiType.Ant]: '蚂蚁基金',
  [FundApiType.Fund10jqka]: '同花顺（爱基金）',
  [FundApiType.ThsOpenApi]: '同花顺开放平台',
};

type Api = (...args: any[]) => any;
type Provider = { load: Api; supports: (...args: any[]) => boolean };
type Capability = {
  providers: Partial<Record<FundApiType, Provider>>;
  valid?: (result: any, ...args: any[]) => boolean;
  fallbacks?: Partial<Record<FundApiType, FundApiType[]>>;
  reuseMs?: number;
};
let nextId = 0;

function nonEmpty(result: any): boolean {
  if (Array.isArray(result)) return result.length > 0;
  if (result?.trends) return result.trends.length > 0;
  return result != null && (typeof result !== 'object' || Object.keys(result).length > 0);
}

// 列表和详情可能同时请求同一条分时；短时间共享结果（包括失败），避免立即重复请求。
function shareRequests(load: Api, reuseMs: number): Api {
  const recent = new Map<string, { promise: Promise<any>; until: number }>();
  return (...args: any[]) => {
    const key = JSON.stringify([getDataSource(), ...args]);
    const cached = recent.get(key);
    if (cached && Date.now() < cached.until) return cached.promise;
    const entry = { promise: Promise.resolve().then(() => load(...args)), until: Infinity };
    if (recent.size >= 128) recent.delete(recent.keys().next().value!);
    recent.set(key, entry);
    void entry.promise.then(() => { entry.until = Date.now() + reuseMs; }, () => { recent.delete(key); });
    return entry.promise;
  };
}

/** 每项数据单独选择来源，按能力表尝试备用来源，最后回退东方财富；每个来源只尝试一次。 */
export function routeEastmoneyServices<T extends object>(
  services: T,
  domain: NonNullable<DataSourceTrace['domain']>,
  capabilities: Partial<Record<keyof T, Capability>> = {}
): T {
  return Object.fromEntries(Object.entries(services).map(([operation, original]) => {
    if (typeof original !== 'function') return [operation, original];
    const capability = capabilities[operation as keyof T];
    const load = async (...args: any[]) => {
      const selected = getDataSource();
      const id = `market-${domain}-${Date.now().toString(36)}-${++nextId}`;
      const trace = (stage: DataSourceTrace['stage'], details: Partial<DataSourceTrace> = {}) => logDataSource({
        domain, operation, unit: 'request', id, selected: sourceNames[selected] || sourceNames[0], total: 1, stage, ...details,
      });
      const valid = (result: any) => (capability?.valid || nonEmpty)(result, ...args);
      const provider = capability?.providers[selected];
      trace('start');
      let result: any;
      let fromSelected = false;
      let source = selected;
      let reason: string | undefined;
      if (selected !== FundApiType.Eastmoney) {
        reason = '所选服务未接入此类数据';
        if (provider?.supports(...args)) {
          try { result = await provider.load(...args); } catch {}
          fromSelected = valid(result);
          trace('primary', { loaded: fromSelected ? 1 : 0, failed: fromSelected ? 0 : 1 });
          reason = '所选服务请求失败、返回空数据或数据未通过校验';
        } else if (provider) {
          reason = '所选服务未覆盖此市场、证券代码、周期或历史长度';
        }
      }
      let loaded = fromSelected;
      const alternatives = new Set(capability?.fallbacks?.[selected] || []);
      alternatives.delete(selected);
      alternatives.delete(FundApiType.Eastmoney);
      for (const alternative of alternatives) {
        if (loaded) break;
        const backup = capability?.providers[alternative];
        if (!backup?.supports(...args)) continue;
        trace('fallback', { source: sourceNames[alternative], requested: 1, reason });
        source = alternative;
        try { result = await backup.load(...args); } catch { result = undefined; }
        loaded = valid(result);
        if (!loaded) reason = `${sourceNames[alternative]}请求失败、返回空数据或数据未通过校验`;
      }
      if (!loaded) {
        source = FundApiType.Eastmoney;
        if (selected !== source) trace('fallback', { source: sourceNames[source], requested: 1, reason });
        try { result = await (original as Api)(...args); } catch (error) {
          trace('complete', { source: sourceNames[0], loaded: 0, primary: 0, fallback: 0, failed: 1,
            reason: `${reason ? `${reason}；` : ''}东方财富请求异常` });
          throw error;
        }
        loaded = valid(result);
      }
      const fallback = source !== selected;
      trace('complete', {
        source: sourceNames[source],
        loaded: Number(loaded), primary: fallback ? 0 : Number(loaded), fallback: fallback ? Number(loaded) : 0, failed: Number(!loaded),
        ...(!loaded ? { reason: `${reason ? `${reason}；` : ''}${sourceNames[source]}请求失败、返回空数据或数据未通过校验` }
          : fallback ? { reason } : {}),
        ...(Array.isArray(result) ? { items: result.length } : {}),
      });
      return result;
    };
    return [operation, capability?.reuseMs ? shareRequests(load, capability.reuseMs) : load];
  })) as T;
}
