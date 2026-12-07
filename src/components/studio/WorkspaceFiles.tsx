import { Check, ChevronDown, ChevronRight, FilePlus2, Pencil, Trash2, X } from "lucide-react";
import { useState } from "react";
import type { T } from "@/lib/i18n";
import type { Lang, Source } from "@/lib/kyverno/types";
import { cn } from "@/lib/utils";
import { isFileDirty, type WorkspaceEntry } from "@/lib/workspace";

const SOURCES: Source[] = ["policy", "resources", "context"];

interface Props {
  role: Source;
  entries: readonly WorkspaceEntry[];
  appliedEntries: readonly WorkspaceEntry[];
  activePath: string | null;
  open: boolean;
  errorPaths: ReadonlySet<string>;
  lang: Lang;
  t: T;
  onToggleOpen: () => void;
  onSelect: (path: string) => void;
  onAdd: () => void;
  onToggleEnabled: (path: string) => void;
  onChangeRole: (path: string, nextRole: Source) => void;
  onRename: (oldPath: string, newPath: string) => { ok: true; path: string } | { ok: false; reason: "empty" | "duplicate" };
  onDelete: (path: string) => void;
}

export function WorkspaceFiles({
  role,
  entries,
  appliedEntries,
  activePath,
  open,
  errorPaths,
  lang,
  t,
  onToggleOpen,
  onSelect,
  onAdd,
  onToggleEnabled,
  onChangeRole,
  onRename,
  onDelete,
}: Props) {
  const [filter, setFilter] = useState("");
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [confirmDeletePath, setConfirmDeletePath] = useState<string | null>(null);

  const roleEntries = entries.filter((e) => e.role === role);
  const enabledCount = roleEntries.filter((e) => e.enabled).length;
  const visible = filter.trim()
    ? roleEntries.filter((e) => e.path.toLowerCase().includes(filter.trim().toLowerCase()))
    : roleEntries;
  const activeDirty = activePath ? isFileDirty(activePath, entries, appliedEntries) : false;
  const activeError = activePath ? errorPaths.has(activePath) : false;

  const commitRename = (oldPath: string) => {
    const res = onRename(oldPath, renameDraft);
    if (!res.ok) {
      setRenameError(res.reason === "duplicate" ? t("duplicatePath") : null);
      if (res.reason === "empty") setRenamingPath(null);
      return;
    }
    setRenamingPath(null);
    setRenameError(null);
  };

  return (
    <div className="border-b bg-muted/40">
      <div className="flex items-center gap-2 px-3 py-1.5 text-xs" data-testid="file-bar">
        <button
          type="button"
          onClick={onToggleOpen}
          aria-expanded={open}
          aria-controls="workspace-file-explorer"
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left hover:text-primary"
        >
          {open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
          <span className="shrink-0 font-medium text-muted-foreground">{t("filesLabel")}</span>
          {roleEntries.length > 0 && (
            <span className="shrink-0 rounded-xs bg-muted px-1 py-0.2 font-mono text-[10px] text-muted-foreground">
              {enabledCount}/{roleEntries.length}
            </span>
          )}
          <span className="truncate font-mono text-foreground">{activePath ?? "—"}</span>
          {activeDirty && (
            <span className="size-1.5 shrink-0 rounded-full bg-audit-ink" title={t("unsaved")} aria-label={t("unsaved")} />
          )}
          {activeError && <span className="size-1.5 shrink-0 rounded-full bg-block" aria-hidden />}
        </button>
        <button
          type="button"
          onClick={onAdd}
          className="inline-flex shrink-0 items-center gap-1 rounded-sm border bg-background px-2 py-0.5 text-[11px] font-medium hover:bg-accent"
        >
          <FilePlus2 className="size-3" />
          {t("newFile")}
        </button>
      </div>

      {open && (
        <div id="workspace-file-explorer" data-testid="file-explorer" className="border-t bg-card/60 px-3 py-2">
          {roleEntries.length > 5 && (
            <input
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              placeholder={t("filterFiles")}
              aria-label={t("filterFiles")}
              className="mb-2 h-7 w-full rounded-md border bg-background px-2 text-xs"
            />
          )}
          {roleEntries.length === 0 ? (
            <div className="flex items-center justify-between gap-2 py-1 text-xs text-muted-foreground">
              <span>{t("noFilesInTab")}</span>
              <button
                type="button"
                onClick={onAdd}
                className="underline hover:text-foreground"
              >
                + {t("newFile")}
              </button>
            </div>
          ) : (
            <ul className="max-h-48 space-y-1 overflow-auto">
              {visible.map((entry) => {
                const isSelected = entry.path === activePath;
                const entryDirty = isFileDirty(entry.path, entries, appliedEntries);
                const hasError = errorPaths.has(entry.path);
                const isRenaming = renamingPath === entry.path;
                const isConfirmDelete = confirmDeletePath === entry.path;

                return (
                  <li
                    key={entry.path}
                    className={cn(
                      "flex flex-wrap items-center gap-1.5 rounded-sm px-1.5 py-1 text-xs",
                      isSelected ? "bg-accent" : "hover:bg-muted/70",
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={entry.enabled}
                      onChange={() => onToggleEnabled(entry.path)}
                      aria-label={`${entry.path} ${lang === "vi" ? "bật/tắt trong mô phỏng" : "toggle in simulation"}`}
                    />

                    {isRenaming ? (
                      <div className="flex min-w-0 flex-1 items-center gap-1">
                        <input
                          value={renameDraft}
                          onChange={(e) => {
                            setRenameDraft(e.target.value);
                            setRenameError(null);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") commitRename(entry.path);
                            if (e.key === "Escape") {
                              setRenamingPath(null);
                              setRenameError(null);
                            }
                          }}
                          aria-label={t("renameFile")}
                          autoFocus
                          className="h-6 min-w-0 flex-1 rounded-sm border bg-background px-1.5 font-mono text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => commitRename(entry.path)}
                          aria-label={lang === "vi" ? "Lưu tên" : "Save name"}
                          className="rounded-sm p-0.5 hover:bg-muted"
                        >
                          <Check className="size-3.5 text-allow" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingPath(null);
                            setRenameError(null);
                          }}
                          aria-label={t("importCancel")}
                          className="rounded-sm p-0.5 hover:bg-muted"
                        >
                          <X className="size-3.5" />
                        </button>
                        {renameError && <span className="text-[11px] text-block">{renameError}</span>}
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          onSelect(entry.path);
                          setConfirmDeletePath(null);
                        }}
                        className={cn(
                          "flex min-w-0 flex-1 items-center gap-1.5 text-left font-mono text-xs",
                          isSelected && "font-medium",
                          !entry.enabled && "text-muted-foreground line-through",
                        )}
                      >
                        <span className="truncate">{entry.path}</span>
                        {entryDirty && (
                          <span className="size-1.5 shrink-0 rounded-full bg-audit-ink" title={t("unsaved")} />
                        )}
                        {hasError && <span className="size-1.5 shrink-0 rounded-full bg-block" />}
                      </button>
                    )}

                    <select
                      aria-label={`${entry.path} role`}
                      value={entry.role}
                      onChange={(e) => onChangeRole(entry.path, e.target.value as Source)}
                      className="h-6 rounded-sm border bg-background px-1 text-[11px]"
                    >
                      {SOURCES.map((s) => (
                        <option key={s} value={s}>
                          {t(`tab_${s}`)}
                        </option>
                      ))}
                    </select>

                    {!isRenaming && (
                      <button
                        type="button"
                        onClick={() => {
                          setRenamingPath(entry.path);
                          setRenameDraft(entry.path);
                          setRenameError(null);
                          setConfirmDeletePath(null);
                        }}
                        aria-label={`${t("renameFile")}: ${entry.path}`}
                        title={t("renameFile")}
                        className="rounded-sm p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
                      >
                        <Pencil className="size-3" />
                      </button>
                    )}

                    {isConfirmDelete ? (
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            onDelete(entry.path);
                            setConfirmDeletePath(null);
                          }}
                          className="rounded-sm bg-block px-1.5 py-0.5 text-[10px] font-medium text-white"
                        >
                          {t("deleteFile")}
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeletePath(null)}
                          className="rounded-sm border bg-background px-1.5 py-0.5 text-[10px]"
                        >
                          {t("importCancel")}
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          if (entryDirty) setConfirmDeletePath(entry.path);
                          else onDelete(entry.path);
                        }}
                        aria-label={`${t("deleteFile")}: ${entry.path}`}
                        title={t("deleteFile")}
                        className="rounded-sm p-1 text-muted-foreground hover:bg-muted hover:text-block"
                      >
                        <Trash2 className="size-3" />
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
