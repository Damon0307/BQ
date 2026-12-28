import React, { useMemo, useState } from "react";
import { CheckCircle2, Circle, ExternalLink } from "lucide-react";
import { TodoItem } from "../types";

interface TodoAggregateViewProps {
  todos: TodoItem[];
  onToggle: (todo: TodoItem) => void;
  onOpenNote: (noteId: string) => void;
}

export const TodoAggregateView: React.FC<TodoAggregateViewProps> = ({
  todos,
  onToggle,
  onOpenNote,
}) => {
  const [filter, setFilter] = useState<"pending" | "all" | "done">("pending");

  const filtered = useMemo(() => {
    if (filter === "pending") return todos.filter((t) => !t.checked);
    if (filter === "done") return todos.filter((t) => t.checked);
    return todos;
  }, [todos, filter]);

  const pendingCount = todos.filter((t) => !t.checked).length;
  const doneCount = todos.length - pendingCount;

  // Group todos by source note
  const grouped = useMemo(() => {
    const map = new Map<string, { title: string; items: TodoItem[] }>();
    for (const item of filtered) {
      const entry = map.get(item.note_id) ?? {
        title: item.note_title || "未命名便签",
        items: [],
      };
      entry.items.push(item);
      map.set(item.note_id, entry);
    }
    return Array.from(map.entries());
  }, [filtered]);

  return (
    <div className="flex h-full flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm opacity-75">
          自动从所有本地 `.md` 便签聚合未完成任务，勾选后即时双向回写。
        </div>
        <div className="flex items-center gap-1.5 text-sm">
          {[
            { id: "pending" as const, label: `待完成 (${pendingCount})` },
            { id: "done" as const, label: `已完成 (${doneCount})` },
            { id: "all" as const, label: `全部 (${todos.length})` },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className="rounded-lg border px-3 py-1.5 font-medium transition cursor-pointer"
              style={{
                borderColor: filter === tab.id ? "var(--bq-accent)" : "var(--bq-border)",
                background:
                  filter === tab.id ? "var(--bq-accent-soft)" : "var(--bq-surface)",
                color: filter === tab.id ? "var(--bq-accent)" : "var(--bq-text)",
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {grouped.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center rounded-xl border border-dashed py-14 text-base opacity-60" style={{ borderColor: "var(--bq-border)" }}>
          {filter === "pending" ? "太棒了！目前所有便签待办已全部完成。" : "暂无待办项。在任意便签中输入 `- [ ] 任务` 即可自动聚合到这里。"}
        </div>
      ) : (
        <div className="space-y-3.5 overflow-y-auto pr-1">
          {grouped.map(([noteId, group]) => (
            <div
              key={noteId}
              className="rounded-xl border p-4"
              style={{
                borderColor: "var(--bq-border)",
                background: "var(--bq-surface)",
              }}
            >
              <div className="mb-2.5 flex items-center justify-between">
                <span className="text-[15px] font-semibold">{group.title}</span>
                <button
                  type="button"
                  onClick={() => onOpenNote(noteId)}
                  className="flex items-center gap-1 rounded-md px-2.5 py-1 text-xs opacity-75 transition hover:bg-black/10 hover:opacity-100 cursor-pointer"
                >
                  <ExternalLink size={13} />
                  打开便签
                </button>
              </div>
              <div className="space-y-1.5">
                {group.items.map((todo) => (
                  <button
                    key={`${todo.note_id}-${todo.line_number}`}
                    type="button"
                    onClick={() => onToggle(todo)}
                    className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left text-[15px] leading-relaxed transition hover:bg-black/5 cursor-pointer"
                  >
                    {todo.checked ? (
                      <CheckCircle2
                        size={18}
                        className="mt-1 shrink-0"
                        style={{ color: "var(--bq-accent)" }}
                      />
                    ) : (
                      <Circle size={18} className="mt-1 shrink-0 opacity-50" />
                    )}
                    <span className={todo.checked ? "line-through opacity-50" : ""}>
                      {todo.text.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1")}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
