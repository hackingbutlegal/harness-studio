import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { OtherSettings } from "@/ui/onboard";

function render(props: { problem: string | null; mustShow: boolean }): string {
  return renderToStaticMarkup(
    createElement(OtherSettings, {
      text: '{"id":"app"}',
      example: [{ kind: "reach" }],
      onChange: () => {},
      ...props,
    }),
  );
}

describe("OtherSettings", () => {
  test("folds the JSON editor and the readiness example away by default", () => {
    const html = render({ problem: null, mustShow: false });
    expect(html).toMatch(/^<details class="fold"><summary>/);
    expect(html).not.toContain(" open=");
    expect(html).toContain('id="draft-config"');
    expect(html).toContain("&quot;kind&quot;: &quot;reach&quot;");
  });

  test.each([
    ["a JSON problem", { problem: "Other settings must be valid JSON", mustShow: true }],
    ["a taken id", { problem: null, mustShow: true }],
  ])("holds the fold open for %s", (_name, props) => {
    const html = render(props);
    expect(html).toContain('<details class="fold" open="">');
    if (props.problem !== null) {
      expect(html).toContain(`<p class="notice notice--error">${props.problem}</p>`);
      expect(html).toContain('aria-invalid="true"');
    }
  });
});
