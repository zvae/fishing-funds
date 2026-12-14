export type DataSourceTrace = {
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
