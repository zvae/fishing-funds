export type DataSourceTrace = {
  domain?: 'fund' | 'stock' | 'index' | 'quotation';
  operation?: string;
  unit?: 'request';
  items?: number;
  id: string;
  stage: 'start' | 'primary' | 'fallback' | 'complete' | 'skip';
  selected: string;
  source?: string;
  total: number;
  requested?: number;
  loaded?: number;
  primary?: number;
  fallback?: number;
  failed?: number;
  noEstimate?: number;
  reason?: string;
};
