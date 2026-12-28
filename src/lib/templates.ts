import { SkinId } from "../types";

export interface NoteTemplate {
  id: string;
  name: string;
  desc: string;
  skin: SkinId;
  tags: string[];
  title: string;
  content: string;
}

function todayLabel(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate()
  ).padStart(2, "0")}`;
}

export function getBuiltInTemplates(): NoteTemplate[] {
  const today = todayLabel();
  return [
    {
      id: "celadon-morning",
      name: "青瓦晨记",
      desc: "清透青色 · 每日三件事",
      skin: "classic-paper",
      tags: ["晨记", "待办"],
      title: `青瓦晨记 · ${today}`,
      content: `> 晨雾微凉，炊烟初起，专注今日最重要的三件事。\n\n### 今日核心\n- [ ] 最重要的一件事\n- [ ] 跟进待办事项\n- [ ] 留出 30 分钟复盘与整理\n\n### 随手备忘\n- `,
    },
    {
      id: "tibet-snow-notes",
      name: "雪域随笔",
      desc: "雪域圣山 · 晴空灵感与摘录",
      skin: "tibet-snow",
      tags: ["灵感", "雪山"],
      title: `雪域随笔 · ${today}`,
      content: `> 高原晴空万里，心境澄明，记下此刻的灵感。\n\n### 灵感碎片\n- \n\n### 延伸思考\n- [ ] 进一步查证或整理成文`,
    },
    {
      id: "meeting-notes",
      name: "会议纪要",
      desc: "极简雾白 · 结论与行动项",
      skin: "minimal-light",
      tags: ["会议", "工作"],
      title: `会议纪要 · ${today}`,
      content: `**时间**：${today}\n**参会**：\n\n### 关键结论\n- \n\n### 行动项 (Action Items)\n- [ ] @负责人：具体交付与截止时间\n- [ ] `,
    },
    {
      id: "code-snippet",
      name: "代码与命令速记",
      desc: "暗夜护眼 · 开发备忘",
      skin: "midnight-dark",
      tags: ["代码", "备忘"],
      title: "命令 / 代码速查",
      content: "```bash\n# 在这里粘贴常用命令或配置片段\n```\n\n- [ ] 备注说明：",
    },
  ];
}
