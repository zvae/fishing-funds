declare module 'hxc3-indicator-formula' {
  interface KLineItem {
    t: string | number;
    o: number;
    a: number;
    i: number;
    c: number;
    n?: number;
    np?: number;
  }

  interface Indicator {
    calculate(data: KLineItem[]): Record<string, unknown>[];
  }

  export class IndicatorFormula {
    static getClass(name: 'macd' | 'kdj' | 'rsi' | 'bias' | 'boll'): new (options?: Record<string, unknown>) => Indicator;
  }
}
