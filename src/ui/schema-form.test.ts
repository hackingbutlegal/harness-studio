import { describe, expect, it } from "vitest";
import { z } from "zod";
import { componentConfigSchema } from "@/lib/config/target-config";
import { contextManagementConfigSchema } from "@/lib/components/context-management/config";
import {
  arrayToLines,
  emptyRow,
  chooseVariant,
  chosenOption,
  fieldKind,
  getAt,
  linesToArray,
  messageErrors,
  rowKeys,
  setAt,
  sourceTag,
  variantsOf,
} from "@/ui/schema-form";

describe("fieldKind", () => {
  it("maps scalar schemas", () => {
    expect(fieldKind({ type: "string", enum: ["a", "b"] })).toBe("select");
    expect(fieldKind({ type: "string" })).toBe("text");
    expect(fieldKind({ type: "boolean" })).toBe("checkbox");
    expect(fieldKind({ type: "number" })).toBe("number");
    expect(fieldKind({ type: "integer" })).toBe("number");
  });

  it("maps arrays and objects", () => {
    expect(fieldKind({ type: "array", items: { type: "string" } })).toBe("lines");
    expect(fieldKind({ type: "array", items: { type: "object", properties: {} } })).toBe("table");
    expect(fieldKind({ type: "array", items: { type: "number" } })).toBe("json");
    expect(fieldKind({ type: "object", properties: {} })).toBe("object");
  });

  it("falls back to json for unions and unknown shapes", () => {
    expect(fieldKind({ anyOf: [{ type: "string" }, { type: "number" }] })).toBe("json");
    expect(fieldKind({})).toBe("json");
    expect(fieldKind({ type: "array" })).toBe("json");
  });

  it("returns variants for the context management filter and predicate", () => {
    const schema = z.toJSONSchema(contextManagementConfigSchema) as Record<string, unknown>;
    const filters = (schema["properties"] as Record<string, Record<string, unknown>>)["filters"];
    const items = (filters ?? {})["items"] as Record<string, unknown>;
    const row = items["properties"] as Record<string, Record<string, unknown>>;
    expect(fieldKind(row["filter"] ?? {})).toBe("variants");
    expect(fieldKind(row["predicate"] ?? {})).toBe("variants");
  });
});

describe("lines", () => {
  it("trims and drops empty lines", () => {
    expect(linesToArray(" a \n\n b\n  \n")).toEqual(["a", "b"]);
    expect(linesToArray("")).toEqual([]);
  });

  it("joins with newlines", () => {
    expect(arrayToLines(["a", "b"])).toBe("a\nb");
    expect(arrayToLines([])).toBe("");
  });
});

describe("getAt and setAt", () => {
  const value = { commands: [{ name: "a" }, { name: "b" }], on: true };

  it("reads nested values and the root", () => {
    expect(getAt(value, "/commands/1/name")).toBe("b");
    expect(getAt(value, "")).toBe(value);
    expect(getAt(value, "/missing/x")).toBeUndefined();
    expect(getAt(value, "/commands/9/name")).toBeUndefined();
  });

  it("returns a new value without mutating the input", () => {
    const next = setAt(value, "/commands/1/name", "c") as typeof value;
    expect(next.commands[1]?.name).toBe("c");
    expect(value.commands[1]?.name).toBe("b");
    expect(next.commands).not.toBe(value.commands);
    expect(next.commands[0]).toBe(value.commands[0]);
  });

  it("creates missing containers and replaces the root", () => {
    expect(setAt(undefined, "/a/b", 1)).toEqual({ a: { b: 1 } });
    expect(setAt(undefined, "/a/0", 1)).toEqual({ a: [1] });
    expect(setAt({ a: 1 }, "", 5)).toBe(5);
  });

  it("escapes slashes in keys", () => {
    expect(setAt({}, "/a~1b", 1)).toEqual({ "a/b": 1 });
    expect(getAt({ "a/b": 2 }, "/a~1b")).toBe(2);
  });
});

describe("emptyRow", () => {
  it("fills required properties by type", () => {
    const row = emptyRow({
      type: "object",
      required: ["a", "b", "c", "d", "e", "f"],
      properties: {
        a: { type: "string" },
        b: { type: "boolean" },
        c: { type: "number" },
        d: { type: "array", items: { type: "string" } },
        e: { type: "object", properties: {} },
        f: { type: "string", enum: ["x", "y"] },
        optional: { type: "string" },
      },
    });
    expect(row).toEqual({ a: "", b: false, c: 0, d: [], e: {}, f: "x" });
  });

  it("is empty without required properties", () => {
    expect(emptyRow({ type: "object", properties: { a: { type: "string" } } })).toEqual({});
  });
});

describe("rowKeys", () => {
  const counter = () => {
    let n = 100;
    return () => n++;
  };

  it("keeps existing keys when the count is unchanged", () => {
    expect(rowKeys([1, 2, 3], 3, counter())).toEqual([1, 2, 3]);
  });

  it("extends with fresh keys and cuts extra ones", () => {
    expect(rowKeys([1, 2], 4, counter())).toEqual([1, 2, 100, 101]);
    expect(rowKeys([1, 2, 3], 1, counter())).toEqual([1]);
    expect(rowKeys([], 0, counter())).toEqual([]);
  });
});

describe("sourceTag", () => {
  const sources = { "/a": "detected", "/a/b": "default" } as const;

  it("prefers the exact pointer, then the nearest ancestor", () => {
    expect(sourceTag(sources, "/a/b")).toBe("default");
    expect(sourceTag(sources, "/a/b/c/d")).toBe("default");
    expect(sourceTag(sources, "/a/x")).toBe("detected");
    expect(sourceTag(sources, "/z")).toBeUndefined();
  });
});

const HOOKS_LIKE = {
  oneOf: [
    {
      type: "object",
      properties: { job: { const: "control" }, deny: { type: "string" } },
      required: ["job"],
    },
    {
      type: "object",
      properties: { job: { const: "observe" }, logFile: { type: "string" } },
      required: ["job"],
    },
  ],
};

describe("variants", () => {
  it("treats a oneOf root as variants", () => {
    expect(fieldKind(HOOKS_LIKE)).toBe("variants");
  });

  it("finds the discriminator and the choices", () => {
    const variants = variantsOf(HOOKS_LIKE);
    expect(variants?.key).toBe("job");
    expect(variants?.options).toEqual(["control", "observe"]);
    expect(variants?.branches["observe"]?.["properties"]).toHaveProperty("logFile");
  });

  it("returns undefined when no property is a constant in every branch", () => {
    expect(variantsOf({ oneOf: [{ type: "string" }, { type: "number" }] })).toBeUndefined();
  });

  it("falls back to json for a oneOf it cannot lay out", () => {
    expect(fieldKind({ oneOf: [{ type: "string" }, { type: "number" }] })).toBe("json");
  });
});

describe("messageErrors", () => {
  it("maps a prettified zod message to pointers relative to the settings", () => {
    const message =
      "Invalid onboard confirm config: ✖ reserved\n  → at components.hooks.commands[1].name\n" +
      "✖ Too small\n  → at readiness[0].command";
    expect(messageErrors(message, "hooks")).toEqual({ "/commands/1/name": "reserved" });
    expect(messageErrors(message, "local-validation")).toEqual({ "/0/command": "Too small" });
  });

  it("returns nothing for text with no paths", () => {
    expect(messageErrors("disk full", "hooks")).toEqual({});
  });
});

describe("variants told apart by shape", () => {
  const schema = z.toJSONSchema(componentConfigSchema("local-validation")!, {
    target: "draft-2020-12",
  }) as Record<string, unknown>;
  const items = schema["items"] as Record<string, unknown>;
  const run = (items["properties"] as Record<string, Record<string, unknown>>)["run"] ?? {};

  it("gives the readiness probe run the kind variants with command and url", () => {
    expect(fieldKind(run)).toBe("variants");
    expect(variantsOf(run)?.options).toEqual(["command", "url"]);
  });

  it("reads the chosen option from the value", () => {
    const variants = variantsOf(run)!;
    expect(chosenOption(variants, { command: "x" })).toBe("command");
    expect(chosenOption(variants, { url: "http://a" })).toBe("url");
    expect(chosenOption(variants, {})).toBeUndefined();
    expect(chosenOption(variants, undefined)).toBeUndefined();
  });

  it("switches to an empty row of the chosen branch", () => {
    const variants = variantsOf(run)!;
    expect(chooseVariant(variants, "url", { command: "x" })).toEqual({
      url: "",
      identityField: "",
      identityEquals: "",
    });
    expect(chooseVariant(variants, "command", { url: "u", identityField: "f" })).toEqual({
      command: "",
    });
  });

  it("keeps properties both branches share", () => {
    const text = { type: "string" };
    const both = {
      anyOf: [
        { type: "object", properties: { a: text, x: text }, required: ["a"] },
        { type: "object", properties: { b: text, x: text }, required: ["b"] },
      ],
    };
    const variants = variantsOf(both)!;
    expect(chooseVariant(variants, "b", { a: "1", x: "keep" })).toEqual({ b: "", x: "keep" });
  });

  it("sets the constant for discriminated branches", () => {
    expect(chooseVariant(variantsOf(HOOKS_LIKE)!, "observe", { job: "control" })).toEqual({
      job: "observe",
    });
  });
});
