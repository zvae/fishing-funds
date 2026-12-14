import { Agent, request, Dispatcher, interceptors, cacheStores } from 'undici';
import log from 'electron-log/main.js';

export type RequestConfig = {
  responseType?: 'json' | 'text' | 'arraybuffer';
  headers?: Record<string, string>;
  searchParams?: Record<string, any>;
  method?: Dispatcher.RequestOptions['method'];
  body?: Dispatcher.RequestOptions['body'];
};
export type HttpResponse<T> = {
  body: T;
  headers: Dispatcher.RequestOptions['headers'];
};

export default class HttpClient {
  private static nextRequestId = 0;
  private static agent = new Agent({
    connect: { keepAlive: true },
  });
  public userAgent?: string;
  public dispatcher?: Dispatcher;
  public debug = false;

  public async request(url: string, config?: Omit<RequestConfig, 'responseType'>): Promise<HttpResponse<string>>;
  public async request(url: string, config?: RequestConfig & { responseType: 'text' }): Promise<HttpResponse<string>>;
  public async request(url: string, config?: RequestConfig & { responseType: 'arraybuffer' }): Promise<HttpResponse<ArrayBuffer>>;
  public async request<Res = unknown>(url: string, config?: RequestConfig & { responseType: 'json' }): Promise<HttpResponse<Res>>;
  public async request(url: string, config?: RequestConfig) {
    const started = Date.now();
    const id = ++HttpClient.nextRequestId;
    let endpoint = 'invalid URL';
    try {
      const parsed = new URL(url);
      endpoint = `${parsed.origin}${parsed.pathname}`;
    } catch {}
    const method = config?.method || 'GET';
    if (this.debug) log.info('[http]', { id, event: 'start', method, endpoint });
    let statusCode: number | undefined;
    try {
      const headers = {
        'User-Agent': this.userAgent,
        'Host': new URL(url).host,
        ...config?.headers,
      } as Record<string, string>;

      const dispatcher = this.dispatcher || HttpClient.agent;

      const res = await request(url, {
        headers,
        body: config?.body,
        method: config?.method,
        query: config?.searchParams,
        dispatcher: dispatcher.compose(
          interceptors.cache({
            store: new cacheStores.MemoryCacheStore({
              maxSize: 50 * 1024 * 1024,
              maxCount: 1000,
              maxEntrySize: 2 * 1024 * 1024,
            }),
            methods: ['GET'],
          })
        ),
        headersTimeout: 15_000,
        bodyTimeout: 15_000,
      });
      statusCode = res.statusCode;
      if (statusCode < 200 || statusCode >= 300) {
        await res.body.dump();
        throw Object.assign(new Error('HTTP request failed'), { code: `HTTP_${statusCode}` });
      }
      const body = config?.responseType === 'json'
        ? await res.body.json()
        : config?.responseType === 'arraybuffer'
          ? await res.body.arrayBuffer()
          : await res.body.text();
      if (this.debug) log.info('[http]', { id, event: 'success', method, endpoint, statusCode, durationMs: Date.now() - started });
      return { body, headers: res.headers };
    } catch (e) {
      // 只记录接口路径和错误码，避免把查询参数、凭证或响应内容写进日志。
      const code = e instanceof SyntaxError ? 'INVALID_JSON' : (e as { code?: string })?.code || 'REQUEST_FAILED';
      log.warn('[http] request failed', {
        id,
        endpoint,
        method,
        statusCode,
        code,
        durationMs: Date.now() - started,
      });
      return {} as any;
    }
  }
}
