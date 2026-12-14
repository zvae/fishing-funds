import type { DataSourceTrace } from '@lib/dataSourceTrace';

export function logDataSource(trace: DataSourceTrace) {
  if (window.contextModules.process.production) return;
  // 日志失败不能影响行情刷新。
  void window.contextModules.diagnostics?.dataSource(trace).catch(() => {});
}
