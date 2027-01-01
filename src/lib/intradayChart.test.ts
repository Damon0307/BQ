import { describe, expect, it } from "vitest";
import { IntradayPoint } from "../types";
import {
  aShareMinuteIndex,
  buildIntradaySvgGeometry,
  computeChartDomain,
  findNearestIntradayIndex,
  formatAxisVolume,
  getBoardLimitRatio,
} from "./intradayChart";

describe("intradayChart", () => {
  it("maps A-share session times and board limit ratios accurately", () => {
    expect(aShareMinuteIndex("09:30")).toBe(0);
    expect(aShareMinuteIndex("10:30")).toBe(60);
    expect(aShareMinuteIndex("11:30")).toBe(120);
    expect(aShareMinuteIndex("13:00")).toBe(121);
    expect(aShareMinuteIndex("15:00")).toBe(240);

    expect(getBoardLimitRatio("sh000001")).toBe(0.05);
    expect(getBoardLimitRatio("sz399006")).toBe(0.05);
    expect(getBoardLimitRatio("sh600519")).toBe(0.1);
    expect(getBoardLimitRatio("sz300750")).toBe(0.2);
    expect(getBoardLimitRatio("sh688981")).toBe(0.2);
    expect(getBoardLimitRatio("bj830799")).toBe(0.3);
  });

  it("prevents narrow blue-chip intraday movement from flattening into a straight line in auto mode", () => {
    const pts: IntradayPoint[] = [
      { time: "09:30", price: 100.3 },
      { time: "10:00", price: 100.8 },
      { time: "10:30", price: 100.45 },
      { time: "11:00", price: 100.72 },
    ];
    const geo = buildIntradaySvgGeometry({
      points: pts,
      prevClose: 100.0,
      mode: "auto",
      symbol: "sh600519",
      compact: true,
      width: 78,
      height: 30,
      padX: 2,
      padY: 2,
    });
    const ys = geo.mappedPoints.map((p) => p.y);
    const verticalSpread = Math.max(...ys) - Math.min(...ys);
    // Usable height is 26px; wave must occupy > 60% (> 15.6px)
    expect(verticalSpread).toBeGreaterThan(15.6);
    expect(geo.linePath).toContain("M ");
    expect(geo.linePath).not.toContain("NaN");
  });

  it("zooms past prev_close on large gap-up in auto mode while symmetric mode centers prev_close", () => {
    const pts: IntradayPoint[] = [
      { time: "09:30", price: 106.0 },
      { time: "10:00", price: 106.4 },
      { time: "10:30", price: 106.1 },
    ];
    const autoGeo = buildIntradaySvgGeometry({
      points: pts,
      prevClose: 100.0,
      mode: "auto",
      symbol: "sh600519",
      compact: false,
      width: 600,
      height: 146,
      padTop: 10,
      padBottom: 20,
      padLeft: 10,
      padRight: 10,
    });
    expect(autoGeo.domain.refInRange).toBe(false);
    expect(autoGeo.domain.refPosition).toBe("below");
    const autoYs = autoGeo.mappedPoints.map((p) => p.y);
    expect(Math.max(...autoYs) - Math.min(...autoYs)).toBeGreaterThan(70);

    const symGeo = buildIntradaySvgGeometry({
      points: pts,
      prevClose: 100.0,
      mode: "symmetric",
      symbol: "sh600519",
      compact: false,
      width: 600,
      height: 146,
      padTop: 10,
      padBottom: 20,
      padLeft: 10,
      padRight: 10,
    });
    expect(symGeo.domain.refInRange).toBe(true);
    // Midpoint of usable range [10..126] is 68
    expect(symGeo.refY).toBeCloseTo(68, 1);
  });

  it("handles flat and single-point series cleanly without NaN or zero span", () => {
    const flat: IntradayPoint[] = [
      { time: "09:30", price: 15.0 },
      { time: "09:31", price: 15.0 },
    ];
    const domain = computeChartDomain(flat, 15.0, "auto", "sz000001", true);
    expect(domain.yMax).toBeGreaterThan(domain.yMin);
    expect(Number.isFinite(domain.yMin)).toBe(true);

    const single = buildIntradaySvgGeometry({
      points: [{ time: "09:30", price: 15.0 }],
      prevClose: 15.0,
      mode: "auto",
      symbol: "sz000001",
      compact: true,
      width: 78,
      height: 30,
    });
    expect(single.linePath).toContain("M ");
    expect(single.linePath).not.toContain("NaN");
    expect(single.areaPath).not.toContain("NaN");
    expect(single.hasVolume).toBe(false);
    expect(single.maxVolume).toBe(0);
  });

  it("tracks per-minute volume direction, maxVolume, and exact edge hover points", () => {
    const pts: IntradayPoint[] = [
      { time: "09:30", price: 10.2, volume: 1200 },
      { time: "11:30", price: 10.0, volume: 4500 },
      { time: "13:00", price: 10.0, volume: 800 },
      { time: "15:00", price: 10.5, volume: 18500 },
    ];
    const geo = buildIntradaySvgGeometry({
      points: pts,
      prevClose: 10.0,
      mode: "auto",
      symbol: "sz000001",
      compact: false,
      width: 800,
      height: 126,
      padLeft: 54,
      padRight: 52,
      padTop: 10,
      padBottom: 2,
    });
    expect(geo.hasVolume).toBe(true);
    expect(geo.maxVolume).toBe(18500);
    expect(geo.mappedPoints.map((p) => p.volumeDirection)).toEqual(["up", "down", "flat", "up"]);
    // Leftmost point sits at padLeft (54) and rightmost at width - padRight (748)
    expect(geo.mappedPoints[0].x).toBeCloseTo(54, 1);
    expect(geo.mappedPoints[3].x).toBeCloseTo(748, 1);
    expect(findNearestIntradayIndex(geo.mappedPoints, 54)).toBe(0);
    expect(findNearestIntradayIndex(geo.mappedPoints, 748)).toBe(3);
    expect(formatAxisVolume(850)).toBe("850");
    expect(formatAxisVolume(18500)).toBe("1.9万");
    expect(formatAxisVolume(250000)).toBe("25万");
  });
});
