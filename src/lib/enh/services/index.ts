import * as fund from './fund';
import * as stock from './stock';
import * as zindex from './zindex';
import * as quotation from './quotation';
import { routeEastmoneyServices } from './dataSourceRouter';
import { stockCapabilities, indexCapabilities } from './marketProviders';
import { createThsOpenCapabilities, withProvider } from './thsOpenApi';
import { FundApiType } from '@/utils/enums';

// 开放平台没有分时，走势图单独路由到备用来源，并记录实际来源；闭包在服务初始化后执行。
const thsOpen = createThsOpenCapabilities({
  stockTrend: (secid) => Stock.GetTrendFromEastmoney(secid),
  indexTrend: (secid, days) => Zindex.GetTrendFromEastmoney(secid, days),
});

// 基金估值保留批量回退逻辑；持仓/详情等东方财富专属数据单独记录能力回退。
const fundDetails = Object.fromEntries(Object.entries(fund).filter(([key]) => /Eastmoney|EastMoney|Easymoney/.test(key)));
export const Fund = { ...fund, ...routeEastmoneyServices(fundDetails, 'fund') } as typeof fund;
export * as Time from './time';
export const Zindex = routeEastmoneyServices(zindex, 'index', withProvider(indexCapabilities, FundApiType.ThsOpenApi, thsOpen.index));
export const Quotation = routeEastmoneyServices(quotation, 'quotation');
export const Stock = routeEastmoneyServices(stock, 'stock', withProvider(stockCapabilities, FundApiType.ThsOpenApi, thsOpen.stock));
export * as Coin from './coin';
export * as News from './news';
export * as Exchange from './exchange';
export * as Log from './log';
