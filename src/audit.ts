import { listOrgSecrets as ghListOrgSecrets, listSecrets as ghListSecrets } from "./github.ts";
import { scanDir, TEST_GLOBS } from "./scanner.ts";
import { readTemplate, scanWorkflows } from "./sources.ts";
import { compare, type Entry } from "./validator.ts";

export type AuditResult = { entries: Entry[]; template: string | null; secretsChecked: boolean };

type Where = { repo?: string; cwd?: string };

/** Gather every source for one folder and compare them. Secrets are skipped when asked. */
export async function runAudit(
  opts: { path: string; repo?: string; skipSecrets?: boolean; ignore?: string[]; includeTests?: boolean; org?: boolean; env?: string[] },
  deps: {
    listSecrets?: (o: Where & { env?: string }) => Promise<string[]>;
    listOrgSecrets?: (o: Where) => Promise<string[]>;
  } = {},
): Promise<AuditResult> {
  const { listSecrets = ghListSecrets, listOrgSecrets = ghListOrgSecrets } = deps;
  const [code, workflows, template] = await Promise.all([scanDir(opts.path, [...(opts.includeTests ? [] : TEST_GLOBS), ...(opts.ignore ?? [])]), scanWorkflows(opts.path), readTemplate(opts.path)]);
  const where = { repo: opts.repo, cwd: opts.path };
  // Each place a secret can live, with the names found there.
  const sources: [string, string[]][] = [];
  if (!opts.skipSecrets) {
    sources.push(["repo", await listSecrets(where)]);
    for (const env of opts.env ?? []) sources.push([`environment ${env}`, await listSecrets({ ...where, env })]);
    if (opts.org) sources.push(["org", await listOrgSecrets(where)]);
  }
  const secrets = opts.skipSecrets ? null : [...new Set(sources.flatMap(([, names]) => names))];
  const ownSecrets = new Set(sources.filter(([label]) => label !== "org").flatMap(([, names]) => names));
  const inTemplate = new Set(template?.names ?? []);
  const entries = compare({ code, workflows, template: template?.names ?? null, secrets })
    // An org secret this repo never reads serves other repos, so it isn't "unused" here.
    .filter((e) => e.refs.length > 0 || ownSecrets.has(e.name) || inTemplate.has(e.name))
    .map((e) => {
      const secretIn = sources.filter(([, names]) => names.includes(e.name)).map(([label]) => label);
      return secretIn.length && sources.length > 1 ? { ...e, secretIn } : e;
    });
  return { entries, template: template?.file ?? null, secretsChecked: secrets !== null };
}
