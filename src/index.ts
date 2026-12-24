import { stat, writeFile } from "node:fs/promises";
import { Command } from "commander";
import { isColorSupported } from "picocolors";
import pkg from "../package.json" with { type: "json" };
import { runAudit } from "./audit.ts";
import { readAuditConfig } from "./config.ts";
import { render, renderGithub } from "./reporter.ts";
import { scanDir, scanIgnores } from "./scanner.ts";
import { buildTemplate } from "./template.ts";

async function validateDirectory(path: string): Promise<void> {
  try {
    if ((await stat(path)).isDirectory()) return;
  } catch (err) {
    if (!["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) throw err;
  }
  throw new Error(`--path ${path} isn't a folder`);
}

export const program = new Command()
  .name("keyparity")
  .description(pkg.description)
  .version(pkg.version);

program
  .command("audit")
  .description("Check env vars in code against .env.example and GitHub secrets")
  .option("--path <dir>", "folder to audit", ".")
  .option("--repo <owner/repo>", "repo whose secrets to check (default: the one at --path)")
  .option("--skip-secrets", "don't check GitHub secrets")
  .option("--org", "also count the org secrets this repo can use")
  .option("--env <name...>", "also count these deployment environments' secrets")
  .option("--ignore <glob...>", "skip files matching these globs")
  .option("--ignore-name <name...>", "exclude these exact names from the audit")
  .option("--include-tests", "also scan test files and fixtures (skipped by default)")
  .option("--no-include-tests", "skip test files and fixtures, overriding the config file")
  .option("--strict", "exit 1 if anything is missing, to fail CI")
  .option("--json", "print JSON instead of a report")
  .option("--format [format]", "output format: text or github")
  .action(async (opts: { path: string; repo?: string; skipSecrets?: boolean; org?: boolean; env?: string[]; ignore?: string[]; ignoreName?: string[]; includeTests?: boolean; strict?: boolean; json?: boolean; format?: string | boolean }) => {
    try {
      if (opts.format !== undefined && (typeof opts.format !== "string" || !["text", "github"].includes(opts.format))) throw new Error("Invalid --format; allowed values: text, github");
      await validateDirectory(opts.path);
      const config = await readAuditConfig(opts.path);
      const result = await runAudit({ path: opts.path, repo: opts.repo ?? config.repo, skipSecrets: opts.skipSecrets, org: opts.org, env: opts.env, ignore: opts.ignore ?? config.ignore, ignoreNames: opts.ignoreName ?? config.ignoreNames, includeTests: opts.includeTests ?? config.includeTests });
      console.log(opts.json ? JSON.stringify(result, null, 2) : opts.format === "github" ? renderGithub(result, opts.path) : render(result, isColorSupported));
      if (opts.strict && result.entries.some((e) => e.status === "ci-missing" || e.status === "local-missing")) {
        process.exitCode = 1;
      }
    } catch (err) {
      console.error((err as Error).message);
      process.exitCode = 2;
    }
  });

program
  .command("generate-template")
  .description("Print a .env.example listing every env var the code reads")
  .option("--path <dir>", "folder to scan", ".")
  .option("--ignore <glob...>", "skip files matching these globs")
  .option("--include-tests", "also scan test files and fixtures (skipped by default)")
  .option("--write", "write .env.example in that folder (never overwrites)")
  .action(async (opts: { path: string; write?: boolean; ignore?: string[]; includeTests?: boolean }) => {
    const file = `${opts.path}/.env.example`;
    try {
      await validateDirectory(opts.path);
      const body = buildTemplate([...(await scanDir(opts.path, scanIgnores(opts))).keys()]);
      if (!opts.write) return void process.stdout.write(body);
      // "wx" creates the file only if it doesn't exist, in one step.
      await writeFile(file, body, { flag: "wx" });
      console.log(`Wrote ${file}`);
    } catch (err) {
      if ((err as { code?: string }).code === "EEXIST") {
        console.error(`${file} already exists. keyparity won't overwrite it. Run without --write to see the output.`);
        process.exitCode = 1;
      } else {
        console.error((err as Error).message);
        process.exitCode = 2;
      }
    }
  });
