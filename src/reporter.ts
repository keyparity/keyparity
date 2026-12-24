import { createColors } from "picocolors";
import { spawnSync } from "node:child_process";
import { relative, resolve, sep } from "node:path";
import type { AuditResult } from "./audit.ts";
import type { Status } from "./validator.ts";

// Worst first: a missing secret breaks a deploy, an unused one only clutters.
const GROUPS: { status: Status; title: string; color: "red" | "yellow" | "dim" | "green" }[] = [
  { status: "ci-missing", title: "CI missing", color: "red" },
  { status: "local-missing", title: "Local missing", color: "yellow" },
  { status: "unused", title: "Unused", color: "dim" },
  { status: "synced", title: "Synced", color: "green" },
];

// A file name can hold any byte but / and NUL. Printed raw, one with ESC or a newline could
// rewrite the terminal or start a fake "::error::" line in a CI log.
const safe = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, "?");

const escapeMessage = (value: string) => value.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escapeProperty = (value: string) => escapeMessage(value).replace(/:/g, "%3A").replace(/,/g, "%2C");

/** GitHub workflow commands for actionable findings, one annotation per reference. */
export function renderGithub(result: AuditResult, path: string): string {
  const git = spawnSync("git", ["-C", path, "rev-parse", "--show-toplevel"], { encoding: "utf8" });
  const root = git.status === 0 ? git.stdout.trim() : process.env.GITHUB_WORKSPACE ?? process.cwd();
  const where = { template: result.template ?? ".env.example", secrets: "GitHub secrets", variables: "GitHub variables" } as const;
  const lines: string[] = [];
  for (const entry of result.entries) {
    if (entry.status === "synced") continue;
    if (entry.status === "unused") {
      lines.push(`::notice::${escapeMessage(`${entry.name} is unused`)}`);
      continue;
    }
    const level = entry.status === "ci-missing" ? "error" : "warning";
    const message = escapeMessage(`${entry.name} is missing from ${entry.missingFrom.map((source) => where[source]).join(" and ")}`);
    if (entry.refs.length === 0) {
      lines.push(`::${level}::${message}`);
      continue;
    }
    for (const ref of entry.refs) {
      const file = relative(root, resolve(path, ref.file)).split(sep).join("/");
      lines.push(`::${level} file=${escapeProperty(file)},line=${ref.line}::${message}`);
    }
  }
  return lines.join("\n");
}

/** The audit as a readable report. Names only: there are no values to print. */
export function render(result: AuditResult, color: boolean): string {
  const c = createColors(color);
  const template = result.template ?? ".env.example";
  const where = { template, secrets: "GitHub secrets", variables: "GitHub variables" } as const;
  const lines: string[] = [];
  for (const g of GROUPS) {
    const entries = result.entries.filter((e) => e.status === g.status);
    if (entries.length === 0) continue;
    // Without the GitHub check, "synced" only means the checks that ran found nothing missing.
    const title = g.status === "synced" && !result.secretsChecked ? "Synced, as far as checked" : g.title;
    lines.push(c.bold(c[g.color](`${title} (${entries.length})`)));
    const width = Math.max(...entries.map((e) => e.name.length));
    for (const e of entries) {
      const first = e.refs[0];
      const at = first ? `${safe(first.file)}:${first.line}${e.refs.length > 1 ? ` +${e.refs.length - 1}` : ""}` : "not referenced";
      const why = e.missingFrom.length ? `  missing from ${e.missingFrom.map((m) => where[m]).join(" and ")}` : "";
      const found = e.foundIn ? c.dim(`  ${e.variable ? "variable" : "secret"} in ${e.foundIn.join(" and ")}`) : "";
      lines.push(`  ${e.name.padEnd(width)}  ${c.dim(at)}${why}${found}`);
    }
    lines.push("");
  }
  const count = (s: Status) => result.entries.filter((e) => e.status === s).length;
  lines.push(`${count("synced")} synced, ${count("ci-missing")} CI missing, ${count("local-missing")} local missing, ${count("unused")} unused`);
  if (!result.template) lines.push(c.dim("No .env.example or .env.template found, so the local check was skipped."));
  if (!result.secretsChecked) lines.push(c.dim("GitHub secrets weren't checked."));
  if (result.variablesUnchecked) lines.push(c.dim(`GitHub variables weren't checked: ${safe(result.variablesUnchecked)}`));
  return lines.join("\n");
}
