import { createHash, randomBytes } from 'node:crypto';
import dayjs from 'dayjs';
import type { Dispatcher } from 'undici';

const secret = randomBytes(16).toString('hex');

const eastmoneyCookieInterceptor: Dispatcher.DispatcherComposeInterceptor = (dispatch) => {
  return (options, handler) => {
    const origin = options.origin ? new URL(options.origin).host : '';

    if (origin.includes('eastmoney.com')) {
      const key = dayjs().format('YYYY-MM-DD-HH');
      const nid = createHash('md5').update(`${secret}-${key}`).digest('hex');

      options = {
        ...options,
        headers: {
          ...(options.headers as Record<string, string>),
          Cookie: `nid=${nid}`,
        },
      };
    }

    return dispatch(options, handler);
  };
};

export default [eastmoneyCookieInterceptor];
