import { expect, test } from "bun:test";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAudit } from "./audit.ts";
import { render, renderGithub } from "./reporter.ts";

const app = join(import.meta.dir, "../test/fixtures/app");
// Every GitHub lookup, answered locally, so no test reaches the network.
const offline = { listSecrets: async () => [], listOrgSecrets: async () => [], listVariables: async () => [], listOrgVariables: async () => [] };
const cli = (...args: string[]) =>
  Bun.spawn(["bun", join(import.meta.dir, "cli.ts"), ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, NO_COLOR: "1" } });

test("GitHub annotations map statuses and escape paths and messages", () => {
  const result = {
    template: ".env.example", secretsChecked: true,
    entries: [
      { name: "API%KEY", status: "ci-missing" as const, missingFrom: ["secrets" as const], refs: [{ name: "API%KEY", file: "src/a,b:c%.ts", line: 2 }, { name: "API%KEY", file: "src/b.ts", line: 3 }] },
      { name: "LOCAL", status: "local-missing" as const, missingFrom: ["template" as const], refs: [{ name: "LOCAL", file: "src/a.ts", line: 4 }] },
      { name: "STALE", status: "unused" as const, missingFrom: [], refs: [] },
      { name: "OK", status: "synced" as const, missingFrom: [], refs: [] },
    ],
  };
  const output = renderGithub(result, app);
  expect(output).toContain("::error file=test/fixtures/app/src/a%2Cb%3Ac%25.ts,line=2::API%25KEY is missing from GitHub secrets");
  expect(output).toContain("::error file=test/fixtures/app/src/b.ts,line=3::");
  expect(output).toContain("::warning file=test/fixtures/app/src/a.ts,line=4::LOCAL is missing from .env.example");
  expect(output).toContain("::notice::STALE is unused");
  expect(output).not.toContain("OK");
});

test("GitHub annotations retain missing entries without references", () => {
  const output = renderGithub({
    template: ".env.example", secretsChecked: true,
    entries: [
      { name: "SECRET", status: "ci-missing", missingFrom: ["secrets"], refs: [] },
      { name: "LOCAL", status: "local-missing", missingFrom: ["template"], refs: [] },
    ],
  }, app);
  expect(output).toContain("::error::SECRET is missing from GitHub secrets");
  expect(output).toContain("::warning::LOCAL is missing from .env.example");
});

test("CLI supports GitHub annotations, JSON precedence, and rejects invalid formats", async () => {
  const github = cli("audit", "--path", app, "--skip-secrets", "--format", "github");
  expect(await new Response(github.stdout).text()).toContain("::warning file=test/fixtures/app/src/index.ts,line=2::");
  expect(await github.exited).toBe(0);
  const json = cli("audit", "--path", app, "--skip-secrets", "--format", "github", "--json");
  expect(JSON.parse(await new Response(json.stdout).text()).entries).toBeArray();
  expect(await json.exited).toBe(0);
  const invalid = cli("audit", "--path", app, "--skip-secrets", "--format", "invalid");
  expect(await new Response(invalid.stderr).text()).toContain("allowed values: text, github");
  expect(await invalid.exited).toBe(2);
  const missing = cli("audit", "--path", app, "--skip-secrets", "--format");
  expect(await new Response(missing.stderr).text()).toContain("allowed values: text, github");
  expect(await missing.exited).toBe(2);
});

test("runAudit combines code, workflows, the template and secrets", async () => {
  const result = await runAudit({ path: app }, { ...offline, listSecrets: async () => ["DB_URL", "STALE"] });
  const status = Object.fromEntries(result.entries.map((e) => [e.name, e.status]));
  expect(status).toEqual({
    API_KEY: "ci-missing", // in code, missing from the template and the secrets
    DB_URL: "synced",
    DEPLOY_TOKEN: "ci-missing", // a workflow needs it, no secret set
    OLD_FLAG: "unused",
    STALE: "unused",
  });
  expect(result.template).toBe(".env.example");
  expect(result.secretsChecked).toBe(true);
});

test("case-insensitive workflow secret references match one GitHub secret", async () => {
  const root = await mkdtemp(join(tmpdir(), "keyparity-secret-case-"));
  await mkdir(join(root, ".github/workflows"), { recursive: true });
  await writeFile(join(root, ".github/workflows/ci.yml"), "env:\n  K: ${{ secrets.deploy_key }}\n  T: ${{ secrets.github_token }}");
  const result = await runAudit({ path: root }, { ...offline, listSecrets: async () => ["DEPLOY_KEY"] });
  expect(result.entries.map(({ name, status }) => [name, status])).toEqual([["DEPLOY_KEY", "synced"]]);
});

test("render groups by status, worst first, with a reference and counts", async () => {
  const result = await runAudit({ path: app }, { ...offline, listSecrets: async () => ["DB_URL"] });
  const out = render(result, false);
  expect(out.indexOf("CI missing")).toBeLessThan(out.indexOf("Synced"));
  expect(out).toContain("API_KEY");
  expect(out).toContain("src/index.ts:2");
  expect(out).toContain("missing from .env.example and GitHub secrets");
  expect(out).toMatch(/1 synced, 2 CI missing, 0 local missing, 1 unused/);
});

test("render never prints a secret value, only names", async () => {
  const result = await runAudit({ path: app }, { ...offline, listSecrets: async () => ["DB_URL"] });
  expect(render(result, false)).not.toContain("=");
});

test("CLI: --json prints machine-readable entries", async () => {
  const proc = cli("audit", "--path", app, "--skip-secrets", "--json");
  const out = JSON.parse(await new Response(proc.stdout).text());
  expect(await proc.exited).toBe(0);
  expect(out.secretsChecked).toBe(false);
  expect(out.entries.find((e: { name: string }) => e.name === "API_KEY").status).toBe("local-missing");
});

test("CLI: --strict exits 1 when anything is missing, 0 otherwise", async () => {
  const strict = cli("audit", "--path", app, "--skip-secrets", "--strict");
  await new Response(strict.stdout).text();
  expect(await strict.exited).toBe(1);
  const relaxed = cli("audit", "--path", app, "--skip-secrets");
  await new Response(relaxed.stdout).text();
  expect(await relaxed.exited).toBe(0);
});

test("CLI: output has no color codes when NO_COLOR is set", async () => {
  const proc = cli("audit", "--path", app, "--skip-secrets");
  expect(await new Response(proc.stdout).text()).not.toContain("\u001b[");
});

test("without the GitHub check, the synced heading doesn't claim more than it checked", async () => {
  const result = await runAudit({ path: app, skipSecrets: true }, { ...offline, listSecrets: async () => [] });
  expect(render(result, false)).toContain("Synced, as far as checked");
});

test("runAudit asks for the secrets of the repo at --path", async () => {
  let asked: { repo?: string; cwd?: string } = {};
  await runAudit({ path: app }, { ...offline, listSecrets: async (o) => ((asked = o), []) });
  expect(asked).toEqual({ repo: undefined, cwd: app });
  await runAudit({ path: app, repo: "acme/app" }, { ...offline, listSecrets: async (o) => ((asked = o), []) });
  expect(asked).toEqual({ repo: "acme/app", cwd: app });
});

test("org and environment secrets count as present, and the report says where", async () => {
  const asked: (string | undefined)[] = [];
  const result = await runAudit(
    { path: app, org: true, env: ["production"] },
    {
      ...offline,
      listSecrets: async (o) => (asked.push(o.env), o.env ? ["DEPLOY_TOKEN"] : ["DB_URL"]),
      listOrgSecrets: async () => ["API_KEY", "SHARED_ELSEWHERE"],
    },
  );
  expect(asked).toEqual([undefined, "production"]);
  const byName = Object.fromEntries(result.entries.map((e) => [e.name, e]));
  expect(byName.API_KEY?.missingFrom).toEqual(["template"]);
  expect(byName.API_KEY?.foundIn).toEqual(["org"]);
  expect(byName.DEPLOY_TOKEN?.status).toBe("synced");
  expect(byName.DEPLOY_TOKEN?.foundIn).toEqual(["environment production"]);
  // An org secret this repo never reads serves other repos, so it isn't "unused" here.
  expect(byName.SHARED_ELSEWHERE).toBeUndefined();
  const out = render(result, false);
  expect(out).toContain("DEPLOY_TOKEN");
  expect(out).toContain("secret in environment production");
  expect(out).toContain("secret in repo");
});

test("with only repo secrets checked, the report doesn't say where", async () => {
  const result = await runAudit({ path: app }, { ...offline, listSecrets: async () => ["DB_URL"] });
  expect(render(result, false)).not.toContain("secret in");
});

async function varsApp(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "keyparity-vars-"));
  await mkdir(join(root, ".github/workflows"), { recursive: true });
  await writeFile(join(root, ".github/workflows/ci.yml"), "env:\n  A: ${{ vars.REGION }}\n  B: ${{ vars.MISSING_VAR }}\n  C: ${{ vars.ORG_VAR }}");
  return root;
}

test("workflow variables are checked against the repo's variables", async () => {
  const root = await varsApp();
  const result = await runAudit({ path: root }, { ...offline, listSecrets: async () => [], listVariables: async () => ["REGION", "STALE_VAR"] });
  const byName = Object.fromEntries(result.entries.map((e) => [e.name, e]));
  expect(byName.MISSING_VAR?.status).toBe("ci-missing");
  expect(byName.MISSING_VAR?.missingFrom).toEqual(["variables"]);
  expect(byName.MISSING_VAR?.variable).toBe(true);
  expect(byName.REGION?.status).toBe("synced");
  expect(byName.STALE_VAR?.status).toBe("unused");
  expect(render(result, false)).toContain("missing from GitHub variables");
});

test("--org and --env count variables too, and --skip-secrets skips them", async () => {
  const root = await varsApp();
  const result = await runAudit(
    { path: root, org: true, env: ["production"] },
    {
      ...offline,
      listSecrets: async () => [],
      listOrgSecrets: async () => [],
      listVariables: async (o) => (o.env ? ["MISSING_VAR"] : ["REGION"]),
      listOrgVariables: async () => ["ORG_VAR", "SHARED_ELSEWHERE"],
    },
  );
  const byName = Object.fromEntries(result.entries.map((e) => [e.name, e]));
  expect(result.entries.filter((e) => e.status !== "synced")).toEqual([]);
  expect(byName.ORG_VAR?.foundIn).toEqual(["org"]);
  expect(render(result, false)).toContain("variable in environment production");
  let called = false;
  await runAudit({ path: root, skipSecrets: true }, { ...offline, listVariables: async () => ((called = true), []) });
  expect(called).toBe(false);
});

test("variables that can't be read are reported as unchecked, and secrets still run", async () => {
  const root = await varsApp();
  const result = await runAudit(
    { path: root },
    { ...offline, listSecrets: async () => ["A"], listVariables: async () => Promise.reject(new Error("Couldn't list the variables of acme/app. gh said: HTTP 403")) },
  );
  expect(result.secretsChecked).toBe(true);
  expect(result.variablesUnchecked).toContain("HTTP 403");
  expect(result.entries.some((e) => e.variable)).toBe(false);
  expect(render(result, false)).toContain("GitHub variables weren't checked: Couldn't list the variables of acme/app. gh said: HTTP 403");
});
