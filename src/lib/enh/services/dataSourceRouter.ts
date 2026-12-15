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
type Capability = { providers: Partial<Record<FundApiType, Provider>>; valid?: (result: any, ...args: any[]) => boolean };
let nextId = 0;

function nonEmpty(result: any): boolean {
  if (Array.isArray(result)) return result.length > 0;
  if (result?.trends) return result.trends.length > 0;
  return result != null && (typeof result !== 'object' || Object.keys(result).length > 0);
}

/** 每项数据单独选择来源，缺能力、异常及无效数据均只回退一次。 */
export function routeEastmoneyServices<T extends object>(
  services: T,
  domain: NonNullable<DataSourceTrace['domain']>,
  capabilities: Partial<Record<keyof T, Capability>> = {}
): T {
  return Object.fromEntries(Object.entries(services).map(([operation, original]) => {
    if (typeof original !== 'function') return [operation, original];
    return [operation, async (...args: any[]) => {
      const selected = getDataSource();
      const id = `market-${domain}-${Date.now().toString(36)}-${++nextId}`;
      const trace = (stage: DataSourceTrace['stage'], details: Partial<DataSourceTrace> = {}) => logDataSource({
        domain, operation, unit: 'request', id, selected: sourceNames[selected] || sourceNames[0], total: 1, stage, ...details,
      });
      const capability = capabilities[operation as keyof T];
      const valid = (result: any) => (capability?.valid || nonEmpty)(result, ...args);
      const provider = capability?.providers[selected];
      trace('start');
      let result: any;
      let fromSelected = false;
      if (selected !== FundApiType.Eastmoney) {
        let reason = '所选服务未接入此类数据';
        if (provider?.supports(...args)) {
          try { result = await provider.load(...args); } catch {}
          fromSelected = valid(result);
          trace('primary', { loaded: fromSelected ? 1 : 0, failed: fromSelected ? 0 : 1 });
          reason = '所选服务请求失败、返回空数据或数据未通过校验';
        } else if (provider) {
          reason = '所选服务未覆盖此市场、证券代码、周期或历史长度';
        }
        if (!fromSelected) trace('fallback', { source: sourceNames[0], requested: 1, reason });
      }
      if (!fromSelected) {
        try { result = await (original as Api)(...args); } catch (error) {
          trace('complete', { source: sourceNames[0], loaded: 0, primary: 0, fallback: 0, failed: 1 });
          throw error;
        }
      }
      const loaded = valid(result) ? 1 : 0;
      const fallback = selected !== FundApiType.Eastmoney && !fromSelected;
      trace('complete', {
        source: sourceNames[fromSelected ? selected : FundApiType.Eastmoney],
        loaded, primary: fallback ? 0 : loaded, fallback: fallback ? loaded : 0, failed: 1 - loaded,
        ...(Array.isArray(result) ? { items: result.length } : {}),
      });
      return result;
    }];
  })) as T;
}
