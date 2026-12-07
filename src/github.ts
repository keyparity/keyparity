import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

/** Runs gh with these arguments. Swapped out in tests, so they never touch GitHub. */
export type Run = (args: string[], cwd?: string) => Promise<{ code: number; stdout: string; stderr: string }>;

// An argument list, never a shell string, so nothing in args can be run as a command.
const runGh: Run = (args, cwd) =>
  new Promise((resolve, reject) => {
    const proc = spawn("gh", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d));
    proc.stderr.on("data", (d) => (stderr += d));
    proc.on("error", reject);
    proc.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });

type Where = { repo?: string; cwd?: string };

// Without a repo, gh picks the one at cwd: the --path folder.
async function names(args: string[], opts: Where, what: string, parse: (out: string) => string[], run: Run): Promise<string[]> {
  let result;
  try {
    result = await run(args, opts.repo ? undefined : opts.cwd);
  } catch (err) {
    if ((err as { code?: string }).code === "ENOENT") {
      // spawn reports a missing working folder as ENOENT too.
      if (!opts.repo && opts.cwd && !existsSync(opts.cwd)) throw new Error(`--path ${opts.cwd} isn't a folder`);
      throw new Error("keyparity reads secret names through the GitHub CLI, and it isn't installed. Get it at https://cli.github.com");
    }
    throw err;
  }
  if (result.code !== 0) {
    if (/gh auth login/.test(result.stderr)) {
      throw new Error("The GitHub CLI isn't signed in. Run: gh auth login");
    }
    throw new Error(`Couldn't list ${what}. Check that you can see them in the repo's settings. gh said: ${result.stderr.trim()}`);
  }
  return parse(result.stdout);
}

const repoName = (opts: Where) => opts.repo ?? (opts.cwd ? `the repo at ${opts.cwd}` : "this repo");

type Kind = "secret" | "variable";

function listKind(kind: Kind, opts: Where & { env?: string }, run: Run): Promise<string[]> {
  const args = [kind, "list", "--json", "name", ...(opts.env ? ["--env", opts.env] : []), ...(opts.repo ? ["--repo", opts.repo] : [])];
  const what = opts.env ? `the ${opts.env} environment ${kind}s of ${repoName(opts)}` : `the ${kind}s of ${repoName(opts)}`;
  return names(args, opts, what, (out) => (JSON.parse(out) as { name: string }[]).map((s) => s.name), run);
}

function listOrgKind(kind: Kind, opts: Where, run: Run): Promise<string[]> {
  // gh fills in {owner}/{repo} from the repo at its working folder.
  const path = `repos/${opts.repo ?? "{owner}/{repo}"}/actions/organization-${kind}s`;
  const args = ["api", "--paginate", path, "--jq", `.${kind}s[].name`];
  return names(args, opts, `the org ${kind}s ${repoName(opts)} can use`, (out) => out.split("\n").filter(Boolean), run);
}

/**
 * The names of a repo's GitHub Actions secrets, or of one environment's with env. Only names:
 * GitHub never returns secret values through this call, and keyparity never asks for them.
 */
export const listSecrets = (opts: Where & { env?: string }, run: Run = runGh) => listKind("secret", opts, run);

/** The names of a repo's (or an environment's) configuration variables. Names only, like secrets. */
export const listVariables = (opts: Where & { env?: string }, run: Run = runGh) => listKind("variable", opts, run);

/**
 * The names of the org secrets a repo can use. This endpoint needs only access to the repo,
 * unlike `gh secret list --org`, which needs org admin.
 */
export const listOrgSecrets = (opts: Where, run: Run = runGh) => listOrgKind("secret", opts, run);

/** The names of the org variables a repo can use, from the same kind of endpoint. */
export const listOrgVariables = (opts: Where, run: Run = runGh) => listOrgKind("variable", opts, run);
