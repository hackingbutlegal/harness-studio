"use client";

import { useState } from "react";

import { USAGE_MODES, type UsageMode } from "@/lib/config/studio";
import type { TargetConfig } from "@/lib/config/target-config";
import { api, errorText } from "@/ui/api";
import { USAGE_OPTIONS, nextStep, usageOption } from "@/ui/studio-usage-text";
import { useToken } from "@/ui/token-context";

/** The studio path, read only, and the two usage modes with what each one means. */
export function UsageChoice({
  studioPath,
  usage,
  onChange,
}: {
  studioPath: string;
  usage: UsageMode;
  onChange: (usage: UsageMode) => void;
}) {
  return (
    <fieldset className="choices">
      <legend>Where the harness lives</legend>
      <p>
        Everything the app writes goes to <code className="mono">{studioPath}</code>, a folder next
        to the repo. The repo itself is only read.
      </p>
      {USAGE_OPTIONS.map((option) => (
        <div key={option.mode} className="field">
          <label className="choice">
            <input
              type="radio"
              name="usage"
              value={option.mode}
              checked={usage === option.mode}
              onChange={() => onChange(option.mode)}
            />
            <span>{option.label}</span>
          </label>
          <p className="hint">{option.summary}</p>
          <ul className="hint">
            {option.implications.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      ))}
    </fieldset>
  );
}

/** A command the user runs by hand, with a copy button that falls back to selecting the text. */
function CommandLine({ command, label }: { command: string; label: string }) {
  const [note, setNote] = useState<string | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setNote("Copied.");
    } catch {
      setNote("Clipboard unavailable. Select the command and copy it.");
    }
  };
  return (
    <div className="field">
      <pre className="file" aria-label={label}>
        {command}
      </pre>
      <div className="actions">
        <button type="button" className="button button--quiet" onClick={copy}>
          Copy command
        </button>
        {note !== null && <span className="hint">{note}</span>}
      </div>
    </div>
  );
}

/** Saves a new usage mode through confirm with `replace`, then reloads the target. */
function useModeSwitch(config: TargetConfig, onSaved: () => void) {
  const { token } = useToken();
  const [chosen, setChosen] = useState<UsageMode>(config.usage);
  const [note, setNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (token === null) return;
    setSaving(true);
    setNote(null);
    try {
      const result = await api.confirm(token, { ...config, usage: chosen }, true);
      if ("refused" in result) setNote(`Refused: ${result.reason}`);
      else {
        setNote(`Saved. The harness is now used as: ${usageOption(chosen).label.toLowerCase()}.`);
        onSaved();
      }
    } catch (error) {
      setNote(errorText(error));
    } finally {
      setSaving(false);
    }
  };
  return { token, chosen, setChosen, note, saving, save };
}

function ModeSwitch({ config, onSaved }: { config: TargetConfig; onSaved: () => void }) {
  const form = useModeSwitch(config, onSaved);
  return (
    <div className="field">
      <div className="actions">
        <label htmlFor="usage-mode">Mode</label>
        <select
          id="usage-mode"
          className="input"
          value={form.chosen}
          onChange={(event) => form.setChosen(event.target.value as UsageMode)}
          disabled={form.saving}
        >
          {USAGE_MODES.map((mode) => (
            <option key={mode} value={mode}>
              {usageOption(mode).label}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="button"
          onClick={form.save}
          disabled={form.token === null || form.saving || form.chosen === config.usage}
        >
          Save mode
        </button>
        {form.token === null && <span className="hint">Changing the mode needs the token.</span>}
        {form.note !== null && <span className="hint">{form.note}</span>}
      </div>
      <p className="hint">{usageOption(form.chosen).summary}</p>
    </div>
  );
}

/** The dashboard sheet: where the harness lives, how it is used, and the exact next step. */
export function StudioUsageSheet({
  config,
  onSaved,
}: {
  config: TargetConfig;
  onSaved: () => void;
}) {
  const step = nextStep(config.usage, config.studioPath, config.repoPath);
  return (
    <section className="sheet" aria-labelledby="studio-usage-heading">
      <h2 id="studio-usage-heading">How to use this harness</h2>
      <dl className="meta">
        <div>
          <dt>Studio folder</dt>
          <dd className="mono">{config.studioPath}</dd>
        </div>
        <div>
          <dt>Repo (read only)</dt>
          <dd className="mono">{config.repoPath}</dd>
        </div>
        <div>
          <dt>Mode</dt>
          <dd>{usageOption(config.usage).label}</dd>
        </div>
      </dl>
      <p>{step.lead}</p>
      <CommandLine command={step.command} label="Next step command" />
      {step.warning !== null && <p className="notice">{step.warning}</p>}
      <ModeSwitch key={config.usage} config={config} onSaved={onSaved} />
    </section>
  );
}
