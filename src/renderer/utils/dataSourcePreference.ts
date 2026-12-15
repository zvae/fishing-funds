import { FundApiType } from './enums';

// 由 store 注册读取函数，避免服务模块反向导入 store 形成初始化循环。
let readSource = () => FundApiType.Eastmoney;

export function registerDataSourceReader(reader: () => FundApiType) {
  readSource = reader;
}

export function getDataSource() {
  return readSource();
}
