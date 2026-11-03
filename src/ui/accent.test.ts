import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import type { ComponentView, TargetView } from "@/lib/api/views";
import type { TargetConfig } from "@/lib/config/target-config";
import { buildAccent, buttonClass } from "@/ui/accent";
import { GenerateTab } from "@/ui/generate-tab";
import { LabControls } from "@/ui/lab";
import { Onboard } from "@/ui/onboard";
import { StudioUsageSheet } from "@/ui/studio-usage";
import { TokenControl } from "@/ui/token-context";

describe("buttonClass", () => {
  test("the next action is pen-filled and every other button is quiet", () => {
    expect(buttonClass(true)).toBe("button");
    expect(buttonClass(false)).toBe("button button--quiet");
  });
});

describe("buildAccent", () => {
  test.each([
    [0, false, "preview"],
    [0, true, "write"],
    [1, false, "proposals"],
    [3, true, "proposals"],
  ] as const)("%i pending, previewed %s gives %s", (pending, previewed, accent) => {
    expect(buildAccent(pending, previewed)).toBe(accent);
  });
});

/** The labels of the pen-filled buttons and links in `html`; quiet ones carry `button--quiet`. */
function penFilled(html: string): string[] {
  return [...html.matchAll(/<(?:button|a)\b[^>]*class="button"[^>]*>([^<]*)</g)].map((m) =>
    (m[1] ?? "").trim(),
  );
}

const config = {
  id: "app",
  repoPath: "/work/app",
  studioPath: "/work/app_studio",
  usage: "run-from-studio",
} as unknown as TargetConfig;

const view = { config } as unknown as TargetView;

const component = {
  name: "hooks",
  proposal: { settings: undefined, sources: {} },
  agentProposal: null,
} as unknown as ComponentView;

describe("one accent per screen", () => {
  test.each<[string, string[], ComponentType<never>, Record<string, unknown>]>([
    ["the lab controls", [], LabControls, { targetId: "app" }],
    ["the masthead without a token", [], TokenControl, {}],
    ["the usage sheet", [], StudioUsageSheet, { config, onSaved: () => {} }],
    ["the onboarding form before detection", ["Detect settings"], Onboard, {}],
    [
      "the generate tab before a preview",
      ["Preview changes"],
      GenerateTab,
      { view, component, onChanged: () => {} },
    ],
  ])("%s pen-fills only %j", (_name, labels, element, props) => {
    const html = renderToStaticMarkup(createElement(element, props as never));
    expect(penFilled(html)).toEqual(labels);
  });
});
