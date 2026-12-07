import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WorkspaceFiles } from "@/components/studio/WorkspaceFiles";
import { makeT } from "@/lib/i18n";
import type { Source } from "@/lib/kyverno/types";
import { renameWorkspaceFile, type WorkspaceEntry } from "@/lib/workspace";

afterEach(cleanup);

const SAMPLE_ENTRIES: WorkspaceEntry[] = [
  {
    path: "policies/security/disallow-latest.yaml",
    role: "policy",
    content: "apiVersion: kyverno.io/v1\nkind: ClusterPolicy",
    enabled: true,
  },
  {
    path: "policies/baseline/require-labels.yaml",
    role: "policy",
    content: "apiVersion: kyverno.io/v1\nkind: ClusterPolicy",
    enabled: true,
  },
  {
    path: "manifests/ns-demo.yaml",
    role: "resources",
    content: "apiVersion: v1\nkind: Namespace",
    enabled: true,
  },
  {
    path: "context.yaml",
    role: "context",
    content: "variables: {}",
    enabled: true,
  },
];

describe("WorkspaceFiles vertical file-tab sidebar", () => {
  it("renders Policy & Resources top tabs plus pinned Context tab with exact aria-pressed button labels", () => {
    const onChangeTab = vi.fn();
    render(
      <WorkspaceFiles
        role="resources"
        entries={SAMPLE_ENTRIES}
        appliedEntries={SAMPLE_ENTRIES}
        activePath="manifests/ns-demo.yaml"
        errorPaths={new Set()}
        lang="en"
        t={makeT("en")}
        onChangeTab={onChangeTab}
        onSelect={vi.fn()}
        onAdd={vi.fn()}
        onToggleEnabled={vi.fn()}
        onRename={() => ({ ok: true, path: "x.yaml" })}
        onDelete={vi.fn()}
      />,
    );

    const buttons = screen.getAllByRole("button");
    expect(
      buttons.some((b) => b.getAttribute("aria-pressed") === "true" && b.textContent?.trim() === "Resources"),
    ).toBe(true);
    expect(
      buttons.some((b) => b.getAttribute("aria-pressed") === "false" && b.textContent?.trim() === "Policy"),
    ).toBe(true);
    expect(
      buttons.some((b) => b.getAttribute("aria-pressed") === "false" && b.textContent?.trim() === "Context"),
    ).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Policy" }));
    expect(onChangeTab).toHaveBeenCalledWith("policy");

    fireEvent.click(screen.getByRole("button", { name: "Context" }));
    expect(onChangeTab).toHaveBeenCalledWith("context");
  });

  it("displays basename first with folder path sublabel and supports ArrowDown/ArrowUp keyboard navigation", () => {
    function Harness() {
      const [activePath, setActivePath] = useState("policies/security/disallow-latest.yaml");
      return (
        <WorkspaceFiles
          role="policy"
          entries={SAMPLE_ENTRIES}
          appliedEntries={SAMPLE_ENTRIES}
          activePath={activePath}
          errorPaths={new Set()}
          lang="en"
          t={makeT("en")}
          onChangeTab={vi.fn()}
          onSelect={setActivePath}
          onAdd={vi.fn()}
          onToggleEnabled={vi.fn()}
          onRename={() => ({ ok: true, path: "x.yaml" })}
          onDelete={vi.fn()}
        />
      );
    }

    render(<Harness />);
    const tablist = screen.getByRole("tablist");
    expect(tablist).toHaveAttribute("aria-orientation", "vertical");

    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    const firstTab = tabs[0]!;
    const secondTab = tabs[1]!;

    expect(firstTab).toHaveTextContent("disallow-latest.yaml");
    expect(firstTab).toHaveTextContent("policies/security");
    expect(firstTab).toHaveAttribute("aria-selected", "true");

    firstTab.focus();
    fireEvent.keyDown(firstTab, { key: "ArrowDown" });
    expect(secondTab).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(secondTab);

    fireEvent.keyDown(secondTab, { key: "ArrowUp" });
    expect(firstTab).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(firstTab);
  });

  it("supports checkbox toggle, inline rename with duplicate validation, dirty delete confirmation, and filter above 5 files", () => {
    const t = makeT("en");
    const manyEntries: WorkspaceEntry[] = [
      ...SAMPLE_ENTRIES,
      { path: "policies/extra-1.yaml", role: "policy", content: "# edited draft", enabled: true },
      { path: "policies/extra-2.yaml", role: "policy", content: "c", enabled: true },
      { path: "policies/extra-3.yaml", role: "policy", content: "d", enabled: true },
      { path: "policies/extra-4.yaml", role: "policy", content: "e", enabled: true },
    ];
    const onDelete = vi.fn();
    const onToggleEnabled = vi.fn();

    function Harness() {
      const [role, setRole] = useState<Source>("policy");
      const [entries, setEntries] = useState(manyEntries);
      const [activePath, setActivePath] = useState("policies/security/disallow-latest.yaml");
      return (
        <WorkspaceFiles
          role={role}
          entries={entries}
          appliedEntries={SAMPLE_ENTRIES}
          activePath={activePath}
          errorPaths={new Set(["policies/baseline/require-labels.yaml"])}
          lang="en"
          t={t}
          onChangeTab={setRole}
          onSelect={setActivePath}
          onAdd={vi.fn()}
          onToggleEnabled={(path) => onToggleEnabled(path)}
          onRename={(oldPath, newPath) => {
            const res = renameWorkspaceFile(entries, oldPath, newPath);
            if (!res.ok) return res;
            setEntries(res.entries);
            setActivePath(res.path);
            return { ok: true, path: res.path };
          }}
          onDelete={(path) => {
            onDelete(path);
            setEntries((prev) => prev.filter((item) => item.path !== path));
          }}
        />
      );
    }

    render(<Harness />);

    const filterInput = screen.getByLabelText(t("filterFiles"));
    fireEvent.change(filterInput, { target: { value: "disallow" } });
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    fireEvent.change(filterInput, { target: { value: "" } });
    expect(screen.getAllByRole("tab")).toHaveLength(6);

    fireEvent.click(screen.getByLabelText("Include policies/security/disallow-latest.yaml in run"));
    expect(onToggleEnabled).toHaveBeenCalledWith("policies/security/disallow-latest.yaml");

    fireEvent.click(
      screen.getByRole("button", { name: `${t("renameFile")}: policies/security/disallow-latest.yaml` }),
    );
    const renameInput = screen.getByRole("textbox", { name: t("renameFile") });
    fireEvent.change(renameInput, { target: { value: "policies/baseline/require-labels.yaml" } });
    fireEvent.submit(renameInput.closest("form")!);
    expect(screen.getByRole("alert")).toHaveTextContent(t("duplicatePath"));

    fireEvent.change(renameInput, { target: { value: "policies/security/no-latest.yaml" } });
    fireEvent.submit(renameInput.closest("form")!);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getAllByRole("tab")[0]).toHaveTextContent("no-latest.yaml");

    // Delete dirty file triggers inline alertdialog confirmation
    fireEvent.click(screen.getByRole("button", { name: `${t("deleteFile")}: policies/extra-1.yaml` }));
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t("deleteFile") }));
    expect(onDelete).toHaveBeenCalledWith("policies/extra-1.yaml");
  });
});
