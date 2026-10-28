"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

import type { ProposalSource } from "@/lib/components/types";
import {
  arrayToLines,
  chooseVariant,
  chosenOption,
  emptyRow,
  fieldKind,
  getAt,
  linesToArray,
  rowKeys,
  setAt,
  sourceTag,
  variantsOf,
  type FieldKind,
  type JsonSchema,
  type Variants,
} from "@/ui/schema-form";

type FormContext = {
  root: unknown;
  sources: Record<string, ProposalSource>;
  errors: Record<string, string>;
  /** Sets the value at a pointer; `undefined` leaves the key out of the saved settings. */
  set: (pointer: string, next: unknown) => void;
};

type FieldProps = {
  schema: JsonSchema;
  pointer: string;
  required: boolean;
  ctx: FormContext;
};

function record(value: unknown): JsonSchema | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonSchema)
    : undefined;
}

function propertiesOf(schema: JsonSchema): [string, JsonSchema][] {
  const properties = record(schema["properties"]) ?? {};
  return Object.entries(properties).map(([name, child]) => [name, record(child) ?? {}]);
}

function requiredOf(schema: JsonSchema): string[] {
  return Array.isArray(schema["required"]) ? (schema["required"] as string[]) : [];
}

function join(pointer: string, part: string | number): string {
  return `${pointer}/${String(part).replaceAll("~", "~0").replaceAll("/", "~1")}`;
}

function parsesTo(text: string, value: unknown): boolean {
  if (text.trim() === "") return value === undefined;
  try {
    return JSON.stringify(JSON.parse(text)) === JSON.stringify(value);
  } catch {
    return false;
  }
}

function JsonControl({ id, value, onChange }: ControlProps) {
  const [text, setText] = useState(() =>
    value === undefined ? "" : JSON.stringify(value, null, 2),
  );
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    if (parsesTo(text, value)) return;
    setText(value === undefined ? "" : JSON.stringify(value, null, 2));
    setProblem(null);
  }, [value]);
  return (
    <>
      <textarea
        id={id}
        className="textarea textarea--short"
        value={text}
        spellCheck={false}
        aria-invalid={problem !== null}
        onChange={(event) => {
          setText(event.target.value);
          if (event.target.value.trim() === "") {
            setProblem(null);
            return onChange(undefined);
          }
          try {
            onChange(JSON.parse(event.target.value) as unknown);
            setProblem(null);
          } catch (error) {
            setProblem(`Not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
          }
        }}
      />
      {problem !== null && <span className="field-error">{problem}</span>}
    </>
  );
}

type ControlProps = {
  id: string;
  schema: JsonSchema;
  value: unknown;
  onChange: (next: unknown) => void;
};

function SelectControl({ id, schema, value, onChange }: ControlProps) {
  const options = (Array.isArray(schema["enum"]) ? schema["enum"] : []) as string[];
  return (
    <select
      id={id}
      className="input"
      value={typeof value === "string" ? value : ""}
      onChange={(event) => onChange(event.target.value)}
    >
      {typeof value !== "string" && <option value="" />}
      {options.map((option) => (
        <option key={option} value={option}>
          {option}
        </option>
      ))}
    </select>
  );
}

function CheckboxControl({ id, value, onChange }: ControlProps) {
  return (
    <input
      id={id}
      type="checkbox"
      checked={value === true}
      onChange={(event) => onChange(event.target.checked)}
    />
  );
}

function NumberControl({ id, value, onChange }: ControlProps) {
  return (
    <input
      id={id}
      type="number"
      className="input"
      value={typeof value === "number" ? value : ""}
      onChange={(event) =>
        onChange(event.target.value === "" ? undefined : Number(event.target.value))
      }
    />
  );
}

function LinesControl({ id, value, onChange }: ControlProps) {
  return (
    <textarea
      id={id}
      className="textarea textarea--short"
      value={arrayToLines(Array.isArray(value) ? (value as string[]) : [])}
      onChange={(event) => onChange(linesToArray(event.target.value))}
      spellCheck={false}
    />
  );
}

function TextControl({ id, value, onChange }: ControlProps) {
  return (
    <input
      id={id}
      className="input input--mono"
      value={typeof value === "string" ? value : ""}
      onChange={(event) => onChange(event.target.value)}
      spellCheck={false}
    />
  );
}

const CONTROLS: Partial<Record<FieldKind, (props: ControlProps) => ReactNode>> = {
  select: SelectControl,
  checkbox: CheckboxControl,
  number: NumberControl,
  lines: LinesControl,
  text: TextControl,
};

function Control(props: ControlProps) {
  const Leaf = CONTROLS[fieldKind(props.schema)] ?? JsonControl;
  return <Leaf {...props} />;
}

const SOURCE_TEXT: Record<ProposalSource, string> = {
  detected: "detected in the repo",
  default: "default",
  agent: "proposed by Claude",
};

function SourceTag({ ctx, pointer }: { ctx: FormContext; pointer: string }) {
  const source = sourceTag(ctx.sources, pointer);
  if (source === undefined) return null;
  return <span className="tag">{SOURCE_TEXT[source]}</span>;
}

function ObjectFields({ schema, pointer, ctx }: Omit<FieldProps, "required">) {
  const required = requiredOf(schema);
  return (
    <>
      {propertiesOf(schema).map(([name, child]) => (
        <Field
          key={name}
          name={name}
          schema={child}
          pointer={join(pointer, name)}
          required={required.includes(name)}
          ctx={ctx}
        />
      ))}
    </>
  );
}

function withoutKey(branch: JsonSchema, key: string): JsonSchema {
  if (key === "") return branch;
  return {
    ...branch,
    properties: Object.fromEntries(propertiesOf(branch).filter(([name]) => name !== key)),
  };
}

function VariantSelect({
  id,
  variants,
  chosen,
  onChoose,
}: {
  id: string;
  variants: Variants;
  chosen: unknown;
  onChoose: (option: string) => void;
}) {
  return (
    <>
      <label htmlFor={id}>{variants.key === "" ? "type" : variants.key}</label>
      <select
        id={id}
        className="input"
        value={typeof chosen === "string" ? chosen : ""}
        onChange={(event) => onChoose(event.target.value)}
      >
        {typeof chosen !== "string" && <option value="" />}
        {variants.options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </>
  );
}

function VariantsField({ schema, pointer, ctx }: Omit<FieldProps, "required">) {
  const variants = variantsOf(schema);
  if (variants === undefined) return null;
  const current = getAt(ctx.root, pointer);
  const chosen = chosenOption(variants, current);
  const branch = chosen === undefined ? undefined : variants.branches[chosen];
  const choose = (option: string) => ctx.set(pointer, chooseVariant(variants, option, current));
  return (
    <div className="field">
      <VariantSelect
        id={`field${pointer.replaceAll("/", "-")}-variant`}
        variants={variants}
        chosen={chosen}
        onChoose={choose}
      />
      {branch !== undefined && (
        <ObjectFields pointer={pointer} ctx={ctx} schema={withoutKey(branch, variants.key)} />
      )}
    </div>
  );
}

function TableField({ schema, pointer, ctx }: Omit<FieldProps, "required">) {
  const items = record(schema["items"]) ?? {};
  const columns = propertiesOf(items);
  const required = requiredOf(items);
  const rows = getAt(ctx.root, pointer);
  const list = Array.isArray(rows) ? (rows as unknown[]) : [];
  const counter = useRef(0);
  const keys = useRef<number[]>([]);
  keys.current = rowKeys(keys.current, list.length, () => counter.current++);
  const remove = (index: number) => {
    keys.current = keys.current.filter((_, at) => at !== index);
    ctx.set(
      pointer,
      list.filter((_, at) => at !== index),
    );
  };
  return (
    <div className="scroll-x">
      <table className="register form-table">
        <thead>
          <tr>
            {columns.map(([name]) => (
              <th key={name}>{name}</th>
            ))}
            <th />
          </tr>
        </thead>
        <tbody>
          {list.map((_row, index) => {
            const rowPointer = join(pointer, index);
            return (
              <tr key={keys.current[index]}>
                {columns.map(([name, child]) => (
                  <td key={name}>
                    <Field
                      schema={child}
                      pointer={join(rowPointer, name)}
                      required={required.includes(name)}
                      ctx={ctx}
                      bare
                    />
                  </td>
                ))}
                <td>
                  <button
                    type="button"
                    className="button button--quiet"
                    onClick={() => remove(index)}
                  >
                    Remove
                  </button>
                  {ctx.errors[rowPointer] !== undefined && (
                    <span className="field-error">{ctx.errors[rowPointer]}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <button
        type="button"
        className="button button--quiet"
        onClick={() => ctx.set(pointer, [...list, emptyRow(items)])}
      >
        Add row
      </button>
    </div>
  );
}

function isBlank(next: unknown): boolean {
  return next === undefined || next === "" || (Array.isArray(next) && next.length === 0);
}

type NamedFieldProps = FieldProps & { name?: string; bare?: boolean };

function Nested({ schema, pointer, ctx }: Omit<FieldProps, "required">) {
  switch (fieldKind(schema)) {
    case "object":
      return (
        <fieldset className="form-group">
          <ObjectFields schema={schema} pointer={pointer} ctx={ctx} />
        </fieldset>
      );
    case "variants":
      return <VariantsField schema={schema} pointer={pointer} ctx={ctx} />;
    case "table":
      return <TableField schema={schema} pointer={pointer} ctx={ctx} />;
    default:
      return null;
  }
}

function FieldHeader({
  schema,
  pointer,
  ctx,
  name,
  id,
}: Omit<FieldProps, "required"> & {
  name: string;
  id: string;
}) {
  const description = typeof schema["description"] === "string" ? schema["description"] : null;
  return (
    <>
      <label htmlFor={id}>
        {name} <SourceTag ctx={ctx} pointer={pointer} />
      </label>
      {description !== null && <span className="hint">{description}</span>}
    </>
  );
}

/** One schema node: its label, help text, source tag, control and error. */
function Field({ schema, pointer, required, ctx, name = "", bare = false }: NamedFieldProps) {
  const id = `field${pointer.replaceAll("/", "-")}`;
  const error = ctx.errors[pointer];
  const nested = <Nested schema={schema} pointer={pointer} ctx={ctx} />;
  const isNested = ["object", "variants", "table"].includes(fieldKind(schema));
  return (
    <div className={bare ? "field field--bare" : "field"}>
      {bare ? (
        <SourceTag ctx={ctx} pointer={pointer} />
      ) : (
        <FieldHeader schema={schema} pointer={pointer} ctx={ctx} name={name} id={id} />
      )}
      {isNested ? (
        nested
      ) : (
        <Control
          id={id}
          schema={schema}
          value={getAt(ctx.root, pointer)}
          onChange={(next) => ctx.set(pointer, !required && isBlank(next) ? undefined : next)}
        />
      )}
      {error !== undefined && <span className="field-error">{error}</span>}
    </div>
  );
}

/**
 * Edits a settings value from its JSON Schema. Every change reports the whole new value.
 *
 * Args:
 *   schema: The component's settings schema.
 *   value: The current settings; undefined when none are set.
 *   sources: Where each proposed value came from, by JSON pointer.
 *   errors: Messages to show at fields, by JSON pointer.
 *   onChange: Called with the new settings after every edit.
 */
export function SchemaForm({
  schema,
  value,
  sources,
  errors,
  onChange,
}: {
  schema: JsonSchema;
  value: unknown;
  sources: Record<string, ProposalSource>;
  errors: Record<string, string>;
  onChange: (next: unknown) => void;
}) {
  const ctx: FormContext = {
    root: value,
    sources,
    errors,
    set: (pointer, next) => onChange(setAt(value, pointer, next)),
  };
  return (
    <div className="schema-form">
      <Field schema={schema} pointer="" required ctx={ctx} bare />
    </div>
  );
}
