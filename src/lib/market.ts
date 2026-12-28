export const indexes = ["sh000001", "sz399001", "sz399006"];
export type Watch = { symbol: string; upper?: number; lower?: number };
export type Quote = { name: string; price: number; pct: number; stamp: string; source?: string };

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
    result[symbol] = { name: f[1], price, pct: (price / prev - 1) * 100, stamp: f[30], source: "腾讯" };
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
  const age = ageMs(quote,now);
  if (!(age >= -5000 && age <= 20000)) return "";
  if (item.upper && quote.price >= item.upper) return "已达上限";
  if (item.lower && quote.price <= item.lower) return "已达下限";
  return "";
}

export function parseSina(raw: string, symbols: string[]) {
  const out: Record<string, Quote> = {};
  for (const [,symbol,data] of raw.matchAll(/hq_str_((?:sh|sz|bj)\d{6})="([^"]*)"/g)) {
    const f = data.split(",");
    const price = Number(f[3]), prev = Number(f[2]);
    const stamp = (f[30] + " " + f[31]).replace(/[-: ]/g, "");
    if (!symbols.includes(symbol) || !f[0] || !(price > 0 && prev > 0) ||
        !Number.isFinite(price + prev) || !/^\d{14}$/.test(stamp)) continue;
    out[symbol] = { name:f[0], price, pct:(price / prev - 1) * 100, stamp, source:"新浪" };
  }
  return out;
}

export function ageMs(q: Quote, now = Date.now()) {
  return now - Date.parse(q.stamp.replace(/^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)$/, "$1-$2-$3T$4:$5:$6+08:00"));
}

export async function fetchMarket(symbols: string[], request: (symbols:string[], sina:boolean) => Promise<string>) {
  const result: Record<string, Quote> = {};
  for (const sina of [false,true]) {
    const pending = symbols.filter(s => !result[s] || (polling() && ageMs(result[s]) > 10000)
      || result[s].stamp.slice(0,8) !== chinaTime().slice(0,8));
    if (!pending.length) break;
    try {
      const rows = (sina ? parseSina : parseQuotes)(await request(pending,sina), pending);
      for (const [s,q] of Object.entries(rows)) {
        if (ageMs(q) >= -5000 && (!result[s] || result[s].stamp < q.stamp)) result[s] = q;
      }
    } catch { /* A failed source must not discard the other source's rows. */ }
  }
  return result;
}

export function newAlerts(items:Watch[], quotes:Record<string,Quote>, seen:Map<string,string>, now=Date.now()) {
  const messages:string[] = [];
  for (const item of items) {
    const q = quotes[item.symbol];
    if (!q || !polling(now) || !(ageMs(q,now) >= -5000 && ageMs(q,now) <= 20000)) continue;
    const hit = alertFor(item,q,now);
    const id = [q.stamp.slice(0,8),hit,item.upper,item.lower].join("/");
    if (hit && seen.get(item.symbol) !== id) messages.push(q.name+" "+item.symbol+" "+q.price.toFixed(2)+" "+hit);
    seen.set(item.symbol,id);
  }
  return messages;
}
