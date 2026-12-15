import NP from 'number-precision';
import dayjs from 'dayjs';
import { defaultWallet } from '@/store/features/wallet';
import * as Services from '@lib/enh/services';
import * as Enums from '@/utils/enums';
import * as Utils from '@/utils';
import * as Adapters from '@/utils/adpters';
import { logDataSource } from '@/utils/dataSourceLog';
import type { DataSourceTrace } from '@lib/dataSourceTrace';

const sourceNames = {
  [Enums.FundApiType.Eastmoney]: '东方财富（天天基金）',
  [Enums.FundApiType.Tencent]: '腾讯证券',
  [Enums.FundApiType.Ant]: '蚂蚁基金',
  [Enums.FundApiType.Fund10jqka]: '同花顺（爱基金）',
  [Enums.FundApiType.ThsOpenApi]: '同花顺开放平台',
};
let nextTraceId = 0;

function createFundTrace(apiType: Enums.FundApiType, total: number) {
  const base = {
    id: `fund-${Date.now().toString(36)}-${++nextTraceId}`,
    selected: sourceNames[apiType] || sourceNames[Enums.FundApiType.Eastmoney],
    total,
  };
  return (stage: DataSourceTrace['stage'], details: Partial<Omit<DataSourceTrace, 'id' | 'selected' | 'total' | 'stage'>> = {}) => {
    logDataSource({ ...base, stage, ...details });
  };
}

export function GetFundConfig(walletCode: string, walletsConfig: Wallet.SettingItem[]) {
  const walletConfig = walletsConfig.find(({ code }) => code === walletCode) || defaultWallet;
  const fundConfig = walletConfig.funds || [];
  const codeMap = Utils.GetCodeMap(fundConfig, 'code');
  return { fundConfig, codeMap };
}

export function GetFundConfigMaps(codes: string[], walletsConfig: Wallet.SettingItem[]) {
  return codes.map((code) => GetFundConfig(code, walletsConfig).codeMap);
}

export async function GetFixFunds(funds: (Fund.ResponseItem & Fund.FixData)[]) {
  const collectors = funds
    .filter(({ fixDate, gztime, hasEstimate }) => {
      const valueDate = hasEstimate === false ? dayjs().format('MM-DD') : gztime?.slice(5, 10);
      return !fixDate || fixDate !== valueDate;
    })
    .map(
      ({ fundcode }) =>
        () =>
          Services.Fund.GetFixFromEastMoney(fundcode!)
    );
  const list = await Adapters.ChokeGroupAdapter(collectors, 3, 800);
  return list.filter(Utils.NotEmpty);
}

function NormalizeFund(fund: Fund.ResponseItem | undefined, code: string): Fund.ResponseItem | undefined {
  if (!fund || fund.fundcode !== code || !Number.isFinite(Number(fund.dwjz)) || Number(fund.dwjz) <= 0) {
    return;
  }
  const hasEstimate =
    fund.hasEstimate !== false &&
    Number(fund.gsz) > 0 && Number.isFinite(Number(fund.gsz)) &&
    fund.gszzl != null && fund.gszzl.trim() !== '' && Number.isFinite(Number(fund.gszzl)) &&
    !!fund.gztime && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(fund.gztime);
  return {
    ...fund,
    name: fund.name || code,
    hasEstimate,
    gsz: hasEstimate ? fund.gsz : fund.dwjz,
    gszzl: hasEstimate ? fund.gszzl : '',
    gztime: hasEstimate ? fund.gztime : `${dayjs().year()}-${Services.Fund.NO_ESTIMATE_FLAG}`,
  };
}

// 同花顺开放平台没有基金盘中估值，基金直接使用天天基金，避免误报为兜底。
function FundSourceOf(apiType: Enums.FundApiType) {
  return apiType === Enums.FundApiType.ThsOpenApi ? Enums.FundApiType.Eastmoney : apiType;
}

async function GetSelectedFund(code: string, apiType: Enums.FundApiType) {
  try {
    let fund: Fund.ResponseItem | undefined;
    switch (apiType) {
      case Enums.FundApiType.Tencent:
        fund = await Services.Fund.FromTencent(code);
        break;
      case Enums.FundApiType.Ant:
        fund = await Services.Fund.FromFund123(code);
        break;
      case Enums.FundApiType.Fund10jqka:
        fund = await Services.Fund.FromFund10jqka(code);
        break;
      default:
        fund = await Services.Fund.FromEastmoney(code);
    }
    return NormalizeFund(fund, code);
  } catch {
    return;
  }
}

export async function GetFunds(config: Fund.SettingItem[], fundApiTypeSetting: Enums.FundApiType) {
  fundApiTypeSetting = FundSourceOf(fundApiTypeSetting);
  const codes = [...new Set(config.map(({ code }) => code).filter(Boolean))];
  const trace = createFundTrace(fundApiTypeSetting, codes.length);
  if (!codes.length) {
    trace('skip', { reason: '本次基金查询列表为空，未发出基金估值请求' });
    return [];
  }
  trace('start');
  const legacyApi = [Enums.FundApiType.Tencent, Enums.FundApiType.Ant, Enums.FundApiType.Fund10jqka].includes(fundApiTypeSetting);
  const funds = legacyApi
    ? await Adapters.ChokeGroupAdapter(codes.map((code) => () => GetSelectedFund(code, fundApiTypeSetting)), 3, 500)
    : [];
  const fundMap = new Map(funds.filter(Utils.NotEmpty).map((fund) => [fund.fundcode!, fund]));
  // 只为失败的代码批量兜底；天天基金仍按 50 只拆分请求。
  const missing = codes.filter((code) => !fundMap.has(code));
  const primaryLoaded = fundMap.size;
  if (legacyApi) trace('primary', { loaded: primaryLoaded, failed: missing.length });
  if (missing.length) {
    if (legacyApi) trace('fallback', {
      source: sourceNames[Enums.FundApiType.Eastmoney],
      requested: missing.length,
      reason: '所选数据源请求失败、返回空数据或数据未通过校验',
    });
    const fallback = await Services.Fund.GetFundResponsesFromEastMoney(missing);
    fallback.forEach((fund, index) => {
      const normalized = NormalizeFund(fund, missing[index]);
      if (normalized) fundMap.set(normalized.fundcode!, normalized);
    });
  }
  const result = codes.map((code) => fundMap.get(code)).filter(Utils.NotEmpty);
  trace('complete', {
    loaded: result.length,
    primary: legacyApi ? primaryLoaded : result.length,
    fallback: legacyApi ? result.length - primaryLoaded : 0,
    failed: codes.length - result.length,
    noEstimate: result.filter((fund) => !fund.hasEstimate).length,
  });
  return result;
}

export async function GetFund(code: string, fundApiTypeSetting: Enums.FundApiType) {
  fundApiTypeSetting = FundSourceOf(fundApiTypeSetting);
  const trace = createFundTrace(fundApiTypeSetting, 1);
  trace('start');
  const fund = await GetSelectedFund(code, fundApiTypeSetting);
  trace('primary', { loaded: fund ? 1 : 0, failed: fund ? 0 : 1 });
  let result = fund;
  if (!fund && fundApiTypeSetting !== Enums.FundApiType.Eastmoney) {
    trace('fallback', {
      source: sourceNames[Enums.FundApiType.Eastmoney], requested: 1,
      reason: '所选数据源请求失败、返回空数据或数据未通过校验',
    });
    result = await GetSelectedFund(code, Enums.FundApiType.Eastmoney);
  }
  trace('complete', {
    loaded: result ? 1 : 0, primary: fund ? 1 : 0, fallback: !fund && result ? 1 : 0,
    failed: result ? 0 : 1, noEstimate: result && !result.hasEstimate ? 1 : 0,
  });
  return result;
}

export function CalcFund(fund: Fund.ResponseItem & Fund.FixData, codeMap: Fund.CodeMap) {
  const config = codeMap[fund.fundcode!];
  const cyfe = config?.cyfe || 0;
  const cbj = config?.cbj;
  const memo = config?.memo;

  // 无估值基金只允许使用今日公布的净值，旧净值不能作为今日收益。
  const isNoEstimate =
    fund.hasEstimate === false || !fund.gsz || !fund.gztime || fund.gztime.includes(Services.Fund.NO_ESTIMATE_FLAG);
  const gzrq = isNoEstimate ? dayjs().format('MM-DD') : fund.gztime?.slice(5, 10);
  const jzrq = fund.jzrq?.slice(5);
  const isFix = !!fund.fixDate && fund.fixDate === gzrq && Number(fund.fixDwjz) > 0;
  // 主动型基金不提供盘中估值，此时收益为「未知」而非 0，界面需显示 -- 而不是 0.00
  const hasEstimate = !!isFix || !isNoEstimate;
  const gsz = (isFix ? fund.fixDwjz! : fund.gsz || fund.dwjz)!;
  const dwjz = isFix ? fund.fixDwjz! : fund.dwjz!;
  // 最新净值本身已是今日净值时，按官方涨幅还原上一净值，避免收益归零。
  const previousNav =
    isNoEstimate && isFix && jzrq === fund.fixDate
      ? NP.divide(fund.fixDwjz!, NP.plus(1, NP.divide(fund.fixZzl || 0, 100)))
      : fund.dwjz!;
  const bjz = hasEstimate ? NP.minus(gsz, previousNav) || 0 : 0;
  const jrsygz = NP.times(cyfe, bjz);
  const gszz = NP.times(gsz!, cyfe);
  const cyje = NP.times(fund.dwjz!, cyfe);
  const cbje = cbj && NP.times(cbj, cyfe);
  const cysyl = cbj && NP.divide(NP.minus(dwjz, cbj), cbj, 0.01);
  const cysy = cbj && NP.times(NP.minus(dwjz, cbj), cyfe);
  const gszzl = isFix ? fund.fixZzl : fund.gszzl; // 估算收益率
  const gscysyl = hasEstimate && cbj && cbj > 0 ? (isFix ? cysyl?.toFixed(2) : (Number(cysyl) + Number(gszzl)).toFixed(2)) : '';
  // cyfe: number; // 持有份额
  // bjz: number; // 比较值
  // jrsygz: number; // 今日收益估值
  // gszz: number; // 估算总值

  return {
    ...fund,
    cyfe, // 持有份额
    cbj, // 成本价
    memo, // 备注
    cbje, // 成本金额
    cyje, // 持有金额
    cysyl, // 持有收益率
    cysy, // 持有收益
    bjz, // 比较值
    jrsygz, // 今日收益估值
    gszz, // 估算
    isFix, // 是否更新净值
    gsz, // 估算值（最新）
    dwjz, // 单位净值（上一次）
    gszzl, // 估算收益率
    gscysyl, // 估算持有收益率
    hasEstimate, // 是否有可用的盘中估值（主动型基金/未更新净值为 false）
    jzrq: isFix ? fund.fixDate : jzrq, // 净值日期
  };
}

export function CalcFunds(funds: Fund.ResponseItem[] = [], codeMap: Fund.CodeMap) {
  const [zje, gszje, sygz, cysy, cbje, noEstimateCount] = funds.reduce(
    ([a, b, c, d, e, f], fund) => {
      const calcFundResult = CalcFund(fund, codeMap);
      const { bjz, gsz, cysy, cbje, hasEstimate } = calcFundResult; // 比较值（估算值 - 持有净值）
      const cyfe = codeMap[fund.fundcode!]?.cyfe || 0; // 持有份额
      const jrsygz = NP.times(cyfe, bjz); // 今日收益估值（持有份额 * 比较值）
      const gszz = NP.times(gsz, cyfe); // 估算总值 (持有份额 * 估算值)
      const dwje = NP.times(fund.dwjz!, cyfe); // 当前金额 (持有份额 * 当前净值)
      return [
        a + dwje,
        b + gszz,
        c + jrsygz,
        d + (cysy || 0),
        e + (cbje || 0),
        f + (hasEstimate ? 0 : 1),
      ];
    },
    [0, 0, 0, 0, 0, 0]
  );
  const gssyl = zje ? NP.times(NP.divide(sygz, zje), 100) : 0;
  const cysyl = cbje ? NP.times(NP.divide(cysy, cbje), 100) : 0;
  // zje: number; // 当前总金额
  // gszje: number; // 估算总金额
  // sygz: number; // 估算总收益
  // gssyl: number; // 估算总收益率
  // cysy:number; // 持有收益
  // cysyl:number; // 持有收益率
  // noEstimateCount: number; // 无盘中估值的基金数
  return { zje, gszje, sygz, gssyl, cysy, cysyl, noEstimateCount };
}

export function CalcWalletsFund(fund: Fund.ResponseItem & Fund.FixData, codeMaps: Fund.CodeMap[]) {
  const { cyfe, jrsygz, cyje, cysy, cbje } = codeMaps.reduce(
    (r, codeMap) => {
      const calcFundResult = CalcFund(fund, codeMap);
      r.cyfe += calcFundResult.cyfe;
      r.jrsygz += calcFundResult.jrsygz;
      r.cyje += calcFundResult.cyje;
      r.cysy += calcFundResult.cysy || 0;
      r.cbje += calcFundResult.cbje || 0;
      return r;
    },
    { cyfe: 0, jrsygz: 0, cyje: 0, cysy: 0, cbje: 0 }
  );
  const cysyl = cbje ? NP.times(NP.divide(cysy, cbje), 100) : 0;
  return { cyfe, jrsygz, cyje, cysy, cbje, cysyl };
}

export function MergeFixFunds(funds: (Fund.ResponseItem & Fund.FixData)[], fixFunds: Fund.FixData[]) {
  const cloneFunds = Utils.DeepCopy(funds);
  const fixFundMap = Utils.GetCodeMap(fixFunds, 'code');

  cloneFunds.forEach((fund) => {
    const fixFund = fixFundMap[fund.fundcode!];
    if (fixFund) {
      fund.fixZzl = fixFund.fixZzl;
      fund.fixDate = fixFund.fixDate;
      fund.fixDwjz = fixFund.fixDwjz;
    }
  });
  return cloneFunds;
}

export function SortFund({
  codeMap,
  list,
  orderType,
  sortType,
}: {
  list: (Fund.ResponseItem & Fund.FixData & Fund.ExtraRow)[];
  sortType: Enums.FundSortType;
  codeMap: Fund.CodeMap;
  orderType: Enums.SortOrderType;
}) {
  const sortList = list.slice();
  sortList.sort((a, b) => {
    const calcA = CalcFund(a, codeMap);
    const calcB = CalcFund(b, codeMap);
    const t = orderType === Enums.SortOrderType.Asc ? 1 : -1;
    switch (sortType) {
      case Enums.FundSortType.Growth:
        return (Number(calcA.gszzl) - Number(calcB.gszzl)) * t;
      case Enums.FundSortType.Cost:
        return (Number(calcA.cbje || 0) - Number(calcB.cbje || 0)) * t;
      case Enums.FundSortType.Money:
        return (Number(calcA.jrsygz) - Number(calcB.jrsygz)) * t;
      case Enums.FundSortType.Estimate:
        return (Number(calcA.gszz) - Number(calcB.gszz)) * t;
      case Enums.FundSortType.Income:
        return (Number(calcA.cysy || 0) - Number(calcB.cysy || 0)) * t;
      case Enums.FundSortType.IncomeRate:
        return (Number(calcA.cysyl || 0) - Number(calcB.cysyl || 0)) * t;
      case Enums.FundSortType.Name:
        return calcA.name!.localeCompare(calcB.name!, 'zh') * t;
      case Enums.FundSortType.Custom:
      default:
        return (codeMap[b.fundcode!]?.originSort - codeMap[a.fundcode!]?.originSort) * t;
    }
  });
  return sortList;
}
