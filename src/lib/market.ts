export const indexes = ["sh000001", "sz399001", "sz399006"];
export type Watch = { symbol: string; upper?: number; lower?: number };
export type Quote = { name: string; price: number; pct: number; stamp: string };

export function normalize(input: string) {
  const code = input.trim().toLowerCase();
  if (/^(?:sh6|sz[03]|bj[489])\d{5}$/.test(code)) return code;
  if (!/^[034689]\d{5}$/.test(code)) return "";
  return (/^6/.test(code) ? "sh" : /^[03]/.test(code) ? "sz" : "bj") + code;
}

export function parseQuotes(raw: string, symbols: string[]) {
  const result: Record<string, Quote> = {};
  for (const match of raw.matchAll(/v_((?:sh|sz|bj)\d{6})="([^"]*)"/g)) {
    const [, symbol, data] = match;
    const f = data.split("~");
    const price = Number(f[3]), prev = Number(f[4]);
    if (!symbols.includes(symbol) || f[2] !== symbol.slice(2) || !f[1] ||
        !/^\d{14}$/.test(f[30]) || !(price > 0 && prev > 0) ||
        !Number.isFinite(price + prev)) continue;
    result[symbol] = { name: f[1], price, pct: (price / prev - 1) * 100, stamp: f[30] };
  }
  return result;
}

export function chinaTime(now = Date.now()) {
  return new Date(now + 8 * 3600000).toISOString().slice(0, 19).replace(/\D/g, "");
}

export function polling(now = Date.now()) {
  const day = new Date(now + 8 * 3600000).getUTCDay();
  const t = Number(chinaTime(now).slice(8, 12));
  return day > 0 && day < 6 && ((t >= 915 && t <= 1131) || (t >= 1300 && t <= 1501));
}

export function alertFor(item: Watch, quote?: Quote, now = Date.now()) {
  if (!quote || !polling(now)) return "";
  const s = quote.stamp;
  const age = now - Date.parse(s.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, "$1-$2-$3T$4:$5:$6+08:00"));
  if (!(age >= -5000 && age <= 90000)) return "";
  if (item.upper && quote.price >= item.upper) return "已达上限";
  if (item.lower && quote.price <= item.lower) return "已达下限";
  return "";
}
