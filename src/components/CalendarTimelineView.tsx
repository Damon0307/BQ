import React, { useMemo, useState } from "react";
import {
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Circle,
  Clock,
  ExternalLink,
  Lock,
  Pin,
  Plus,
  StickyNote,
} from "lucide-react";
import {
  buildDayActivityMap,
  buildMonthGrid,
  CalendarDateField,
  DayActivitySummary,
  formatDateHeading,
  getMonthActivityStats,
  parseDateKey,
  toLocalDateKey,
} from "../lib/calendar";
import { getLunarInfo } from "../lib/lunar";
import { getTodoStats } from "../lib/markdown";
import { Note, SkinId, TodoItem } from "../types";

interface CalendarTimelineViewProps {
  notes: Note[];
  skinBadge: Record<SkinId, { label: string; dot: string }>;
  showLunarCalendar?: boolean;
  onOpenNote: (note: Note) => void;
  onToggleTodo: (todo: TodoItem) => void;
  onCreateNoteForDate: (dateKey: string) => void;
}

type DetailFilter = "all" | "done" | "notes";

const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

function stripInlineMarkdown(raw: string): string {
  return raw
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[\[([^\]]+)\]\]/g, "「$1」");
}

function formatTimeHHMM(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "--:--";
  return d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
}

export const CalendarTimelineView: React.FC<CalendarTimelineViewProps> = ({
  notes,
  skinBadge,
  showLunarCalendar = true,
  onOpenNote,
  onToggleTodo,
  onCreateNoteForDate,
}) => {
  const today = useMemo(() => new Date(), []);
  const todayKey = useMemo(() => toLocalDateKey(today), [today]);

  const [dateField, setDateField] = useState<CalendarDateField>("updated_at");
  const [viewYear, setViewYear] = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth());
  const [selectedDay, setSelectedDay] = useState<string | null>(todayKey);
  const [detailFilter, setDetailFilter] = useState<DetailFilter>("all");

  const dayMap = useMemo(
    () => buildDayActivityMap(notes, dateField),
    [notes, dateField]
  );

  const monthCells = useMemo(
    () => buildMonthGrid(viewYear, viewMonth, today),
    [viewYear, viewMonth, today]
  );

  const monthStats = useMemo(
    () => getMonthActivityStats(dayMap, viewYear, viewMonth),
    [dayMap, viewYear, viewMonth]
  );

  // Sorted list of all active day summaries (newest first), optionally scoped to viewed month
  const allActiveDays = useMemo(() => {
    return Array.from(dayMap.values()).sort((a, b) =>
      b.dateKey.localeCompare(a.dateKey)
    );
  }, [dayMap]);

  const monthActiveDays = useMemo(() => {
    const prefix = `${viewYear}-${String(viewMonth + 1).padStart(2, "0")}-`;
    return allActiveDays.filter((d) => d.dateKey.startsWith(prefix));
  }, [allActiveDays, viewYear, viewMonth]);

  const selectedSummary: DayActivitySummary | null = selectedDay
    ? dayMap.get(selectedDay) ?? null
    : null;

  const selectedLunar = useMemo(() => {
    if (!selectedDay || !showLunarCalendar) return null;
    return getLunarInfo(parseDateKey(selectedDay));
  }, [selectedDay, showLunarCalendar]);

  const goPrevMonth = () => {
    if (viewMonth === 0) {
      setViewYear((y) => y - 1);
      setViewMonth(11);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const goNextMonth = () => {
    if (viewMonth === 11) {
      setViewYear((y) => y + 1);
      setViewMonth(0);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const jumpToDate = (dateKey: string) => {
    const d = parseDateKey(dateKey);
    setViewYear(d.getFullYear());
    setViewMonth(d.getMonth());
    setSelectedDay(dateKey);
  };

  const renderDayCard = (summary: DayActivitySummary, showDayHeader: boolean) => {
    const showTodos = detailFilter === "all" || detailFilter === "done";
    const showNotes = detailFilter === "all" || detailFilter === "notes";
    const visibleTodos =
      detailFilter === "done" ? summary.doneTodos : summary.todos;

    return (
      <div key={summary.dateKey} className="space-y-3">
        {showDayHeader && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => jumpToDate(summary.dateKey)}
              className="flex items-center gap-2 text-left text-base font-bold transition hover:opacity-80 cursor-pointer"
            >
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ background: "var(--bq-accent)" }}
              />
              <span>{formatDateHeading(summary.dateKey, today)}</span>
            </button>
            <div className="flex items-center gap-2 text-xs">
              <span
                className="rounded-full px-2.5 py-0.5 font-medium"
                style={{
                  background: "var(--bq-accent-soft)",
                  color: "var(--bq-accent)",
                }}
              >
                {summary.notes.length} 篇便签
              </span>
              {summary.doneTodos.length > 0 && (
                <span
                  className="rounded-full px-2.5 py-0.5 font-medium"
                  style={{
                    background: "rgba(34, 150, 96, 0.14)",
                    color: "#1b8052",
                  }}
                >
                  ✓ 完成 {summary.doneTodos.length} 项待办
                </span>
              )}
              {summary.pendingTodos.length > 0 && (
                <span className="rounded-full bg-black/8 px-2.5 py-0.5 opacity-75">
                  待办 {summary.pendingTodos.length} 项
                </span>
              )}
            </div>
          </div>
        )}

        {/* Completed & Pending Todos Section */}
        {showTodos && visibleTodos.length > 0 && (
          <div
            className="rounded-xl border p-4"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-surface)",
            }}
          >
            <div className="mb-2.5 flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-sm font-semibold">
                <CheckCircle2 size={16} style={{ color: "var(--bq-accent)" }} />
                {detailFilter === "done"
                  ? `已完成待办 (${summary.doneTodos.length})`
                  : `当日待办进展（已完成 ${summary.doneTodos.length} / 共 ${summary.todos.length}）`}
              </span>
            </div>
            <div className="space-y-1.5">
              {/* Show completed todos first in review mode so achievements stand out */}
              {[...summary.doneTodos, ...(detailFilter === "done" ? [] : summary.pendingTodos)].map(
                (todo) => {
                  const sourceNote = notes.find((n) => n.id === todo.note_id);
                  return (
                    <div
                      key={`${todo.note_id}-${todo.line_number}`}
                      className="flex items-start justify-between gap-2 rounded-lg px-2.5 py-1.5 transition hover:bg-black/5"
                    >
                      <button
                        type="button"
                        onClick={() => onToggleTodo(todo)}
                        className="flex min-w-0 flex-1 items-start gap-2.5 text-left text-[14px] leading-relaxed cursor-pointer"
                      >
                        {todo.checked ? (
                          <CheckCircle2
                            size={17}
                            className="mt-1 shrink-0"
                            style={{ color: "var(--bq-accent)" }}
                          />
                        ) : (
                          <Circle size={17} className="mt-1 shrink-0 opacity-50" />
                        )}
                        <span className={todo.checked ? "opacity-85" : ""}>
                          {stripInlineMarkdown(todo.text)}
                        </span>
                      </button>

                      {sourceNote && (
                        <button
                          type="button"
                          onClick={() => onOpenNote(sourceNote)}
                          className="shrink-0 rounded-md px-2 py-1 text-xs opacity-65 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                          title={`打开便签「${sourceNote.title}」`}
                        >
                          <span className="inline-flex items-center gap-1">
                            <span className="max-w-[110px] truncate">
                              {sourceNote.title || "无标题"}
                            </span>
                            <ExternalLink size={11} />
                          </span>
                        </button>
                      )}
                    </div>
                  );
                }
              )}
            </div>
          </div>
        )}

        {/* Notes Recorded / Updated Timeline */}
        {showNotes && summary.notes.length > 0 && (
          <div className="relative space-y-3 pl-5">
            {/* Vertical timeline rail */}
            <div
              className="absolute top-2 bottom-2 left-[7px] w-[2px] rounded-full opacity-35"
              style={{ background: "var(--bq-accent)" }}
            />
            {summary.notes.map((note) => {
              const badge = skinBadge[note.skin] ?? skinBadge["classic-paper"];
              const ts = dateField === "created_at" ? note.created_at : note.updated_at;
              const stats = note.locked && !note.is_unlocked ? { done: 0, total: 0 } : getTodoStats(note.content);

              return (
                <div key={note.id} className="relative">
                  <span
                    className="absolute top-4 -left-[19px] h-3 w-3 rounded-full border-2"
                    style={{
                      background: "var(--bq-bg)",
                      borderColor: badge.dot,
                    }}
                  />

                  <div
                    onClick={() => onOpenNote(note)}
                    className="cursor-pointer rounded-xl border p-4 transition hover:-translate-y-0.5 hover:shadow-md"
                    style={{
                      borderColor: "var(--bq-border)",
                      background: "var(--bq-surface)",
                    }}
                  >
                    <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span
                          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-0.5 font-mono text-xs font-medium"
                          style={{
                            background: "var(--bq-accent-soft)",
                            color: "var(--bq-accent)",
                          }}
                        >
                          <Clock size={11} />
                          {formatTimeHHMM(ts)}
                        </span>
                        <span
                          className="truncate text-base font-semibold"
                          style={{ fontFamily: "var(--bq-font-title)" }}
                        >
                          {note.title || "无标题便签"}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-2 text-xs opacity-75">
                        {stats.total > 0 && (
                          <span className="font-mono">
                            ✓ {stats.done}/{stats.total}
                          </span>
                        )}
                        {note.pinned && (
                          <Pin
                            size={13}
                            className="fill-current"
                            style={{ color: "var(--bq-accent)" }}
                          />
                        )}
                        {note.locked && (
                          <Lock size={13} style={{ color: "var(--bq-accent)" }} />
                        )}
                        <span className="flex items-center gap-1">
                          <span
                            className="inline-block h-2 w-2 rounded-full"
                            style={{ background: badge.dot }}
                          />
                          {badge.label} · {note.workspace || "默认"}
                        </span>
                      </div>
                    </div>

                    <p className="line-clamp-3 whitespace-pre-wrap text-sm leading-[1.68] opacity-85">
                      {note.locked && !note.is_unlocked
                        ? "🔒 此便签内容已采用 AES-256-GCM 加密保护，打开后输入密码查看。"
                        : stripInlineMarkdown(note.content || "（空白便签）")}
                    </p>

                    {note.tags.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {note.tags.slice(0, 5).map((tag) => (
                          <span
                            key={tag}
                            className="rounded-full px-2 py-0.5 text-xs"
                            style={{
                              background: "var(--bq-accent-soft)",
                              color: "var(--bq-accent)",
                            }}
                          >
                            #{tag}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="flex h-full flex-col gap-4">
      {/* Top Toolbar: Date Dimension Toggle + Monthly Stats */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <div
            className="inline-flex rounded-xl border p-1 text-sm"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-surface)",
            }}
          >
            {(
              [
                ["updated_at", "按修改日期"],
                ["created_at", "按创建日期"],
              ] as const
            ).map(([field, label]) => {
              const active = dateField === field;
              return (
                <button
                  key={field}
                  type="button"
                  onClick={() => setDateField(field)}
                  className="rounded-lg px-3 py-1.5 font-medium transition cursor-pointer"
                  style={{
                    background: active ? "var(--bq-accent)" : "transparent",
                    color: active ? "#ffffff" : "var(--bq-text)",
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => jumpToDate(todayKey)}
            className="rounded-xl border px-3 py-2 text-sm font-medium transition hover:bg-black/10 cursor-pointer"
            style={{
              borderColor: selectedDay === todayKey ? "var(--bq-accent)" : "var(--bq-border)",
              background: "var(--bq-surface)",
              color: selectedDay === todayKey ? "var(--bq-accent)" : "var(--bq-text)",
            }}
          >
            回到今天
          </button>

          <button
            type="button"
            onClick={() => setSelectedDay(null)}
            className="rounded-xl border px-3 py-2 text-sm font-medium transition hover:bg-black/10 cursor-pointer"
            style={{
              borderColor: selectedDay === null ? "var(--bq-accent)" : "var(--bq-border)",
              background:
                selectedDay === null ? "var(--bq-accent-soft)" : "var(--bq-surface)",
              color: selectedDay === null ? "var(--bq-accent)" : "var(--bq-text)",
            }}
          >
            本月全部时间轴
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className="rounded-full border px-3 py-1 font-medium"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-surface)",
            }}
          >
            本月活跃 <strong>{monthStats.activeDays}</strong> 天
          </span>
          <span
            className="rounded-full border px-3 py-1 font-medium"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-surface)",
            }}
          >
            记录 <strong>{monthStats.noteCount}</strong> 篇
          </span>
          <span
            className="rounded-full border px-3 py-1 font-medium"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-surface)",
              color: "var(--bq-accent)",
            }}
          >
            已完成待办 <strong>{monthStats.doneTodoCount}</strong> 项
          </span>
        </div>
      </div>

      {/* Main Split: Calendar Picker (Left) + Daily Timeline Feed (Right) */}
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-5 lg:grid-cols-[336px_minmax(0,1fr)]">
        {/* Left: Month Grid + Selected Day Info Card */}
        <div className="flex flex-col gap-3.5">
          <div
            className="rounded-xl border p-4"
            style={{
              borderColor: "var(--bq-border)",
              background: "var(--bq-surface)",
            }}
          >
            {/* Month Header */}
            <div className="mb-3 flex items-center justify-between">
              <button
                type="button"
                onClick={goPrevMonth}
                className="rounded-lg border p-1.5 transition hover:bg-black/10 cursor-pointer"
                style={{ borderColor: "var(--bq-border)" }}
                title="上个月"
              >
                <ChevronLeft size={16} />
              </button>
              <div className="flex items-center gap-1.5 text-base font-bold">
                <CalendarDays size={16} style={{ color: "var(--bq-accent)" }} />
                <span>
                  {viewYear}年 {viewMonth + 1}月
                </span>
              </div>
              <button
                type="button"
                onClick={goNextMonth}
                className="rounded-lg border p-1.5 transition hover:bg-black/10 cursor-pointer"
                style={{ borderColor: "var(--bq-border)" }}
                title="下个月"
              >
                <ChevronRight size={16} />
              </button>
            </div>

            {/* Weekday Header */}
            <div className="mb-1.5 grid grid-cols-7 gap-1 text-center text-xs font-medium opacity-65">
              {WEEKDAYS.map((w) => (
                <div key={w} className="py-1">
                  {w}
                </div>
              ))}
            </div>

            {/* Day Grid */}
            <div className="grid grid-cols-7 gap-1">
              {monthCells.map((cell) => {
                const activity = dayMap.get(cell.dateKey);
                const isSelected = selectedDay === cell.dateKey;
                const hasNotes = Boolean(activity && activity.notes.length > 0);
                const hasDoneTodos = Boolean(activity && activity.doneTodos.length > 0);

                return (
                  <button
                    key={cell.dateKey}
                    type="button"
                    onClick={() => {
                      if (!cell.inCurrentMonth) {
                        setViewYear(cell.date.getFullYear());
                        setViewMonth(cell.date.getMonth());
                      }
                      setSelectedDay(cell.dateKey);
                    }}
                    title={
                      activity
                        ? `${cell.dateKey}：${activity.notes.length} 篇便签，完成 ${activity.doneTodos.length} 项待办`
                        : cell.dateKey
                    }
                    className="relative flex h-11 flex-col items-center justify-center rounded-lg border text-sm transition cursor-pointer"
                    style={{
                      opacity: cell.inCurrentMonth ? 1 : 0.35,
                      borderColor: isSelected
                        ? "var(--bq-accent)"
                        : cell.isToday
                          ? "var(--bq-accent)"
                          : "transparent",
                      background: isSelected
                        ? "var(--bq-accent)"
                        : hasNotes
                          ? "var(--bq-accent-soft)"
                          : "transparent",
                      color: isSelected ? "#ffffff" : "var(--bq-text)",
                      fontWeight: isSelected || cell.isToday ? 700 : 500,
                    }}
                  >
                    <span className="leading-none">{cell.day}</span>
                    <span className="mt-1 flex items-center gap-0.5">
                      {hasNotes && (
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{
                            background: isSelected ? "#ffffff" : "var(--bq-accent)",
                          }}
                        />
                      )}
                      {hasDoneTodos && (
                        <span
                          className="h-1.5 w-1.5 rounded-full"
                          style={{
                            background: isSelected ? "#bbf7d0" : "#1ea362",
                          }}
                        />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* Legend */}
            <div className="mt-3 flex items-center justify-between border-t pt-2.5 text-xs opacity-70" style={{ borderColor: "var(--bq-border)" }}>
              <span className="flex items-center gap-1.5">
                <span
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ background: "var(--bq-accent)" }}
                />
                有便签记录
              </span>
              <span className="flex items-center gap-1.5">
                <span
                  className="inline-block h-2 w-2 rounded-full"
                  style={{ background: "#1ea362" }}
                />
                有已完成待办
              </span>
            </div>
          </div>

          {/* Selected Day Summary Card */}
          {selectedDay && (
            <div
              className="space-y-2.5 rounded-xl border p-4 text-sm"
              style={{
                borderColor: "var(--bq-border)",
                background: "var(--bq-surface)",
              }}
            >
              <div className="font-bold">{formatDateHeading(selectedDay, today)}</div>
              {selectedLunar && (
                <div className="text-xs opacity-75">
                  {selectedLunar.lunarYear}
                  {selectedLunar.lunarDate} · {selectedLunar.solarTerm} ·{" "}
                  {selectedLunar.poeticHint}
                </div>
              )}
              <div className="grid grid-cols-3 gap-2 pt-1 text-center text-xs">
                <div
                  className="rounded-lg p-2"
                  style={{ background: "var(--bq-accent-soft)" }}
                >
                  <div className="text-base font-bold" style={{ color: "var(--bq-accent)" }}>
                    {selectedSummary?.notes.length ?? 0}
                  </div>
                  <div className="opacity-75">篇便签</div>
                </div>
                <div
                  className="rounded-lg p-2"
                  style={{ background: "rgba(34, 150, 96, 0.12)" }}
                >
                  <div className="text-base font-bold" style={{ color: "#1b8052" }}>
                    {selectedSummary?.doneTodos.length ?? 0}
                  </div>
                  <div className="opacity-75">已完成待办</div>
                </div>
                <div className="rounded-lg bg-black/5 p-2">
                  <div className="text-base font-bold">
                    {selectedSummary?.pendingTodos.length ?? 0}
                  </div>
                  <div className="opacity-75">未完成待办</div>
                </div>
              </div>

              <button
                type="button"
                onClick={() => onCreateNoteForDate(selectedDay)}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg py-2 text-xs font-medium text-white transition opacity-95 hover:opacity-100 cursor-pointer"
                style={{ background: "var(--bq-accent)" }}
              >
                <Plus size={14} />
                补记一条 {selectedDay} 便签
              </button>
            </div>
          )}
        </div>

        {/* Right: Selected Day Recap or Monthly Timeline Stream */}
        <div className="flex min-h-0 flex-col gap-3.5">
          {/* Sub-filter Pills */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-semibold opacity-85">
              {selectedDay
                ? `${formatDateHeading(selectedDay, today)} 回顾`
                : `${viewYear}年${viewMonth + 1}月 时间轴（共 ${monthActiveDays.length} 天有记录）`}
            </div>
            <div className="flex items-center gap-1.5 text-xs">
              {(
                [
                  ["all", "全部动态"],
                  ["done", "仅看已完成待办"],
                  ["notes", "仅看便签"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setDetailFilter(id)}
                  className="rounded-lg border px-2.5 py-1.5 font-medium transition cursor-pointer"
                  style={{
                    borderColor: detailFilter === id ? "var(--bq-accent)" : "var(--bq-border)",
                    background:
                      detailFilter === id ? "var(--bq-accent-soft)" : "var(--bq-surface)",
                    color: detailFilter === id ? "var(--bq-accent)" : "var(--bq-text)",
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto pr-1 pb-4">
            {selectedDay ? (
              selectedSummary ? (
                detailFilter === "done" && selectedSummary.doneTodos.length === 0 ? (
                  <div
                    className="flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed py-14 text-sm opacity-65"
                    style={{ borderColor: "var(--bq-border)" }}
                  >
                    <CheckCircle2 size={24} className="opacity-50" />
                    <span>{selectedDay} 当天暂无已勾选完成的待办事项。</span>
                  </div>
                ) : (
                  renderDayCard(selectedSummary, false)
                )
              ) : (
                <div
                  className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed px-6 py-14 text-center text-sm"
                  style={{ borderColor: "var(--bq-border)" }}
                >
                  <StickyNote size={26} className="opacity-45" />
                  <div className="opacity-70">
                    {selectedDay} 当天暂无按「{dateField === "created_at" ? "创建" : "修改"}日期」归档的便签记录。
                  </div>
                  {allActiveDays.length > 0 && (
                    <div className="mt-1 flex flex-wrap items-center justify-center gap-1.5 text-xs">
                      <span className="opacity-65">快速回看最近有记录的日期：</span>
                      {allActiveDays.slice(0, 6).map((d) => (
                        <button
                          key={d.dateKey}
                          type="button"
                          onClick={() => jumpToDate(d.dateKey)}
                          className="rounded-full border px-2.5 py-1 font-mono transition hover:opacity-90 cursor-pointer"
                          style={{
                            borderColor: "var(--bq-accent)",
                            background: "var(--bq-accent-soft)",
                            color: "var(--bq-accent)",
                          }}
                        >
                          {d.dateKey} ({d.notes.length})
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )
            ) : monthActiveDays.length > 0 ? (
              monthActiveDays.map((summary) => renderDayCard(summary, true))
            ) : (
              <div
                className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed px-6 py-14 text-center text-sm"
                style={{ borderColor: "var(--bq-border)" }}
              >
                <CalendarDays size={26} className="opacity-45" />
                <div className="opacity-70">
                  {viewYear}年{viewMonth + 1}月暂无记录。
                </div>
                {allActiveDays.length > 0 && (
                  <button
                    type="button"
                    onClick={() => jumpToDate(allActiveDays[0].dateKey)}
                    className="rounded-lg px-3.5 py-1.5 text-xs font-medium text-white cursor-pointer"
                    style={{ background: "var(--bq-accent)" }}
                  >
                    跳转到最近活跃日 ({allActiveDays[0].dateKey})
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
