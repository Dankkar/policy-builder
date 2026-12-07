import { useRef, useState, type KeyboardEvent } from "react";
import { Check, FilePlus2, Pencil, Trash2, X } from "lucide-react";
import { Segmented } from "@/components/studio/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { T } from "@/lib/i18n";
import type { Lang, Source } from "@/lib/kyverno/types";
import { cn } from "@/lib/utils";
import { isFileDirty, type WorkspaceEntry } from "@/lib/workspace";

const PRIMARY_TABS: Source[] = ["policy", "resources"];

export interface WorkspaceFilesProps {
  role: Source;
  entries: readonly WorkspaceEntry[];
  appliedEntries: readonly WorkspaceEntry[];
  activePath: string | null;
  errorPaths: ReadonlySet<string>;
  lang: Lang;
  t: T;
  onChangeTab: (role: Source) => void;
  onSelect: (path: string) => void;
  onAdd: () => void;
  onToggleEnabled: (path: string) => void;
  onRename: (oldPath: string, newPath: string) => { ok: true; path: string } | { ok: false; reason: "empty" | "duplicate" };
  onDelete: (path: string) => void;
}

function splitPath(path: string): { dir: string; base: string } {
  const idx = path.lastIndexOf("/");
  if (idx === -1) return { dir: "", base: path };
  return { dir: path.slice(0, idx), base: path.slice(idx + 1) };
}

export function WorkspaceFiles({
  role,
  entries,
  appliedEntries,
  activePath,
  errorPaths,
  lang,
  t,
  onChangeTab,
  onSelect,
  onAdd,
  onToggleEnabled,
  onRename,
  onDelete,
}: WorkspaceFilesProps) {
  const [filter, setFilter] = useState("");
  const [editingPath, setEditingPath] = useState<string | null>(null);
  const [draftPath, setDraftPath] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());

  const roleEntries = entries.filter((entry) => entry.role === role);
  const contextCount = entries.filter((entry) => entry.role === "context").length;
  const enabledCount = roleEntries.filter((entry) => entry.enabled).length;
  const canDelete = roleEntries.length > 1 || role !== "policy";

  const normalizedFilter = roleEntries.length > 5 ? filter.trim().toLowerCase() : "";
  const visible = normalizedFilter
    ? roleEntries.filter((entry) => entry.path.toLowerCase().includes(normalizedFilter))
    : roleEntries;

  const switchRole = (nextRole: Source) => {
    setEditingPath(null);
    setRenameError(null);
    setConfirmDeletePath(null);
    onChangeTab(nextRole);
  };

  const submitRename = () => {
    if (!editingPath) return;
    const trimmed = draftPath.trim();
    if (trimmed === editingPath) {
      setEditingPath(null);
      setRenameError(null);
      return;
    }
    const result = onRename(editingPath, trimmed);
    if (!result.ok) {
      setRenameError(
        result.reason === "duplicate"
          ? t("duplicatePath")
          : lang === "vi"
            ? "Tên tệp không được để trống."
            : "File path cannot be empty.",
      );
      return;
    }
    setEditingPath(null);
    setRenameError(null);
  };

  const handleTabKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (visible.length === 0) return;
    let nextIndex = -1;
    if (e.key === "ArrowDown") nextIndex = (index + 1) % visible.length;
    else if (e.key === "ArrowUp") nextIndex = (index - 1 + visible.length) % visible.length;
    else if (e.key === "Home") nextIndex = 0;
    else if (e.key === "End") nextIndex = visible.length - 1;
    if (nextIndex === -1) return;

    e.preventDefault();
    const target = visible[nextIndex];
    if (!target) return;
    onSelect(target.path);
    tabRefs.current.get(target.path)?.focus();
  };

  return (
    <aside
      aria-label={t("filesLabel")}
      className="flex min-h-0 flex-col border-b bg-muted/35 md:border-r md:border-b-0"
    >
      <div className="border-b p-2">
        <Segmented<Source>
          label={t("editorAria")}
          value={role}
          onChange={switchRole}
          options={PRIMARY_TABS.map((s) => ({ value: s, label: t(`tab_${s}`) }))}
          className="grid w-full grid-cols-2"
        />
      </div>

      <div className="flex items-center justify-between gap-2 border-b px-2.5 py-1.5">
        <span className="text-[11px] font-medium tabular-nums text-muted-foreground">
          {enabledCount}/{roleEntries.length}
        </span>
        <Button type="button" variant="ghost" size="sm" className="h-6 px-1.5 text-[11px]" onClick={onAdd}>
          <FilePlus2 className="size-3" />
          {t("newFile")}
        </Button>
      </div>

      {roleEntries.length > 5 && (
        <div className="border-b p-2">
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t("filterFiles")}
            aria-label={t("filterFiles")}
            className="h-7 bg-background text-xs"
          />
        </div>
      )}

      <div
        role="tablist"
        aria-orientation="vertical"
        aria-label={t("filesLabel")}
        data-testid="file-explorer"
        className="max-h-48 min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1.5 md:max-h-none"
      >
        {visible.length === 0 ? (
          <p className="px-2 py-3 text-xs text-muted-foreground">{t("noFilesInTab")}</p>
        ) : (
          visible.map((entry, index) => {
            const isSelected = activePath === entry.path;
            const isDirty = isFileDirty(entry.path, entries, appliedEntries);
            const hasError = errorPaths.has(entry.path);
            const { dir, base } = splitPath(entry.path);

            if (editingPath === entry.path) {
              return (
                <form
                  key={entry.path}
                  onSubmit={(e) => {
                    e.preventDefault();
                    submitRename();
                  }}
                  className="space-y-1 rounded-md border bg-card p-1.5 shadow-xs"
                >
                  <div className="flex items-center gap-1">
                    <Input
                      autoFocus
                      value={draftPath}
                      onChange={(e) => {
                        setDraftPath(e.target.value);
                        if (renameError) setRenameError(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          setEditingPath(null);
                          setRenameError(null);
                        }
                      }}
                      aria-label={t("renameFile")}
                      className="h-6 min-w-0 flex-1 px-1.5 font-mono text-[11px]"
                    />
                    <button
                      type="submit"
                      aria-label={lang === "vi" ? "Lưu tên" : "Save name"}
                      className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
                    >
                      <Check className="size-3" />
                    </button>
                    <button
                      type="button"
                      aria-label={t("importCancel")}
                      onClick={() => {
                        setEditingPath(null);
                        setRenameError(null);
                      }}
                      className="cursor-pointer rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground"
                    >
                      <X className="size-3" />
                    </button>
                  </div>
                  {renameError && (
                    <p role="alert" className="text-[11px] leading-tight text-destructive">
                      {renameError}
                    </p>
                  )}
                </form>
              );
            }

            if (confirmDeletePath === entry.path) {
              return (
                <div
                  key={entry.path}
                  role="alertdialog"
                  aria-label={t("deleteFile")}
                  className="space-y-1.5 rounded-md border border-destructive/40 bg-card p-2 text-[11px] shadow-xs"
                >
                  <p className="leading-snug text-foreground">{t("deleteDirtyConfirm")}</p>
                  <div className="flex items-center justify-end gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => setConfirmDeletePath(null)}
                    >
                      {t("importCancel")}
                    </Button>
                    <Button
                      type="button"
                      variant="destructive"
                      size="sm"
                      className="h-6 px-2 text-[11px]"
                      onClick={() => {
                        setConfirmDeletePath(null);
                        onDelete(entry.path);
                      }}
                    >
                      {t("deleteFile")}
                    </Button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={entry.path}
                className={cn(
                  "group/row flex items-start gap-1.5 rounded-md border px-2 py-1.5 transition-colors duration-150",
                  isSelected
                    ? "border-border/80 bg-card text-foreground shadow-xs"
                    : "border-transparent text-muted-foreground hover:bg-card/65 hover:text-foreground",
                )}
              >
                <input
                  type="checkbox"
                  checked={entry.enabled}
                  onChange={() => onToggleEnabled(entry.path)}
                  aria-label={
                    lang === "vi" ? `Bật hoặc tắt ${entry.path}` : `Include ${entry.path} in run`
                  }
                  className="mt-0.5 size-3.5 shrink-0 cursor-pointer accent-primary"
                />
                <button
                  ref={(el) => {
                    if (el) tabRefs.current.set(entry.path, el);
                    else tabRefs.current.delete(entry.path);
                  }}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  title={entry.path}
                  onClick={() => onSelect(entry.path)}
                  onKeyDown={(e) => handleTabKeyDown(e, index)}
                  className="min-w-0 flex-1 cursor-pointer text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="flex items-center gap-1">
                    <span
                      className={cn(
                        "truncate text-xs font-medium",
                        !entry.enabled && "line-through opacity-60",
                      )}
                    >
                      {base}
                    </span>
                    {isDirty && (
                      <span
                        aria-label={t("unsaved")}
                        title={t("unsaved")}
                        className="size-1.5 shrink-0 rounded-full bg-audit-ink"
                      />
                    )}
                    {hasError && (
                      <span
                        aria-label={lang === "vi" ? "Lỗi YAML" : "YAML error"}
                        title={lang === "vi" ? "Lỗi YAML" : "YAML error"}
                        className="size-1.5 shrink-0 rounded-full bg-destructive"
                      />
                    )}
                  </span>
                  {dir ? (
                    <span className="block truncate font-mono text-[10px] leading-tight text-muted-foreground">
                      {dir}
                    </span>
                  ) : null}
                </button>
                <div
                  className={cn(
                    "flex shrink-0 items-center gap-0.5 transition-opacity",
                    isSelected
                      ? "opacity-100"
                      : "opacity-100 md:opacity-0 md:group-hover/row:opacity-100 md:group-focus-within/row:opacity-100",
                  )}
                >
                    <button
                      type="button"
                      aria-label={`${t("renameFile")}: ${entry.path}`}
                      title={t("renameFile")}
                      onClick={() => {
                        setConfirmDeletePath(null);
                        setEditingPath(entry.path);
                        setDraftPath(entry.path);
                        setRenameError(null);
                      }}
                      className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-foreground"
                    >
                      <Pencil className="size-3" />
                    </button>
                    {canDelete && (
                      <button
                        type="button"
                        aria-label={`${t("deleteFile")}: ${entry.path}`}
                        title={t("deleteFile")}
                        onClick={() => {
                          if (isDirty) setConfirmDeletePath(entry.path);
                          else onDelete(entry.path);
                        }}
                        className="cursor-pointer rounded p-0.5 text-muted-foreground hover:bg-secondary hover:text-destructive"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    )}
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="mt-auto flex items-center justify-between gap-2 border-t bg-muted/45 p-2">
        <button
          type="button"
          aria-pressed={role === "context"}
          onClick={() => switchRole("context")}
          className={cn(
            "flex-1 cursor-pointer rounded-sm px-2.5 py-1 text-left text-xs font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            role === "context"
              ? "bg-card text-foreground shadow-xs"
              : "text-muted-foreground hover:bg-card/65 hover:text-foreground",
          )}
        >
          {t("tab_context")}
        </button>
        <span className="pr-1 text-[11px] tabular-nums text-muted-foreground">{contextCount}</span>
      </div>
    </aside>
  );
}
