import { Note, TodoItem } from "../types";
import { extractTodosClient } from "./markdown";

export type CalendarDateField = "updated_at" | "created_at";

export interface DayActivitySummary {
  dateKey: string; // YYYY-MM-DD (local time)
  notes: Note[];
  todos: TodoItem[];
  doneTodos: TodoItem[];
  pendingTodos: TodoItem[];
}

export interface CalendarCell {
  date: Date;
  dateKey: string;
  day: number;
  inCurrentMonth: boolean;
  isToday: boolean;
}

export interface MonthActivityStats {
  activeDays: number;
  noteCount: number;
  doneTodoCount: number;
  pendingTodoCount: number;
}

/**
 * Formats a Date or ISO timestamp into a local `YYYY-MM-DD` key.
 */
export function toLocalDateKey(input: string | Date): string {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Parses a `YYYY-MM-DD` date key back into a local-noon Date object (avoids DST boundary drift).
 */
export function parseDateKey(dateKey: string): Date {
  const [y, m, d] = dateKey.split("-").map((v) => Number.parseInt(v, 10));
  if (!y || !m || !d) return new Date();
  return new Date(y, m - 1, d, 12, 0, 0);
}

/**
 * Groups non-deleted notes by their local `created_at` or `updated_at` calendar date,
 * along with extracted completed & pending todos per day.
 */
export function buildDayActivityMap(
  notes: Note[],
  dateField: CalendarDateField
): Map<string, DayActivitySummary> {
  const map = new Map<string, DayActivitySummary>();

  const activeNotes = notes.filter((n) => !n.deleted);
  for (const note of activeNotes) {
    const rawTs = dateField === "created_at" ? note.created_at : note.updated_at;
    const key = toLocalDateKey(rawTs);
    if (!key) continue;

    let entry = map.get(key);
    if (!entry) {
      entry = {
        dateKey: key,
        notes: [],
        todos: [],
        doneTodos: [],
        pendingTodos: [],
      };
      map.set(key, entry);
    }

    entry.notes.push(note);
    const extracted = extractTodosClient(note);
    for (const todo of extracted) {
      entry.todos.push(todo);
      if (todo.checked) entry.doneTodos.push(todo);
      else entry.pendingTodos.push(todo);
    }
  }

  // Sort notes inside each day newest-first by the chosen timestamp field
  for (const entry of map.values()) {
    entry.notes.sort((a, b) => {
      const ta = dateField === "created_at" ? a.created_at : a.updated_at;
      const tb = dateField === "created_at" ? b.created_at : b.updated_at;
      return tb.localeCompare(ta);
    });
  }

  return map;
}

/**
 * Builds a Monday-first 6-week (42-cell) or 5-week (35-cell) calendar grid for the specified month.
 */
export function buildMonthGrid(
  year: number,
  monthIndex0: number,
  now: Date = new Date()
): CalendarCell[] {
  const todayKey = toLocalDateKey(now);
  const firstOfMonth = new Date(year, monthIndex0, 1, 12, 0, 0);
  // Convert Sunday=0..Saturday=6 into Monday=0..Sunday=6
  const startOffset = (firstOfMonth.getDay() + 6) % 7;
  const daysInMonth = new Date(year, monthIndex0 + 1, 0).getDate();
  const totalCells = startOffset + daysInMonth > 35 ? 42 : 35;

  const cells: CalendarCell[] = [];
  for (let i = 0; i < totalCells; i++) {
    const dayNum = i - startOffset + 1;
    const d = new Date(year, monthIndex0, dayNum, 12, 0, 0);
    const dateKey = toLocalDateKey(d);
    cells.push({
      date: d,
      dateKey,
      day: d.getDate(),
      inCurrentMonth: d.getMonth() === monthIndex0,
      isToday: dateKey === todayKey,
    });
  }
  return cells;
}

/**
 * Computes aggregate monthly recap stats for the given year & 0-based month.
 */
export function getMonthActivityStats(
  dayMap: Map<string, DayActivitySummary>,
  year: number,
  monthIndex0: number
): MonthActivityStats {
  const prefix = `${year}-${String(monthIndex0 + 1).padStart(2, "0")}-`;
  let activeDays = 0;
  let noteCount = 0;
  let doneTodoCount = 0;
  let pendingTodoCount = 0;

  for (const [key, summary] of dayMap.entries()) {
    if (!key.startsWith(prefix)) continue;
    activeDays++;
    noteCount += summary.notes.length;
    doneTodoCount += summary.doneTodos.length;
    pendingTodoCount += summary.pendingTodos.length;
  }

  return { activeDays, noteCount, doneTodoCount, pendingTodoCount };
}

/**
 * Formats a human-friendly Chinese date label (e.g. "今天 · 12月28日 星期一").
 */
export function formatDateHeading(dateKey: string, now: Date = new Date()): string {
  const todayKey = toLocalDateKey(now);
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12, 0, 0);
  const yesterdayKey = toLocalDateKey(yesterday);

  const d = parseDateKey(dateKey);
  const weekdays = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
  const base = `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${weekdays[d.getDay()]}`;

  if (dateKey === todayKey) return `今天 · ${base}`;
  if (dateKey === yesterdayKey) return `昨天 · ${base}`;
  return base;
}
