import {Landscape} from "./Seasons";
import { CeladonSmokeDecorations, TibetSnowDecorations } from "./InkDecorations";
import React from "react";
import {
  CeladonWatermark,
  InkVariant,
  InkWatermark,
  PaperColor,
  SkinId,
} from "../types";

interface SkinPickerProps {
  skin: SkinId;
  paperColor: string;
  celadonWatermark?: string;
  inkVariant: string;
  inkWatermark: string;
  onChange: (patch: {
    skin?: SkinId;
    paper_color?: PaperColor;
    celadon_watermark?: CeladonWatermark;
    ink_variant?: InkVariant;
    ink_watermark?: InkWatermark;
  }) => void;
}

const SKINS: { id: SkinId; name: string; desc: string; swatch: string; border: string }[] = [
  {
    id: "classic-paper",
    name: "青瓦炊烟",
    desc: "远山与炊烟",
    swatch: "linear-gradient(135deg, #eef5f2 0%, #c8e0d7 100%)",
    border: "#25786c",
  },
  {
    id: "minimal-light",
    name: "极简雾白",
    desc: "清爽现代白",
    swatch: "linear-gradient(135deg, #ffffff 0%, #eef2f7 100%)",
    border: "#cbd5e1",
  },
  {
    id: "midnight-dark",
    name: "暗夜护眼",
    desc: "深灰低眩",
    swatch: "linear-gradient(135deg, #272b33 0%, #191b1f 100%)",
    border: "#475569",
  },
  {
    id: "tibet-snow",
    name: "雪域圣山",
    desc: "雪峰与草甸",
    swatch: "linear-gradient(135deg, #d7ecf9 0%, #f5fafe 52%, #5a9bc4 100%)",
    border: "#14729e",
  },
  {id:"jiangnan",name:"江南听雨",desc:"烟雨与石桥",swatch:"#d7eaea",border:"#527c85"},
  {id:"bamboo",name:"竹影书斋",desc:"宣纸与窗棂",swatch:"#edeedc",border:"#697745"},
  {id:"changan",name:"长安夜色",desc:"唐楼与灯火",swatch:"#172643",border:"#c78e4b"},
];

const PAPER_COLORS: { id: PaperColor; label: string; color: string }[] = [
  { id: "celadon", label: "青烟（默认）", color: "#cfe5dc" },
  { id: "mint", label: "竹青", color: "#c4e2d1" },
  { id: "sky", label: "远黛", color: "#cadfed" },
  { id: "ivory", label: "晨雾", color: "#dce7e4" },
  { id: "sakura", label: "浅麦", color: "#e8dfc9" },
];

const CELADON_WATERMARKS: { id: CeladonWatermark; label: string }[] = [
  { id: "smoke", label: "炊烟" },
  { id: "bridge", label: "小桥" },
  { id: "rice", label: "稻风" },
  { id: "none", label: "素青" },
];

const SNOW_MOODS: { id: InkVariant; label: string }[] = [
  { id: "glacier", label: "圣湖晴雪" },
  { id: "sunrise", label: "日照金山" },
  { id: "starry", label: "雪夜星河" },
];

const SNOW_WATERMARKS: { id: InkWatermark; label: string }[] = [
  { id: "peaks", label: "南迦雪峰" },
  { id: "lake", label: "圣湖倒影" },
  { id: "flags", label: "经幡山口" },
  { id: "none", label: "素雪" },
];

export const SkinPicker: React.FC<SkinPickerProps> = ({
  skin,
  paperColor,
  celadonWatermark = "smoke",
  inkVariant,
  inkWatermark,
  onChange,
}) => {
  const currentSnowMood: InkVariant =
    inkVariant === "sunrise"
      ? "sunrise"
      : inkVariant === "starry" || inkVariant === "night" || inkVariant === "songyan"
        ? "starry"
        : "glacier";
  const currentSnowMark: InkWatermark =
    inkWatermark === "lake" || inkWatermark === "flags" || inkWatermark === "none"
      ? inkWatermark
      : "peaks";

  return (
    <div className="bq-no-drag space-y-3 text-[13px]">
      <div>
        <div className="mb-2 font-semibold opacity-80">选择皮肤主题</div>
        <div className="grid grid-cols-2 gap-2">
          {SKINS.map((s) => {
            const active = skin === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => onChange({ skin: s.id })}
                className="flex flex-wrap items-center gap-2 rounded-lg border px-2 py-2 text-left transition cursor-pointer"
                style={{
                  borderColor: active ? "var(--bq-accent)" : "var(--bq-border)",
                  background: active ? "var(--bq-accent-soft)" : "var(--bq-surface)",
                }}
              >
                <span
                  className="bq-sample shrink-0 rounded-md border"
                  style={{ background: s.swatch, borderColor: s.border }}
                >
                  <Landscape skin={s.id}/>
                  {s.id==="tibet-snow"&&<TibetSnowDecorations variant={currentSnowMood} watermark={currentSnowMark}/>}
                  {s.id==="classic-paper"&&<CeladonSmokeDecorations tone={paperColor} watermark={celadonWatermark}/>}
                </span>
                <span className="min-w-0 leading-snug">
                  <span className="block truncate font-semibold">{s.name}</span>
                  <span className="block truncate text-[11px] opacity-70">{s.desc}</span>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {skin === "classic-paper" && (
        <div className="space-y-2.5">
          <div>
            <div className="mb-2 font-semibold opacity-80">青瓦色调</div>
            <div className="flex items-center gap-2.5">
              {PAPER_COLORS.map((p) => {
                const active =
                  paperColor === p.id ||
                  (p.id === "celadon" && paperColor === "yellow");
                return (
                  <button
                    key={p.id}
                    type="button"
                    title={p.label}
                    onClick={() => onChange({ paper_color: p.id })}
                    className="h-7 w-7 rounded-full border-2 transition cursor-pointer"
                    style={{
                      backgroundColor: p.color,
                      borderColor: active
                        ? "var(--bq-accent)"
                        : "rgba(0,0,0,0.16)",
                      transform: active ? "scale(1.12)" : "scale(1)",
                    }}
                  />
                );
              })}
            </div>
          </div>

          <div>
            <div className="mb-2 font-semibold opacity-80">田园留白意象</div>
            <div className="grid grid-cols-4 gap-1.5">
              {CELADON_WATERMARKS.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => onChange({ celadon_watermark: w.id })}
                  className="rounded-md border px-2 py-1.5 text-center text-xs font-medium transition cursor-pointer"
                  style={{
                    borderColor:
                      celadonWatermark === w.id
                        ? "var(--bq-accent)"
                        : "var(--bq-border)",
                    background:
                      celadonWatermark === w.id
                        ? "var(--bq-accent-soft)"
                        : "var(--bq-surface)",
                  }}
                >
                  {w.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {skin === "tibet-snow" && (
        <div className="space-y-2.5">
          <div>
            <div className="mb-2 font-semibold opacity-80">高原天色</div>
            <div className="grid grid-cols-3 gap-1.5">
              {SNOW_MOODS.map((v) => {
                const active = currentSnowMood === v.id;
                return (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => onChange({ ink_variant: v.id })}
                    className="rounded-md border px-2 py-1.5 text-center text-xs font-medium transition cursor-pointer"
                    style={{
                      borderColor: active ? "var(--bq-accent)" : "var(--bq-border)",
                      background: active ? "var(--bq-accent-soft)" : "var(--bq-surface)",
                    }}
                  >
                    {v.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="mb-2 font-semibold opacity-80">雪山风光意象</div>
            <div className="grid grid-cols-4 gap-1.5">
              {SNOW_WATERMARKS.map((w) => (
                <button
                  key={w.id}
                  type="button"
                  onClick={() => onChange({ ink_watermark: w.id })}
                  className="rounded-md border px-1.5 py-1.5 text-center text-xs font-medium transition cursor-pointer"
                  style={{
                    borderColor:
                      currentSnowMark === w.id
                        ? "var(--bq-accent)"
                        : "var(--bq-border)",
                    background:
                      currentSnowMark === w.id
                        ? "var(--bq-accent-soft)"
                        : "var(--bq-surface)",
                  }}
                >
                  {w.label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
