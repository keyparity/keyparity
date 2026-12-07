import { expect, test } from "bun:test";
import { listOrgSecrets, listOrgVariables, listSecrets, listVariables, type Run } from "./github.ts";

const ok = (stdout: string): Run => async () => ({ code: 0, stdout, stderr: "" });
const fail = (stderr: string): Run => async () => ({ code: 1, stdout: "", stderr });

test("returns secret names from gh secret list", async () => {
  expect(await listSecrets({}, ok('[{"name":"API_KEY"},{"name":"DB_URL"}]'))).toEqual(["API_KEY", "DB_URL"]);
});

test("asks gh for names only, for the given repo", async () => {
  let args: string[] = [];
  await listSecrets({ repo: "acme/app" }, async (a) => ((args = a), { code: 0, stdout: "[]", stderr: "" }));
  expect(args).toEqual(["secret", "list", "--json", "name", "--repo", "acme/app"]);
  expect(args.join(" ")).not.toContain("value");
});

test("says how to sign in when gh isn't authenticated", async () => {
  await expect(listSecrets({}, fail("To get started with GitHub CLI, please run:  gh auth login"))).rejects.toThrow(
    /gh auth login/,
  );
});

test("says what's wrong when the repo can't be read", async () => {
  await expect(listSecrets({ repo: "acme/app" }, fail("HTTP 404: Not Found"))).rejects.toThrow(/acme\/app/);
});

test("says to install gh when it isn't there", async () => {
  const missing: Run = async () => {
    throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
  };
  await expect(listSecrets({}, missing)).rejects.toThrow(/cli\.github\.com/);
});

test("runs gh in the --path folder when no repo is given", async () => {
  let cwd: string | undefined = "unset";
  await listSecrets({ cwd: "../cli-tool" }, async (_a, c) => ((cwd = c), { code: 0, stdout: "[]", stderr: "" }));
  expect(cwd).toBe("../cli-tool");
});

test("lets --repo pick the repo, wherever gh runs", async () => {
  let cwd: string | undefined = "unset";
  let args: string[] = [];
  await listSecrets({ repo: "acme/app", cwd: "../cli-tool" }, async (a, c) => ((args = a), (cwd = c), { code: 0, stdout: "[]", stderr: "" }));
  expect(cwd).toBeUndefined();
  expect(args).toContain("acme/app");
});

test("names the folder when its repo's secrets can't be read", async () => {
  await expect(listSecrets({ cwd: "../cli-tool" }, fail("not a git repository"))).rejects.toThrow(/\.\.\/cli-tool/);
});

test("lists an environment's secrets with --env", async () => {
  let args: string[] = [];
  await listSecrets({ repo: "acme/app", env: "production" }, async (a) => ((args = a), { code: 0, stdout: "[]", stderr: "" }));
  expect(args).toEqual(["secret", "list", "--json", "name", "--env", "production", "--repo", "acme/app"]);
});

test("lists the org secrets a repo can use, by name only", async () => {
  let args: string[] = [];
  let cwd: string | undefined;
  const names = await listOrgSecrets({ cwd: "../cli-tool" }, async (a, c) => ((args = a), (cwd = c), { code: 0, stdout: "NPM_TOKEN\nSLACK_HOOK\n", stderr: "" }));
  expect(names).toEqual(["NPM_TOKEN", "SLACK_HOOK"]);
  expect(args).toEqual(["api", "--paginate", "repos/{owner}/{repo}/actions/organization-secrets", "--jq", ".secrets[].name"]);
  expect(cwd).toBe("../cli-tool");
  await listOrgSecrets({ repo: "acme/app" }, async (a) => ((args = a), { code: 0, stdout: "", stderr: "" }));
  expect(args[2]).toBe("repos/acme/app/actions/organization-secrets");
});

test("says which secrets it couldn't read", async () => {
  await expect(listOrgSecrets({ repo: "acme/app" }, fail("HTTP 403"))).rejects.toThrow(/org secrets acme\/app can use/);
  await expect(listSecrets({ repo: "acme/app", env: "production" }, fail("HTTP 404"))).rejects.toThrow(/production environment/);
});

test("a --path that isn't there isn't blamed on a missing gh", async () => {
  const missing: Run = async () => {
    throw Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });
  };
  await expect(listSecrets({ cwd: "/no/such/folder" }, missing)).rejects.toThrow(/\/no\/such\/folder isn't a folder/);
});

test("lists variable names only, for the repo or an environment", async () => {
  let args: string[] = [];
  const names = await listVariables({ repo: "acme/app", env: "production" }, async (a) => ((args = a), { code: 0, stdout: '[{"name":"REGION"}]', stderr: "" }));
  expect(names).toEqual(["REGION"]);
  expect(args).toEqual(["variable", "list", "--json", "name", "--env", "production", "--repo", "acme/app"]);
  expect(args.join(" ")).not.toContain("value");
});

test("lists the org variables a repo can use", async () => {
  let args: string[] = [];
  expect(await listOrgVariables({}, async (a) => ((args = a), { code: 0, stdout: "REGION\n", stderr: "" }))).toEqual(["REGION"]);
  expect(args).toEqual(["api", "--paginate", "repos/{owner}/{repo}/actions/organization-variables", "--jq", ".variables[].name"]);
  await expect(listVariables({ repo: "acme/app" }, fail("HTTP 403"))).rejects.toThrow(/variables of acme\/app/);
});
