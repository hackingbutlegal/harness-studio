import { afterEach, describe, expect, test } from "vitest";

import { BadRequestError } from "@/lib/api/errors";
import { securityBoundaries } from "@/lib/components/security-boundaries";
import {
  EXAMPLE_CONFIG,
  securityBoundariesConfigSchema,
  type SecurityBoundariesConfig,
} from "@/lib/components/security-boundaries/config";
import { listRules } from "@/lib/components/security-boundaries/library";
import {
  builtWorld,
  cfgFor,
  genCtx,
  SETTINGS,
  writeRepoFile,
  type World,
} from "@/lib/components/security-boundaries/test-world";
import { parseTargetConfig } from "@/lib/config/target-config";

const worlds: World[] = [];

async function world(settings: SecurityBoundariesConfig | null = SETTINGS): Promise<World> {
  const made = await builtWorld(settings);
  worlds.push(made);
  return made;
}

afterEach(async () => {
  await Promise.all(worlds.splice(0).map((made) => made.cleanup()));
});

function changeFor(
  changes: { path: string; before: string | null; after: string }[],
  path: string,
): { before: string | null; after: string } {
  const change = changes.find((c) => c.path === path);
  if (change === undefined) throw new Error(`no change planned for ${path}`);
  return change;
}

describe("config", () => {
  test("the shipped example is a valid config, and a valid component entry", () => {
    expect(securityBoundariesConfigSchema.parse(EXAMPLE_CONFIG)).toEqual(EXAMPLE_CONFIG);
    const target = parseTargetConfig(cfgFor("/repo", EXAMPLE_CONFIG));
    expect(target.components?.["security-boundaries"]).toEqual(EXAMPLE_CONFIG);
  });

  function issues(custom: unknown): string {
    const parsed = securityBoundariesConfigSchema.safeParse({ ...EXAMPLE_CONFIG, custom });
    return parsed.success ? "" : JSON.stringify(parsed.error.issues);
  }

  test("a deny pattern needs an example command that it matches", () => {
    expect(issues([{ id: "a", text: "t", denyPattern: "x" }])).toContain("needs a denyExample");
    expect(issues([{ id: "a", text: "t", denyPattern: "foo", denyExample: "bar" }])).toContain(
      "does not match the denyPattern",
    );
    expect(issues([{ id: "a", text: "t", denyPattern: "FOO", denyExample: "run foo" }])).toBe("");
  });

  test("an example without a pattern, and an invalid pattern, are refused", () => {
    expect(issues([{ id: "a", text: "t", denyExample: "x" }])).toContain("needs a denyPattern");
    expect(issues([{ id: "a", text: "t", denyPattern: "(", denyExample: "x" }])).toContain(
      "not a valid regular expression",
    );
  });

  test("in-scope paths must be repo-relative", () => {
    for (const path of ["/etc", "../up", "a/../../b"]) {
      const scope = { ...EXAMPLE_CONFIG.scope, inScopePaths: [path] };
      expect(securityBoundariesConfigSchema.safeParse({ ...EXAMPLE_CONFIG, scope }).success).toBe(
        false,
      );
    }
  });

  test("unknown keys and library ids are refused", () => {
    expect(securityBoundariesConfigSchema.safeParse({ ...EXAMPLE_CONFIG, extra: 1 }).success).toBe(
      false,
    );
    expect(
      securityBoundariesConfigSchema.safeParse({ ...EXAMPLE_CONFIG, library: ["nope"] }).success,
    ).toBe(false);
  });
});

describe("the component", () => {
  test("declares its name, title, dependencies and evidence file", () => {
    expect(securityBoundaries).toMatchObject({
      name: "security-boundaries",
      title: "Security Boundaries",
      dependsOn: ["hooks", "local-validation"],
      evidenceFile: ".work/evidence/security-boundaries.md",
    });
    expect(securityBoundaries.decisions().length).toBeGreaterThan(0);
    expect(securityBoundaries.proposeSettings(cfgFor("/repo")).settings).toEqual(EXAMPLE_CONFIG);
    expect(securityBoundaries.describe()).toContain("advisory rules stay unproven");
  });
});

describe("plan", () => {
  test("refuses a target without the entry, and shows an example", async () => {
    const cfg = cfgFor("/repo", null);
    const attempt = securityBoundaries.plan(genCtx("/repo", cfg));
    await expect(attempt).rejects.toBeInstanceOf(BadRequestError);
    await expect(attempt).rejects.toThrow(/components\["security-boundaries"\].*no-database-drops/);
  });

  test("refuses a custom rule that repeats a library id", async () => {
    const custom = [{ id: "stop-and-report", text: "again" }];
    const cfg = cfgFor("/repo", { ...SETTINGS, custom });
    await expect(securityBoundaries.plan(genCtx("/repo", cfg))).rejects.toThrow(
      /rule id "stop-and-report" appears twice/,
    );
  });

  test("plans the instruction block, script, rules file and hooks file", async () => {
    const { dir, cfg } = await world(null);
    const plan = await securityBoundaries.plan(genCtx(dir, cfgFor(dir, SETTINGS)));
    expect(cfg.components).toBeUndefined();
    expect(plan.changes.map((c) => c.path)).toEqual([
      "CLAUDE.md",
      "scripts/hooks/roe-deny.sh",
      "scripts/hooks/roe-rules.json",
      ".claude/settings.json",
    ]);
    const script = changeFor(plan.changes, "scripts/hooks/roe-deny.sh").after;
    expect(script.split("\n").slice(0, 2)).toEqual(["#!/usr/bin/env bash", "set -euo pipefail"]);
    const hooks = JSON.parse(changeFor(plan.changes, ".claude/settings.json").after);
    expect(hooks).toEqual({
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash|Write|Edit|MultiEdit|WebFetch",
            hooks: [{ type: "command", command: "bash scripts/hooks/roe-deny.sh" }],
          },
        ],
      },
    });
  });

  test("never builds config values into the script: they live in the rules file only", async () => {
    const custom = [
      {
        id: "evil-id",
        text: "text $(touch pwned) `x`",
        denyPattern: "a'b\"c\\$(touch pwned)",
        denyExample: "a'b\"c$(touch pwned)",
      },
    ];
    const scope = { ...SETTINGS.scope, inScopeHosts: ["host.test"], outOfScope: ["x"] };
    const { dir } = await world();
    const cfg = cfgFor(dir, { ...SETTINGS, custom, scope });
    const plan = await securityBoundaries.plan(genCtx(dir, cfg));
    const script = changeFor(plan.changes, "scripts/hooks/roe-deny.sh").after;
    for (const value of ["evil-id", "touch pwned", "host.test"]) {
      expect(script).not.toContain(value);
    }
    const rules = JSON.parse(changeFor(plan.changes, "scripts/hooks/roe-rules.json").after);
    expect(JSON.stringify(rules)).toContain("touch pwned");
  });

  test("the rules file lists hook-checked rules in a fixed order, without advisory ones", async () => {
    const shuffled = [...SETTINGS.library].reverse();
    const { dir } = await world();
    const plan = await securityBoundaries.plan(
      genCtx(dir, cfgFor(dir, { ...SETTINGS, library: shuffled })),
    );
    const rules = JSON.parse(changeFor(plan.changes, "scripts/hooks/roe-rules.json").after);
    expect(rules.version).toBe(1);
    expect(rules.rules.map((r: { id: string }) => r.id)).toEqual([
      "no-ai-attribution-commit",
      "egress-allowlist",
      "no-settings-write",
      "in-scope-paths-only",
      "no-database-drops",
    ]);
    const settingsRule = rules.rules.find((r: { id: string }) => r.id === "no-settings-write");
    expect(settingsRule.paths).toEqual([
      ".claude/settings.json",
      ".claude/settings.local.json",
      "scripts/hooks/",
      "~/.claude/",
    ]);
    const scopeRule = rules.rules.find((r: { id: string }) => r.id === "in-scope-paths-only");
    expect(scopeRule).toEqual({
      id: "in-scope-paths-only",
      kind: "scope-paths",
      inScopePaths: ["."],
      repoRoot: dir,
      studioWritable: [".work", "threads"],
    });
    const same = await securityBoundaries.plan(genCtx(dir, cfgFor(dir, SETTINGS)));
    expect(changeFor(same.changes, "scripts/hooks/roe-rules.json").after).toBe(
      changeFor(plan.changes, "scripts/hooks/roe-rules.json").after,
    );
  });
});

describe("plan: rules file and idempotence", () => {
  test("protects a non-default hooks file as well as the fixed paths", async () => {
    const { dir } = await world();
    const cfg = { ...cfgFor(dir, SETTINGS), hooksFile: "config/hooks.json" };
    const plan = await securityBoundaries.plan(genCtx(dir, cfg));
    const rules = JSON.parse(changeFor(plan.changes, "scripts/hooks/roe-rules.json").after);
    const settingsRule = rules.rules.find((r: { id: string }) => r.id === "no-settings-write");
    expect(settingsRule.paths[0]).toBe("config/hooks.json");
    expect(changeFor(plan.changes, "config/hooks.json").before).toBeNull();
  });

  test("the scope rule keeps Memory's configured threads directory writable", async () => {
    const { dir } = await world();
    const base = cfgFor(dir, SETTINGS);
    const cfg = {
      ...base,
      components: { ...base.components, memory: { threadsDir: "research/threads" } },
    };
    const plan = await securityBoundaries.plan(genCtx(dir, cfg));
    const rules = JSON.parse(changeFor(plan.changes, "scripts/hooks/roe-rules.json").after);
    const scopeRule = rules.rules.find((r: { id: string }) => r.id === "in-scope-paths-only");
    expect(scopeRule.studioWritable).toEqual([".work", "research/threads"]);
  });

  test("planning an applied repo again changes nothing", async () => {
    const { dir, cfg } = await world();
    const again = await securityBoundaries.plan(genCtx(dir, cfg));
    for (const change of again.changes) {
      expect(change.after, change.path).toBe(change.before);
    }
  });
});

describe("plan: hooks file and markers", () => {
  test("merges into an existing hooks file without losing other keys or hooks", async () => {
    const { dir } = await world(null);
    const existing = {
      permissions: { allow: ["Bash(ls:*)"] },
      hooks: {
        PreToolUse: [
          { matcher: "Bash", hooks: [{ type: "command", command: "bash scripts/hooks/other.sh" }] },
        ],
        Stop: [{ hooks: [{ type: "command", command: "echo done" }] }],
      },
    };
    await writeRepoFile(dir, ".claude/settings.json", JSON.stringify(existing));
    const plan = await securityBoundaries.plan(genCtx(dir, cfgFor(dir, SETTINGS)));
    const merged = JSON.parse(changeFor(plan.changes, ".claude/settings.json").after);
    expect(merged.permissions).toEqual(existing.permissions);
    expect(merged.hooks.Stop).toEqual(existing.hooks.Stop);
    expect(merged.hooks.PreToolUse).toEqual([
      existing.hooks.PreToolUse[0],
      {
        matcher: "Bash|Write|Edit|MultiEdit|WebFetch",
        hooks: [{ type: "command", command: "bash scripts/hooks/roe-deny.sh" }],
      },
    ]);
  });

  test("refuses to merge into a hooks file that is not valid JSON", async () => {
    const { dir } = await world(null);
    await writeRepoFile(dir, ".claude/settings.json", "{ not json");
    const attempt = securityBoundaries.plan(genCtx(dir, cfgFor(dir, SETTINGS)));
    await expect(attempt).rejects.toBeInstanceOf(BadRequestError);
    await expect(attempt).rejects.toThrow(/cannot add the deny hook to \.claude\/settings\.json/);
  });

  test("refuses a marker inside a config value", async () => {
    const { dir } = await world(null);
    const scope = { ...SETTINGS.scope, outOfScope: ["<!-- /harness-studio:other -->"] };
    const attempt = securityBoundaries.plan(genCtx(dir, cfgFor(dir, { ...SETTINGS, scope })));
    await expect(attempt).rejects.toThrow(/contains a harness-studio marker/);
  });
});

describe("the instruction block", () => {
  async function block(settings: SecurityBoundariesConfig = SETTINGS): Promise<string> {
    const { dir } = await world(null);
    const plan = await securityBoundaries.plan(genCtx(dir, cfgFor(dir, settings)));
    return changeFor(plan.changes, "CLAUDE.md").after;
  }

  test("is a fenced block with the scope, the tiers and every rule", async () => {
    const text = await block();
    expect(text).toContain("<!-- harness-studio:security-boundaries -->");
    expect(text).toContain("<!-- /harness-studio:security-boundaries -->");
    expect(text).toContain(
      "- in-scope hosts: `127.0.0.1`, `localhost`, `api.github.com`, `*.example.com`, `svc.test:8443`",
    );
    expect(text).toContain("- in-scope paths: `.`");
    expect(text).toContain("  - production systems");
    expect(text).toContain("  - an action would reach a host outside the allowlist");
    expect(text).toContain("denied by rules of engagement: <rule id>: <reason>");
    for (const rule of listRules(SETTINGS)) {
      expect(text).toContain(`- [${rule.tier}] ${rule.id}: `);
    }
    expect(text).toContain("- [isolation] egress-allowlist: ");
    expect(text).toContain("- [advisory] no-identity-disclosure: ");
    expect(text).toContain("- [hook] no-database-drops: Never drop or truncate");
    expect(text).toContain("`isolation`: enforced by the environment");
    expect(text).toContain("`advisory`: written here and unproven");
  });

  test("says the agent may not modify the hooks file, enforced when the rule is chosen", async () => {
    expect(await block()).toContain("Enforced by `no-settings-write`.");
    const library = SETTINGS.library.filter((id) => id !== "no-settings-write");
    const without = await block({ ...SETTINGS, library });
    expect(without).toContain("The agent may not modify the hooks file");
    expect(without).toContain("Not enforced: `no-settings-write` is not in this rule set.");
  });

  test("lists an advisory custom rule as advisory and says so for empty lists", async () => {
    const scope = { ...SETTINGS.scope, inScopeHosts: [], outOfScope: [] };
    const text = await block({
      ...SETTINGS,
      scope,
      custom: [{ id: "be-kind", text: "Be kind." }],
    });
    expect(text).toContain("- [advisory] be-kind: Be kind.");
    expect(text).toContain("none (every host is out of scope)");
    expect(text).toContain("(nothing listed)");
  });

  test("keeps multi-line config text on one line", async () => {
    const custom = [{ id: "x", text: "line one\nline two" }];
    expect(await block({ ...SETTINGS, custom })).toContain("- [advisory] x: line one line two");
  });
});

describe("missing", () => {
  test("names every absent file in a fresh repo, and nothing in a built one", async () => {
    const fresh = await world(null);
    const ctx = genCtx(fresh.dir, cfgFor(fresh.repo, SETTINGS));
    expect(await securityBoundaries.missing(ctx)).toEqual([
      "CLAUDE.md (no security-boundaries marker block)",
      "scripts/hooks/roe-deny.sh",
      "scripts/hooks/roe-rules.json",
      ".claude/settings.json",
    ]);
    const built = await world();
    expect(await securityBoundaries.missing(genCtx(built.dir, built.cfg))).toEqual([]);
  });

  test("names a malformed marker block and a hooks file without the hook", async () => {
    const built = await world();
    await writeRepoFile(built.dir, "CLAUDE.md", "<!-- harness-studio:security-boundaries -->\n");
    await writeRepoFile(built.dir, ".claude/settings.json", '{"hooks":{}}');
    const parts = await securityBoundaries.missing(genCtx(built.dir, built.cfg));
    expect(parts).toHaveLength(2);
    expect(parts[0]).toMatch(/^CLAUDE\.md \(malformed marker block.*fix the markers by hand\)$/);
    expect(parts[1]).toBe(".claude/settings.json (no deny hook registered)");
  });

  test("does not need the config entry", async () => {
    const built = await world(null);
    const parts = await securityBoundaries.missing(genCtx(built.dir, cfgFor(built.repo, null)));
    expect(parts).toHaveLength(4);
  });
});
