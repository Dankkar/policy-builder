import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { SceneBoundary, webglSupported } from "@/components/studio/parts";

describe("3D scene fallback", () => {
  it("reports WebGL support from a canvas probe (jsdom has none)", () => {
    expect(webglSupported()).toBe(false);
  });

  it("shows the fallback and keeps children hidden when the scene throws", () => {
    const Boom = (): ReactNode => {
      throw new Error("no webgl context");
    };
    render(
      <SceneBoundary fallback={<p data-testid="no-webgl">scene unavailable</p>}>
        <Boom />
      </SceneBoundary>,
    );
    expect(screen.getByTestId("no-webgl")).toBeInTheDocument();
  });

  it("renders children when nothing fails", () => {
    render(
      <SceneBoundary fallback={<p data-testid="no-webgl">scene unavailable</p>}>
        <p data-testid="scene">scene ok</p>
      </SceneBoundary>,
    );
    expect(screen.getByTestId("scene")).toBeInTheDocument();
    expect(screen.queryByTestId("no-webgl")).not.toBeInTheDocument();
  });
});
