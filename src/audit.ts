import {
  listOrgSecrets as ghListOrgSecrets,
  listOrgVariables as ghListOrgVariables,
  listSecrets as ghListSecrets,
  listVariables as ghListVariables,
} from "./github.ts";
import { type Ref, scanDir, TEST_GLOBS } from "./scanner.ts";
import { findWorkflowVars, readTemplate, scanWorkflows } from "./sources.ts";
import { compare, type Entry } from "./validator.ts";

// variablesUnchecked holds why GitHub variables couldn't be read, when they couldn't.
export type AuditResult = { entries: Entry[]; template: string | null; secretsChecked: boolean; variablesUnchecked?: string };

type Where = { repo?: string; cwd?: string };
type List = (o: Where & { env?: string }) => Promise<string[]>;
type ListOrg = (o: Where) => Promise<string[]>;
type Opts = { path: string; repo?: string; skipSecrets?: boolean; ignore?: string[]; ignoreNames?: string[]; includeTests?: boolean; org?: boolean; env?: string[] };

/** Each place a secret or variable can live, with the names found there. */
async function gather(list: List, listOrg: ListOrg, opts: Opts): Promise<[string, string[]][]> {
  const where = { repo: opts.repo, cwd: opts.path };
  const sources: [string, string[]][] = [["repo", await list(where)]];
  for (const env of opts.env ?? []) sources.push([`environment ${env}`, await list({ ...where, env })]);
  if (opts.org) sources.push(["org", await listOrg(where)]);
  return sources;
}

/** Compare one kind of GitHub setting, and say where each name was found. */
function check(input: { code: Map<string, Ref[]>; workflows: Map<string, Ref[]>; template: string[] | null; sources: [string, string[]][] }): Entry[] {
  const { sources } = input;
  const own = new Set(sources.filter(([label]) => label !== "org").flatMap(([, names]) => names));
  const inTemplate = new Set(input.template ?? []);
  const secrets = [...new Set(sources.flatMap(([, names]) => names))];
  return (
    compare({ ...input, secrets })
      // An org secret or variable this repo never reads serves other repos, so it isn't "unused" here.
      .filter((e) => e.refs.length > 0 || own.has(e.name) || inTemplate.has(e.name))
      .map((e) => {
        const foundIn = sources.filter(([, names]) => names.includes(e.name)).map(([label]) => label);
        return foundIn.length && sources.length > 1 ? { ...e, foundIn } : e;
      })
  );
}

/** Gather every source for one folder and compare them. Secrets and variables are skipped when asked. */
export async function runAudit(
  opts: Opts,
  deps: { listSecrets?: List; listOrgSecrets?: ListOrg; listVariables?: List; listOrgVariables?: ListOrg } = {},
): Promise<AuditResult> {
  const { listSecrets = ghListSecrets, listOrgSecrets = ghListOrgSecrets, listVariables = ghListVariables, listOrgVariables = ghListOrgVariables } = deps;
  const [code, workflows, workflowVars, template] = await Promise.all([
    scanDir(opts.path, [...(opts.includeTests ? [] : TEST_GLOBS), ...(opts.ignore ?? [])]),
    scanWorkflows(opts.path),
    scanWorkflows(opts.path, findWorkflowVars),
    readTemplate(opts.path),
  ]);
  if (opts.skipSecrets) {
    return { entries: compare({ code, workflows, template: template?.names ?? null, secrets: null }).filter((entry) => !opts.ignoreNames?.includes(entry.name)), template: template?.file ?? null, secretsChecked: false };
  }
  const secretEntries = check({ code, workflows, template: template?.names ?? null, sources: await gather(listSecrets, listOrgSecrets, opts) });
  // Variables reach a job only through ${{ vars.NAME }}, so code and the template don't come into it.
  // A token can be allowed secrets but not variables, so a failure here leaves the secrets check standing.
  let varSources: [string, string[]][] | null = null;
  let variablesUnchecked: string | undefined;
  try {
    varSources = await gather(listVariables, listOrgVariables, opts);
  } catch (err) {
    variablesUnchecked = (err as Error).message;
  }
  const varEntries = varSources
    ? check({ code: new Map(), workflows: workflowVars, template: null, sources: varSources }).map(
        (e): Entry => ({ ...e, missingFrom: e.missingFrom.map(() => "variables" as const), variable: true }),
      )
    : [];
  return {
    entries: [...secretEntries, ...varEntries].filter((entry) => !opts.ignoreNames?.includes(entry.name)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
    template: template?.file ?? null,
    secretsChecked: true,
    ...(variablesUnchecked ? { variablesUnchecked } : {}),
  };
}
