export interface LunarInfo {
  lunarDate: string; // e.g. "冬月十九"
  lunarYear: string; // e.g. "丙午年"
  solarTerm: string; // Current or nearest recent solar term
  isExactSolarTerm: boolean;
  poeticHint: string;
}

const SOLAR_TERMS: { name: string; month: number; baseDay: number; hint: string }[] = [
  { name: "小寒", month: 1, baseDay: 5, hint: "围炉煮茶 · 宜静思" },
  { name: "大寒", month: 1, baseDay: 20, hint: "岁暮天寒 · 宜收官" },
  { name: "立春", month: 2, baseDay: 4, hint: "东风解冻 · 宜立志" },
  { name: "雨水", month: 2, baseDay: 19, hint: "润物细无声 · 宜耕耘" },
  { name: "惊蛰", month: 3, baseDay: 5, hint: "春雷始鸣 · 宜破局" },
  { name: "春分", month: 3, baseDay: 20, hint: "昼夜均平 · 宜平衡" },
  { name: "清明", month: 4, baseDay: 4, hint: "气清景明 · 宜踏青" },
  { name: "谷雨", month: 4, baseDay: 20, hint: "雨生百谷 · 宜沉淀" },
  { name: "立夏", month: 5, baseDay: 5, hint: "万物繁茂 · 宜精进" },
  { name: "小满", month: 5, baseDay: 21, hint: "小得盈满 · 宜从容" },
  { name: "芒种", month: 6, baseDay: 5, hint: "忙有所获 · 宜实干" },
  { name: "夏至", month: 6, baseDay: 21, hint: "鹿角解 · 宜蓄力" },
  { name: "小暑", month: 7, baseDay: 7, hint: "清风入室 · 宜戒躁" },
  { name: "大暑", month: 7, baseDay: 22, hint: "荷风送香 · 宜专注" },
  { name: "立秋", month: 8, baseDay: 7, hint: "一叶知秋 · 宜复盘" },
  { name: "处暑", month: 8, baseDay: 23, hint: "暑气渐消 · 宜读书" },
  { name: "白露", month: 9, baseDay: 7, hint: "清露初凝 · 宜整理" },
  { name: "秋分", month: 9, baseDay: 23, hint: "桂香满庭 · 宜收获" },
  { name: "寒露", month: 10, baseDay: 8, hint: "天高云淡 · 宜远行" },
  { name: "霜降", month: 10, baseDay: 23, hint: "霜叶如丹 · 宜收敛" },
  { name: "立冬", month: 11, baseDay: 7, hint: "水始冰 · 宜冬藏" },
  { name: "小雪", month: 11, baseDay: 22, hint: "青瓦微霜 · 宜温书" },
  { name: "大雪", month: 12, baseDay: 7, hint: "炊烟袅袅 · 宜守静" },
  { name: "冬至", month: 12, baseDay: 21, hint: "一阳复始 · 宜蓄势" },
];

const LUNAR_DAYS = [
  "",
  "初一", "初二", "初三", "初四", "初五", "初六", "初七", "初八", "初九", "初十",
  "十一", "十二", "十三", "十四", "十五", "十六", "十七", "十八", "十九", "二十",
  "廿一", "廿二", "廿三", "廿四", "廿五", "廿六", "廿七", "廿八", "廿九", "三十",
];

/**
 * Pure offline Chinese Lunar Date + 24 Solar Terms calculator using built-in ICU Chinese calendar
 * (available natively in Windows WebView2 and modern browsers, zero network calls).
 */
export function getLunarInfo(date: Date = new Date()): LunarInfo {
  let lunarYear = "";
  let lunarDate = "";

  try {
    const parts = new Intl.DateTimeFormat("zh-CN-u-ca-chinese", {
      year: "numeric",
      month: "long",
      day: "numeric",
    }).formatToParts(date);

    const yearName =
      parts.find((p) => (p.type as string) === "yearName")?.value ?? "";
    const monthStr = parts.find((p) => p.type === "month")?.value ?? "";
    const dayRaw = parts.find((p) => p.type === "day")?.value ?? "";
    const dayNum = Number.parseInt(dayRaw, 10);
    const dayZh =
      !Number.isNaN(dayNum) && dayNum >= 1 && dayNum <= 30
        ? LUNAR_DAYS[dayNum]
        : dayRaw;

    lunarYear = yearName ? `${yearName}年` : "";
    const normalizedMonth = monthStr
      .replace(/^十一月$/, "冬月")
      .replace(/^十二月$/, "腊月")
      .replace(/^一月$/, "正月");
    lunarDate = `${normalizedMonth}${dayZh}`;
  } catch {
    lunarDate = `${date.getMonth() + 1}月${date.getDate()}日`;
  }

  const m = date.getMonth() + 1;
  const d = date.getDate();

  // Find active solar term (exact day +/- 1 or latest term passed)
  let matched = SOLAR_TERMS[SOLAR_TERMS.length - 1];
  let isExact = false;
  for (const term of SOLAR_TERMS) {
    if (term.month === m && Math.abs(term.baseDay - d) <= 1) {
      matched = term;
      isExact = term.baseDay === d;
      break;
    }
    if (term.month < m || (term.month === m && term.baseDay <= d)) {
      matched = term;
    }
  }

  return {
    lunarDate: lunarDate || `${m}月${d}日`,
    lunarYear,
    solarTerm: matched.name,
    isExactSolarTerm: isExact,
    poeticHint: matched.hint,
  };
}
