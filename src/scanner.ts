import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import picomatch from "picomatch";

/** One place in the code that reads an environment variable. */
export type Ref = { name: string; file: string; line: number };

// Letters, digits and underscores, not starting with a digit. Lower case counts too, the same
// as parseTemplate in sources.ts, so `process.env.api_key` matches `api_key=` in .env.example.
const NAME = "([A-Za-z_][A-Za-z0-9_]*)";
const KEY = `\\[\\s*["'\`]${NAME}["'\`]\\s*\\]`;

const ENV = "(?:process\\.env|Bun\\.env|import\\.meta\\.env)";
// Both env.NAME and env?.NAME, and env["NAME"] and env?.["NAME"]. A call such as
// process.env.hasOwnProperty("X") is a method on the object, not a variable, so it doesn't count.
const JS = [
  new RegExp(`\\b${ENV}\\??\\.${NAME}\\b(?!\\s*\\()`, "g"),
  new RegExp(`\\b${ENV}(?:\\?\\.)?${KEY}`, "g"),
];

/** npm sets npm_config_*, npm_package_* and friends itself when it runs a script, so they are never app config. */
const isNpmOwn = (name: string) => name.startsWith("npm_");

// `const { PORT, HOST: host = "x", ...rest } = process.env`. The braces hold no other braces,
// and the env object must end there, so `= process.env.nested` doesn't count.
// shortcut: a default value with a comma or a brace in it is misread, fine until someone hits it.
const DESTRUCTURE = new RegExp(`\\{([^{}]*)\\}\\s*=\\s*${ENV}(?![\\w$.?\\[])`, "g");
const DESTRUCTURED_KEY = new RegExp(`^\\s*["']?${NAME}["']?\\s*(?:[:=]|$)`);

/** Names destructured from the env object, each at its own position in the source. */
function destructured(source: string): { name: string; index: number }[] {
  const hits: { name: string; index: number }[] = [];
  for (const m of source.matchAll(DESTRUCTURE)) {
    const bodyStart = m.index + 1;
    for (const part of m[1]!.matchAll(/[^,]+/g)) {
      const key = part[0].match(DESTRUCTURED_KEY);
      // The name's own offset, so a name on line 3 of the braces is reported on line 3.
      if (key) hits.push({ name: key[1]!, index: bodyStart + part.index + part[0].indexOf(key[1]!) });
    }
  }
  return hits;
}

// A quoted literal name. A name built at run time (an f-string, concatenation) never matches.
const ARG = `\\(\\s*["']${NAME}["']`;

const PY = [
  new RegExp(`\\bos\\.environ${KEY}`, "g"),
  new RegExp(`\\bos\\.environ\\.get${ARG}`, "g"),
  new RegExp(`\\bos\\.getenv${ARG}`, "g"),
];
const GO = [new RegExp(`\\bos\\.(?:Getenv|LookupEnv)\\(\\s*"${NAME}"`, "g")];
const RUST = [new RegExp(`\\benv::var(?:_os)?\\(\\s*"${NAME}"`, "g")];
const RUBY = [new RegExp(`\\bENV${KEY}`, "g"), new RegExp(`\\bENV\\.fetch${ARG}`, "g")];
const PHP = ["'", '"'].flatMap((quote) => [
  new RegExp(`\\bgetenv\\s*\\(\\s*${quote}${NAME}${quote}\\s*(?=[,)])`, "g"),
  new RegExp(`\\$_ENV\\s*\\[\\s*${quote}${NAME}${quote}\\s*\\]`, "g"),
]);

const PATTERNS: Record<string, RegExp[]> = {
  js: JS, mjs: JS, cjs: JS, jsx: JS, ts: JS, tsx: JS,
  py: PY, go: GO, rs: RUST, rb: RUBY, php: PHP,
};

const SKIP = ["node_modules", "dist", ".git"];

/** Test files and fixtures mention env var names as data, not as config the app reads. */
export const TEST_GLOBS = ["**/*.test.*", "**/*.spec.*", "**/__tests__/**", "**/fixtures/**", "**/testdata/**"];

/** Combine the default test exclusions with user-supplied ignore patterns. */
export function scanIgnores({ ignore, includeTests }: { ignore?: string[]; includeTests?: boolean }): string[] {
  return [...(includeTests ? [] : TEST_GLOBS), ...(ignore ?? [])];
}

/**
 * Line numbers for hits sorted by position, counted in one pass over the source.
 * Recounting from the top for each hit made a file with many references take minutes.
 */
export function withLines(hits: { name: string; index: number }[], source: string, file: string): Ref[] {
  let line = 1;
  let pos = 0;
  return hits.map(({ name, index }) => {
    for (; pos < index; pos++) if (source.charCodeAt(pos) === 10) line++;
    return { name, file, line };
  });
}

/** Every env var reference in one file's source, in order of position. */
export function findRefs(source: string, file: string): Ref[] {
  const patterns = PATTERNS[file.split(".").pop() ?? ""];
  if (!patterns) return [];
  const hits: { name: string; index: number }[] = [];
  for (const pattern of patterns) {
    for (const m of source.matchAll(pattern)) hits.push({ name: m[1]!, index: m.index });
  }
  if (patterns === JS) hits.push(...destructured(source));
  const kept = hits.filter((hit) => !isNpmOwn(hit.name));
  return withLines(kept.sort((a, b) => a.index - b.index), source, file);
}

/** Every env var reference under root, grouped by name. File paths are relative to root. */
export async function scanDir(root: string, ignore: string[] = TEST_GLOBS): Promise<Map<string, Ref[]>> {
  const skipped = picomatch(ignore.length ? ignore : ["!**"]);
  const found = new Map<string, Ref[]>();
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile() || !PATTERNS[entry.name.split(".").pop() ?? ""]) continue;
    // readdir's parentPath is relative when root is, so let path.relative handle both cases.
    const file = relative(root, join(entry.parentPath, entry.name)).split(sep).join("/");
    // Hidden folders, like .git, are skipped too.
    if (file.split("/").some((part) => SKIP.includes(part) || part.startsWith(".")) || skipped(file)) continue;
    for (const ref of findRefs(await readFile(`${root}/${file}`, "utf8"), file)) {
      found.set(ref.name, [...(found.get(ref.name) ?? []), ref]);
    }
  }
  return found;
}
