use crate::crypto::is_encrypted_block;
use crate::models::{Note, NoteBounds, SkinId, TodoItem};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use uuid::Uuid;

#[derive(Debug, Serialize, Deserialize)]
struct Frontmatter {
    id: String,
    title: String,
    skin: SkinId,
    #[serde(default = "default_paper_color")]
    paper_color: String,
    #[serde(default = "default_celadon_watermark")]
    celadon_watermark: String,
    #[serde(default = "default_ink_variant")]
    ink_variant: String,
    #[serde(default = "default_ink_watermark")]
    ink_watermark: String,
    #[serde(default = "default_workspace")]
    workspace: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    pinned: bool,
    #[serde(default)]
    locked: bool,
    #[serde(default)]
    collapsed: bool,
    #[serde(default)]
    click_through: bool,
    #[serde(default = "default_edge_dock")]
    edge_dock: String,
    #[serde(default = "default_opacity")]
    opacity: f64,
    #[serde(default = "default_font_size")]
    font_size: u16,
    #[serde(default)]
    bounds: NoteBounds,
    #[serde(default)]
    archived: bool,
    #[serde(default)]
    created_at: String,
    #[serde(default)]
    updated_at: String,
}

fn default_paper_color() -> String {
    "celadon".into()
}
fn default_celadon_watermark() -> String {
    "smoke".into()
}
fn default_ink_variant() -> String {
    "glacier".into()
}
fn default_ink_watermark() -> String {
    "peaks".into()
}
fn default_workspace() -> String {
    "默认".into()
}
fn default_edge_dock() -> String {
    "none".into()
}
fn default_opacity() -> f64 {
    0.98
}
fn default_font_size() -> u16 {
    16
}

pub fn content_hash(raw: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(raw.as_bytes());
    hex::encode(hasher.finalize())
}

pub fn serialize_note_markdown(note: &Note) -> Result<String, String> {
    let fm = Frontmatter {
        id: note.id.clone(),
        title: note.title.clone(),
        skin: note.skin.clone(),
        paper_color: note.paper_color.clone(),
        celadon_watermark: note.celadon_watermark.clone(),
        ink_variant: note.ink_variant.clone(),
        ink_watermark: note.ink_watermark.clone(),
        workspace: note.workspace.clone(),
        tags: note.tags.clone(),
        pinned: note.pinned,
        locked: note.locked,
        collapsed: note.collapsed,
        click_through: note.click_through,
        edge_dock: note.edge_dock.clone(),
        opacity: note.opacity,
        font_size: note.font_size.clamp(12, 28),
        bounds: note.bounds.clone(),
        archived: note.archived,
        created_at: note.created_at.clone(),
        updated_at: note.updated_at.clone(),
    };
    let yaml = serde_yaml::to_string(&fm).map_err(|e| format!("YAML serialize error: {e}"))?;
    Ok(format!("---\n{yaml}---\n\n{}", note.content))
}

pub fn parse_note_markdown(raw: &str, file_path: &str, deleted: bool) -> Note {
    let now = Utc::now().to_rfc3339();
    let normalized = raw.replace("\r\n", "\n");
    if let Some(rest) = normalized.strip_prefix("---\n") {
        if let Some(end_idx) = rest.find("\n---\n") {
            let yaml_part = &rest[..end_idx];
            let body = rest[end_idx + 5..].trim_start_matches('\n').to_string();
            if let Ok(fm) = serde_yaml::from_str::<Frontmatter>(yaml_part) {
                let locked = fm.locked || is_encrypted_block(&body);
                return Note {
                    id: fm.id,
                    title: fm.title,
                    content: body,
                    skin: fm.skin,
                    paper_color: fm.paper_color,
                    celadon_watermark: fm.celadon_watermark,
                    ink_variant: fm.ink_variant,
                    ink_watermark: fm.ink_watermark,
                    workspace: fm.workspace,
                    tags: fm.tags,
                    pinned: fm.pinned,
                    locked,
                    is_unlocked: !locked,
                    collapsed: fm.collapsed,
                    click_through: fm.click_through,
                    edge_dock: fm.edge_dock,
                    opacity: if fm.opacity.is_finite() {
                        fm.opacity.clamp(0.25, 1.0)
                    } else {
                        default_opacity()
                    },
                    font_size: fm.font_size.clamp(12, 28),
                    bounds: if fm.bounds.x.is_finite()
                        && fm.bounds.y.is_finite()
                        && fm.bounds.w.is_finite()
                        && fm.bounds.h.is_finite()
                    {
                        fm.bounds
                    } else {
                        NoteBounds::default()
                    },
                    archived: fm.archived,
                    deleted,
                    file_path: file_path.to_string(),
                    created_at: if fm.created_at.is_empty() {
                        now.clone()
                    } else {
                        fm.created_at
                    },
                    updated_at: if fm.updated_at.is_empty() {
                        now
                    } else {
                        fm.updated_at
                    },
                };
            }
        }
    }

    // Fallback: plain external .md file dropped into ./data/notes/ without frontmatter
    let fallback_title = std::path::Path::new(file_path)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("未命名便签")
        .to_string();
    let locked = is_encrypted_block(&normalized);
    Note {
        id: Uuid::new_v4().to_string(),
        title: fallback_title,
        content: normalized,
        skin: SkinId::ClassicPaper,
        paper_color: default_paper_color(),
        celadon_watermark: default_celadon_watermark(),
        ink_variant: default_ink_variant(),
        ink_watermark: default_ink_watermark(),
        workspace: default_workspace(),
        tags: Vec::new(),
        pinned: false,
        locked,
        is_unlocked: !locked,
        collapsed: false,
        click_through: false,
        edge_dock: default_edge_dock(),
        opacity: default_opacity(),
        font_size: default_font_size(),
        bounds: NoteBounds::default(),
        archived: false,
        deleted,
        file_path: file_path.to_string(),
        created_at: now.clone(),
        updated_at: now,
    }
}

/// Generates a clean Windows-safe filename while keeping human-readable titles.
pub fn safe_note_filename(title: &str, id: &str) -> String {
    let short_id: String = id.chars().filter(|c| c.is_ascii_alphanumeric()).take(8).collect();
    let cleaned: String = title
        .trim()
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            c if c.is_control() => '_',
            _ => c,
        })
        .take(36)
        .collect();
    let slug = cleaned.trim().trim_matches('.').trim_matches('_');
    if slug.is_empty() {
        format!("note-{short_id}.md")
    } else {
        format!("{slug}-{short_id}.md")
    }
}

/// Returns true when the text opens a YAML frontmatter fence but cannot be parsed into valid
/// Frontmatter (unclosed fence or invalid YAML/schema). Disk sync uses this to skip importing a
/// half-written or corrupted frontmatter block as plain body text under a random new UUID.
pub fn has_broken_frontmatter(raw: &str) -> bool {
    let normalized = raw.replace("\r\n", "\n");
    if let Some(rest) = normalized.strip_prefix("---\n") {
        return match rest.find("\n---\n") {
            Some(end_idx) => serde_yaml::from_str::<Frontmatter>(&rest[..end_idx]).is_err(),
            None => true,
        };
    }
    false
}

/// Parses Markdown checkbox task items (`- [ ]` / `- [x]` / `* [ ]`) with 1-based line numbers.
pub fn extract_todos(note: &Note) -> Vec<TodoItem> {
    if note.locked && !note.is_unlocked {
        return Vec::new();
    }
    let mut items = Vec::new();
    for (idx, line) in note.content.lines().enumerate() {
        let trimmed = line.trim_start();
        let parsed = if let Some(rest) = trimmed
            .strip_prefix("- [ ] ")
            .or_else(|| trimmed.strip_prefix("* [ ] "))
        {
            Some((false, rest))
        } else if let Some(rest) = trimmed
            .strip_prefix("- [x] ")
            .or_else(|| trimmed.strip_prefix("- [X] "))
            .or_else(|| trimmed.strip_prefix("* [x] "))
            .or_else(|| trimmed.strip_prefix("* [X] "))
        {
            Some((true, rest))
        } else {
            None
        };

        if let Some((checked, text)) = parsed {
            let trimmed_text = text.trim();
            if !trimmed_text.is_empty() {
                items.push(TodoItem {
                    note_id: note.id.clone(),
                    note_title: note.title.clone(),
                    line_number: idx + 1,
                    text: trimmed_text.to_string(),
                    checked,
                    skin: note.skin.clone(),
                    updated_at: note.updated_at.clone(),
                });
            }
        }
    }
    items
}

/// Flips a specific 1-based line's Markdown checkbox while preserving indentation & bullet style.
pub fn toggle_todo_line(content: &str, line_number: usize, checked: bool) -> String {
    if line_number == 0 {
        return content.to_string();
    }
    let lines: Vec<String> = content
        .lines()
        .enumerate()
        .map(|(idx, line)| {
            if idx + 1 != line_number {
                return line.to_string();
            }
            let leading_len = line.len() - line.trim_start().len();
            let prefix = &line[..leading_len];
            let trimmed = &line[leading_len..];
            let target_box = if checked { "[x]" } else { "[ ]" };
            for marker in ["- [ ] ", "- [x] ", "- [X] ", "* [ ] ", "* [x] ", "* [X] "] {
                if let Some(rest) = trimmed.strip_prefix(marker) {
                    let bullet = &marker[..1];
                    return format!("{prefix}{bullet} {target_box} {rest}");
                }
            }
            line.to_string()
        })
        .collect();

    let mut joined = lines.join("\n");
    if content.ends_with('\n') {
        joined.push('\n');
    }
    joined
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serialize_and_parse_roundtrip() {
        let note = Note {
            id: "test-12345678".into(),
            title: "水墨清单".into(),
            content: "- [ ] 泡一壶茶\n- [x] 写完核心存储".into(),
            skin: SkinId::TibetSnow,
            paper_color: "celadon".into(),
            celadon_watermark: "smoke".into(),
            ink_variant: "glacier".into(),
            ink_watermark: "peaks".into(),
            workspace: "默认".into(),
            tags: vec!["日常".into(), "雪山".into()],
            pinned: true,
            locked: false,
            is_unlocked: true,
            collapsed: false,
            click_through: false,
            edge_dock: "none".into(),
            opacity: 0.95,
            font_size: 16,
            bounds: NoteBounds::default(),
            archived: false,
            deleted: false,
            file_path: "test.md".into(),
            created_at: "2026-12-28T00:00:00Z".into(),
            updated_at: "2026-12-28T00:00:00Z".into(),
        };

        let md = serialize_note_markdown(&note).unwrap();
        let parsed = parse_note_markdown(&md, "test.md", false);
        assert_eq!(parsed.id, note.id);
        assert_eq!(parsed.skin, SkinId::TibetSnow);
        assert_eq!(parsed.ink_watermark, "peaks");
        assert_eq!(parsed.content, note.content);

        let todos = extract_todos(&parsed);
        assert_eq!(todos.len(), 2);
        assert!(!todos[0].checked);
        assert!(todos[1].checked);

        let toggled = toggle_todo_line(&parsed.content, 1, true);
        assert!(toggled.starts_with("- [x] 泡一壶茶"));
    }

    #[test]
    fn broken_frontmatter_is_distinguished_from_plain_markdown() {
        assert!(!has_broken_frontmatter("纯文本无 frontmatter"));
        let valid = "---\nid: a\ntitle: t\nskin: classic-paper\n---\n\nbody";
        assert!(!has_broken_frontmatter(valid));
        assert!(has_broken_frontmatter("---\nid: a\ntitle: unclosed\n"));
        assert!(has_broken_frontmatter("---\nid: 123\n---\nbody"));
    }

    #[test]
    fn non_finite_yaml_opacity_and_bounds_fall_back_safely() {
        let raw = "---\nid: n1\ntitle: t\nskin: classic-paper\nopacity: .nan\nbounds:\n  x: .nan\n  y: 10.0\n  w: 300.0\n  h: 400.0\n---\n\nhello";
        assert!(!has_broken_frontmatter(raw));
        let note = parse_note_markdown(raw, "n1.md", false);
        assert!(note.opacity.is_finite());
        assert!(note.bounds.x.is_finite());
    }
}
