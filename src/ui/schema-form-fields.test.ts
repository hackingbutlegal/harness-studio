import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { hooksConfigSchema } from "@/lib/components/hooks/config";
import { componentConfigSchema } from "@/lib/config/target-config";
import { SchemaForm } from "@/ui/schema-form-fields";

function render(props: {
  schema: Record<string, unknown>;
  value: unknown;
  sources?: Record<string, "detected" | "default">;
  errors?: Record<string, string>;
}): string {
  return renderToStaticMarkup(
    createElement(SchemaForm, {
      schema: props.schema,
      value: props.value,
      sources: props.sources ?? {},
      errors: props.errors ?? {},
      onChange: () => {},
    }),
  );
}

describe("SchemaForm", () => {
  const hooks = z.toJSONSchema(hooksConfigSchema, { target: "draft-2020-12" });

  it("renders a discriminated union as a select over the jobs and the chosen job's fields", () => {
    const html = render({
      schema: hooks,
      value: { job: "control", probeCommand: "sudo true" },
      sources: { "/probeCommand": "default" },
    });
    expect(html).toContain('<option value="control" selected="">control</option>');
    expect(html).toContain('<option value="observe">observe</option>');
    expect(html).toContain("probeCommand");
    expect(html).toContain("default");
    expect(html).not.toContain("logFile");
  });

  it("shows the other job's fields once it is chosen", () => {
    const html = render({ schema: hooks, value: { job: "observe" } });
    expect(html).toContain("logFile");
    expect(html).not.toContain("probeCommand");
  });

  it("renders the readiness list as a table row per probe with its error", () => {
    const schema = z.toJSONSchema(componentConfigSchema("local-validation")!, {
      target: "draft-2020-12",
    });
    const html = render({
      schema,
      value: [{ kind: "tool", run: { command: "pnpm test" } }],
      errors: { "/0/run": "must not be empty" },
    });
    expect(html).toContain("<table");
    expect(html).toContain("pnpm test");
    expect(html).toContain(`<option value="tool" selected="">tool</option>`);
    expect(html).toContain("must not be empty");
    expect(html).toContain("Add row");
  });
});
