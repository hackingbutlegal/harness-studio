/**
 * Checks on proposed settings that the zod schema cannot express: whether a script exists,
 * whether a path exists, whether a probe matches its own deny patterns. They run only on
 * settings zod already accepted, so each check narrows to its component's type.
 */
import { APP_TASK_TYPES } from "@/lib/agent/policy";
import type { ContextManagementConfig } from "@/lib/components/context-management/config";
import type { DeterministicToolsConfig } from "@/lib/components/deterministic-tools/config";
import type { ExternalIntegrationsConfig } from "@/lib/components/external-integrations/config";
import {
  DEFAULT_DENY_PATTERNS,
  DEFAULT_PROBE_COMMAND,
  type HooksConfig,
} from "@/lib/components/hooks/config";
import type { MemoryConfig } from "@/lib/components/memory/config";
import type { ModelRoutingConfig } from "@/lib/components/model-routing/config";
import type { OperationalInterfacesConfig } from "@/lib/components/operational-interfaces/config";
import type { SecurityBoundariesConfig } from "@/lib/components/security-boundaries/config";
import type { SkillsConfig } from "@/lib/components/skills/config";
import type { CrossCheckId } from "@/lib/components/types";
import type { DetectedFacts, TargetConfig } from "@/lib/config/target-config";

export type CheckLevel = "error" | "warning";

export type CheckFinding = { pointer: string; message: string; level: CheckLevel };

/** What a check may consult: the target config and a repo-confined existence test. */
export type CheckIo = {
  cfg: TargetConfig;
  exists: (rel: string) => Promise<boolean>;
};

type Check = (settings: unknown, io: CheckIo) => Promise<CheckFinding[]>;

type Readiness = TargetConfig["readiness"];

const MANAGERS = new Set(["pnpm", "npm", "yarn"]);
const NOT_SCRIPTS = new Set(["run", "exec", "dlx", "install", "add", "test"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "0.0.0.0"]);
const MUTATING_WORD = /\b(build|format|install|dev|start|deploy|migrate|publish|release|push)\b/;
const BUILD_DIRS = ["src/", "app/", "lib/", "public/", "pages/"];
const GITHUB_REPO_FIELDS = new Set([
  "default_branch",
  "pushed_at",
  "updated_at",
  "archived",
  "disabled",
  "fork",
  "private",
  "visibility",
  "open_issues_count",
  "stargazers_count",
  "forks_count",
  "owner.login",
  "license.spdx_id",
  "html_url",
  "description",
]);
const SEMGREP_LANGUAGES = new Set([
  "typescript",
  "ts",
  "javascript",
  "js",
  "python",
  "py",
  "go",
  "java",
  "csharp",
  "c#",
  "ruby",
  "php",
  "rust",
  "c",
  "cpp",
  "kotlin",
  "swift",
  "scala",
  "bash",
  "generic",
]);

/**
 * The package.json script a command runs through the detected package manager, or undefined
 * when the command does not go through one (`node --version`, `pnpm --version`, `npx ...`).
 */
export function scriptOf(command: string): string | undefined {
  const [manager, second, third] = command.trim().split(/\s+/);
  if (manager === undefined || !MANAGERS.has(manager)) return undefined;
  const word = second === "run" ? third : second;
  if (word === undefined || word.startsWith("-")) return undefined;
  if (second === "test") return "test";
  return NOT_SCRIPTS.has(word) ? undefined : word;
}

function missingScripts(
  commands: readonly { pointer: string; command: string }[],
  facts: DetectedFacts | undefined,
): CheckFinding[] {
  if (facts === undefined) return [];
  const findings: CheckFinding[] = [];
  for (const { pointer, command } of commands) {
    const script = scriptOf(command);
    if (script === undefined || Object.hasOwn(facts.packageScripts, script)) continue;
    findings.push({
      pointer,
      level: "error",
      message: `package.json has no "${script}" script; detection found: ${Object.keys(facts.packageScripts).join(", ") || "none"}`,
    });
  }
  return findings;
}

function commandsIn(settings: unknown): { pointer: string; command: string }[] {
  if (Array.isArray(settings)) {
    return (settings as Readiness).flatMap((probe, i) =>
      "command" in probe.run ? [{ pointer: `/${i}/run/command`, command: probe.run.command }] : [],
    );
  }
  const record = settings as Partial<OperationalInterfacesConfig & ContextManagementConfig>;
  const ops = (record.commands ?? []).map((c, i) => ({
    pointer: `/commands/${i}/command`,
    command: c.command,
  }));
  const filters = (record.filters ?? []).map((f, i) => ({
    pointer: `/filters/${i}/command`,
    command: f.command,
  }));
  return [...ops, ...filters];
}

const scriptExists: Check = async (settings, io) =>
  missingScripts(commandsIn(settings), io.cfg.detected);

function pathsIn(settings: unknown): { pointer: string; path: string }[] {
  const record = settings as Partial<DeterministicToolsConfig> & Partial<HooksConfig>;
  if (record.job === "enrich") {
    return record.contextFile === undefined
      ? []
      : [{ pointer: "/contextFile", path: record.contextFile }];
  }
  return (record.paths ?? []).map((path, i) => ({ pointer: `/paths/${i}`, path }));
}

const pathExists: Check = async (settings, io) => {
  const findings: CheckFinding[] = [];
  for (const { pointer, path } of pathsIn(settings)) {
    if (await io.exists(path)) continue;
    findings.push({ pointer, level: "error", message: `${path} does not exist in the repo` });
  }
  return findings;
};

const probeMatchesPattern: Check = async (settings) => {
  const hooks = settings as HooksConfig;
  if (hooks.job !== "control") return [];
  const patterns = hooks.denyPatterns ?? DEFAULT_DENY_PATTERNS;
  const probe = hooks.probeCommand ?? DEFAULT_PROBE_COMMAND;
  if (patterns.some((pattern) => new RegExp(pattern).test(probe))) return [];
  return [
    {
      pointer: "/probeCommand",
      level: "error",
      message: `the probe command "${probe}" matches none of the deny patterns, so the live check could not prove the hook blocks anything`,
    },
  ];
};

const probeTypeExists: Check = async (settings) => {
  const routing = settings as ModelRoutingConfig;
  if (routing.probes === undefined) return [];
  const known = new Set<string>([
    ...routing.tasks.map((task) => task.type),
    ...Object.values(APP_TASK_TYPES),
  ]);
  const findings: CheckFinding[] = [];
  for (const side of ["cheap", "expensive"] as const) {
    const type = routing.probes[side].type;
    if (known.has(type)) continue;
    findings.push({
      pointer: `/probes/${side}/type`,
      level: "error",
      message: `no task named "${type}"; the probe must use one of the tasks above or an app task type`,
    });
  }
  return findings;
};

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

function probeUrlHosts(probes: Readiness): CheckFinding[] {
  const findings: CheckFinding[] = [];
  for (const [i, probe] of probes.entries()) {
    if (!("url" in probe.run)) continue;
    const host = hostOf(probe.run.url);
    if (host === undefined || LOOPBACK_HOSTS.has(host)) continue;
    findings.push({
      pointer: `/${i}/run/url`,
      level: "warning",
      message: `${host} is not a loopback address; readiness probes should hit the local instance`,
    });
  }
  return findings;
}

function scopeHosts(hosts: readonly string[]): CheckFinding[] {
  const findings: CheckFinding[] = [];
  for (const [i, host] of hosts.entries()) {
    const bare = host.replace(/^\*\./, "").replace(/:\d+$/, "");
    if (LOOPBACK_HOSTS.has(bare) || bare === "api.github.com") continue;
    findings.push({
      pointer: `/scope/inScopeHosts/${i}`,
      level: "warning",
      message: `${host} is neither loopback nor api.github.com; confirm it belongs in scope`,
    });
  }
  return findings;
}

const loopbackHost: Check = async (settings) => {
  if (Array.isArray(settings)) return probeUrlHosts(settings as Readiness);
  const scope = (settings as Partial<SecurityBoundariesConfig>).scope;
  return scopeHosts(scope?.inScopeHosts ?? []);
};

const safeLooksMutating: Check = async (settings) => {
  const ops = settings as OperationalInterfacesConfig;
  const findings: CheckFinding[] = [];
  for (const [i, recipe] of ops.commands.entries()) {
    if (recipe.safe !== true || recipe.command.includes("--check")) continue;
    if (!MUTATING_WORD.test(recipe.command)) continue;
    findings.push({
      pointer: `/commands/${i}/safe`,
      level: "warning",
      message: `"${recipe.command}" looks like it writes; a safe recipe is run by the live check`,
    });
  }
  return findings;
};

const jqNeedsJson: Check = async (settings) => {
  const filters = (settings as ContextManagementConfig).filters;
  const findings: CheckFinding[] = [];
  for (const [i, filter] of filters.entries()) {
    if (filter.filter.kind !== "jq" || /json/i.test(filter.command)) continue;
    findings.push({
      pointer: `/filters/${i}/command`,
      level: "warning",
      message: `a jq filter needs JSON output and "${filter.command}" has no json flag; use grep or add one`,
    });
  }
  return findings;
};

const githubFieldKnown: Check = async (settings) => {
  const fields = (settings as ExternalIntegrationsConfig).requiredFields ?? [];
  return fields.flatMap((field, i) =>
    GITHUB_REPO_FIELDS.has(field)
      ? []
      : [
          {
            pointer: `/requiredFields/${i}`,
            level: "warning" as const,
            message: `${field} is not a field of the GitHub repository API response the app knows`,
          },
        ],
  );
};

const semgrepLanguageKnown: Check = async (settings) => {
  const languages = (settings as DeterministicToolsConfig).rule.languages;
  return languages.flatMap((language, i) =>
    SEMGREP_LANGUAGES.has(language.toLowerCase())
      ? []
      : [
          {
            pointer: `/rule/languages/${i}`,
            level: "warning" as const,
            message: `${language} is not a Semgrep language name`,
          },
        ],
  );
};

const threadsDirOutsideBuild: Check = async (settings) => {
  const dir = (settings as MemoryConfig).threadsDir;
  if (dir === undefined || !BUILD_DIRS.some((prefix) => `${dir}/`.startsWith(prefix))) return [];
  return [
    {
      pointer: "/threadsDir",
      level: "warning",
      message: `${dir} is inside the build tree; research threads should not be compiled or served`,
    },
  ];
};

const skillDirFree: Check = async (settings, io) => {
  const name = (settings as SkillsConfig).name;
  if (name === undefined || !(await io.exists(`.claude/skills/${name}`))) return [];
  return [
    {
      pointer: "/name",
      level: "warning",
      message: `.claude/skills/${name} already exists; the generated skill would replace it`,
    },
  ];
};

const CHECKS: Record<CrossCheckId, Check> = {
  "script-exists": scriptExists,
  "path-exists": pathExists,
  "probe-matches-pattern": probeMatchesPattern,
  "probe-type-exists": probeTypeExists,
  "loopback-host": loopbackHost,
  "safe-looks-mutating": safeLooksMutating,
  "jq-needs-json": jqNeedsJson,
  "github-field-known": githubFieldKnown,
  "semgrep-language-known": semgrepLanguageKnown,
  "threads-dir-outside-build": threadsDirOutsideBuild,
  "skill-dir-free": skillDirFree,
};

/** Runs the named checks on zod-accepted settings and returns every finding, in check order. */
export async function runCrossChecks(
  ids: readonly CrossCheckId[],
  settings: unknown,
  io: CheckIo,
): Promise<CheckFinding[]> {
  const findings: CheckFinding[] = [];
  for (const id of ids) findings.push(...(await CHECKS[id](settings, io)));
  return findings;
}
