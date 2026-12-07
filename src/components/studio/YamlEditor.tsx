import { yaml } from "@codemirror/lang-yaml";
import { Prec } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import CodeMirror from "@uiw/react-codemirror";
import { useEffect, useMemo, useRef, useState } from "react";
import { findResourceOffset, findRuleOffset, type RuleIdentity } from "@/lib/kyverno/resource-location";
import type { ResourceResult } from "@/lib/kyverno/types";

const theme = EditorView.theme({
  "&": { height: "100%", fontSize: "12.5px", backgroundColor: "var(--card)", color: "var(--foreground)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.55", overscrollBehavior: "contain" },
  ".cm-gutters": { backgroundColor: "var(--muted)", color: "var(--muted-foreground)", border: "none" },
  ".cm-activeLine": { backgroundColor: "color-mix(in oklab, var(--accent) 55%, transparent)" },
  ".cm-activeLineGutter": { backgroundColor: "var(--accent)" },
});

export default function YamlEditor({
  value,
  onChange,
  onSave,
  label,
  reveal,
  revealRule,
  revealLine,
}: {
  value: string;
  onChange: (value: string) => void;
  onSave: () => void;
  label: string;
  reveal?: { resource: Pick<ResourceResult, "kind" | "name" | "namespace">; request: number } | null;
  revealRule?: (RuleIdentity & { request: number }) | null;
  revealLine?: { line: number; request: number } | null;
}) {
  const [view, setView] = useState<EditorView | null>(null);
  const save = useRef(onSave);
  save.current = onSave;
  const extensions = useMemo(
    () => [
      yaml(),
      theme,
      EditorView.contentAttributes.of({ "aria-label": label }),
      Prec.highest(
        keymap.of([
          {
            key: "Mod-s",
            preventDefault: true,
            run: () => {
              save.current();
              return true;
            },
          },
        ]),
      ),
    ],
    [label],
  );
  useEffect(() => {
    if (!view) return;
    const text = view.state.doc.toString();
    let offset: number | null = null;
    if (reveal) offset = findResourceOffset(text, reveal.resource);
    else if (revealRule) offset = findRuleOffset(text, revealRule);
    else if (revealLine) {
      const lineNo = Math.min(Math.max(1, revealLine.line), view.state.doc.lines);
      offset = view.state.doc.line(lineNo).from;
    }
    if (offset === null || offset === undefined) return;
    view.dispatch({
      selection: { anchor: offset },
      effects: EditorView.scrollIntoView(offset, { y: "center" }),
    });
  }, [view, reveal, revealRule, revealLine]);

  return (
    <CodeMirror
      onCreateEditor={setView}
      value={value}
      onChange={onChange}
      extensions={extensions}
      height="100%"
      className="h-full"
      basicSetup={{ foldGutter: true, highlightActiveLine: true, tabSize: 2 }}
    />
  );
}
