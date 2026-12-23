import { readdir, readFile } from "node:fs/promises";
import { withLines, type Ref } from "./scanner.ts";

// Provided by GitHub Actions in every run, so it's never a secret anyone has to set.
const BUILT_IN = new Set(["GITHUB_TOKEN"]);
const SECRET = /\$\{\{\s*secrets\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
const VAR = /\$\{\{\s*vars\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

/** Secrets a workflow file reads through ${{ secrets.NAME }}. */
export function findWorkflowSecrets(source: string, file: string): Ref[] {
  const hits = [...source.matchAll(SECRET)]
    .map((m) => ({ name: m[1]!.toUpperCase(), index: m.index }))
    .filter(({ name }) => !BUILT_IN.has(name));
  return withLines(hits, source, file);
}

/** Configuration variables a workflow file reads through ${{ vars.NAME }}. */
export function findWorkflowVars(source: string, file: string): Ref[] {
  return withLines([...source.matchAll(VAR)].map((m) => ({ name: m[1]!, index: m.index })), source, file);
}

/** Every secret (or, with findWorkflowVars, variable) the repo's workflows read, grouped by name. */
export async function scanWorkflows(root: string, find = findWorkflowSecrets): Promise<Map<string, Ref[]>> {
  const found = new Map<string, Ref[]>();
  const names = await readdir(`${root}/.github/workflows`).catch(() => [] as string[]);
  for (const name of names.filter((n) => /\.ya?ml$/.test(n))) {
    const file = `.github/workflows/${name}`;
    for (const ref of find(await readFile(`${root}/${file}`, "utf8"), file)) {
      found.set(ref.name, [...(found.get(ref.name) ?? []), ref]);
    }
  }
  return found;
}

/** The keys a .env-style template lists, in order. Values are never kept. */
export function parseTemplate(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/)?.[1])
    .filter((name): name is string => !!name);
}

/** The repo's env template: .env.example, else .env.template, else null. */
export async function readTemplate(root: string): Promise<{ file: string; names: string[] } | null> {
  for (const file of [".env.example", ".env.template"]) {
    const text = await readFile(`${root}/${file}`, "utf8").catch(() => null);
    if (text !== null) return { file, names: parseTemplate(text) };
  }
  return null;
}
