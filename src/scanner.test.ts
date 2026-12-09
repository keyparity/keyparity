import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { findRefs, scanDir } from "./scanner.ts";

const names = (source: string, file = "a.ts") => findRefs(source, file).map((r) => r.name);

test("finds process.env dot access", () => {
  expect(names("const k = process.env.API_KEY;")).toEqual(["API_KEY"]);
});

test("finds process.env bracket access with any quote", () => {
  expect(names(`process.env["DB_URL"]; process.env['REDIS_URL']; process.env[\`SMTP_HOST\`]`)).toEqual([
    "DB_URL",
    "REDIS_URL",
    "SMTP_HOST",
  ]);
});

test("finds Bun.env and import.meta.env", () => {
  expect(names(`Bun.env.PORT; Bun.env["HOST"]; import.meta.env.VITE_API`)).toEqual(["PORT", "HOST", "VITE_API"]);
});

test("ignores bare process.env, npm's own npm_* variables and dynamic keys", () => {
  expect(names(`console.log(process.env); process.env.npm_config_cache; process.env[name]`)).toEqual([]);
});

test("finds lower-case and mixed-case names in JS and TS", () => {
  expect(names(`process.env.api_key; process.env["db_url"]; Bun.env.Mixed_Case; const { port } = process.env;`)).toEqual([
    "api_key",
    "db_url",
    "Mixed_Case",
    "port",
  ]);
});

test("doesn't take a method called on process.env for a variable", () => {
  expect(names(`process.env.hasOwnProperty("X"); process.env.toString ()`)).toEqual([]);
});

test("every language finds a lower-case name", () => {
  const cases: [string, string][] = [
    ["a.ts", "process.env.api_key"],
    ["a.py", 'os.environ["api_key"]; os.getenv("api_key")'],
    ["a.go", 'os.Getenv("api_key")'],
    ["a.rs", 'env::var("api_key")'],
    ["a.rb", 'ENV["api_key"]; ENV.fetch("api_key")'],
    ["a.php", "getenv('api_key'); $_ENV['api_key'];"],
  ];
  for (const [file, src] of cases) {
    expect(new Set(names(src, file))).toEqual(new Set(["api_key"]));
  }
});

test("skips npm_* names in every language", () => {
  expect(names(`os.getenv("npm_package_version")`, "a.py")).toEqual([]);
  expect(names(`const { npm_lifecycle_event } = process.env;`)).toEqual([]);
});

test("reports the line of each reference", () => {
  const refs = findRefs("// start\nconst a = process.env.A;\n\nconst b = process.env.B;", "x.js");
  expect(refs).toEqual([
    { name: "A", file: "x.js", line: 2 },
    { name: "B", file: "x.js", line: 4 },
  ]);
});

test("only scans JS and TS files for these patterns", () => {
  expect(names("process.env.API_KEY", "notes.md")).toEqual([]);
  for (const ext of ["js", "mjs", "cjs", "ts", "tsx", "jsx"]) {
    expect(names("process.env.API_KEY", `a.${ext}`)).toEqual(["API_KEY"]);
  }
});

test("scanDir groups references by name and skips node_modules, dist and .git", async () => {
  const root = await mkdtemp(join(tmpdir(), "keyparity-"));
  await mkdir(join(root, "src"));
  await mkdir(join(root, "node_modules/pkg"), { recursive: true });
  await mkdir(join(root, "dist"));
  await writeFile(join(root, "src/a.ts"), "process.env.API_KEY\nprocess.env.DB_URL");
  await writeFile(join(root, "src/b.js"), "process.env.API_KEY");
  await writeFile(join(root, "node_modules/pkg/index.js"), "process.env.SHOULD_NOT_APPEAR");
  await writeFile(join(root, "dist/out.js"), "process.env.ALSO_NOT");

  const found = await scanDir(root, []);
  expect([...found.keys()].sort()).toEqual(["API_KEY", "DB_URL"]);
  expect(found.get("API_KEY")?.map((r) => r.file).sort()).toEqual(["src/a.ts", "src/b.js"]);
});

test("finds Python os.environ and os.getenv forms", () => {
  const src = `import os\nos.environ["DB_URL"]\nos.environ.get('CACHE_DIR')\nos.getenv("LOG_LEVEL", "info")\nos.environ.get(f"{p}_KEY")`;
  expect(names(src, "app.py")).toEqual(["DB_URL", "CACHE_DIR", "LOG_LEVEL"]);
});

test("finds Go os.Getenv and os.LookupEnv", () => {
  const src = `port := os.Getenv("PORT")\nv, ok := os.LookupEnv("API_TOKEN")\nos.Getenv(prefix + "_X")`;
  expect(names(src, "main.go")).toEqual(["PORT", "API_TOKEN"]);
});

test("finds Rust env::var and std::env::var", () => {
  const src = `let a = env::var("DATABASE_URL")?;\nlet b = std::env::var("REDIS_URL").unwrap();\nenv::var_os("HOME_DIR");\nenv::var(&key);`;
  expect(names(src, "main.rs")).toEqual(["DATABASE_URL", "REDIS_URL", "HOME_DIR"]);
});

test("finds Ruby ENV[] and ENV.fetch, skipping names built at run time", () => {
  const src = `a = ENV["DATABASE_URL"]\nb = ENV.fetch("SECRET_KEY_BASE")\nc = ENV.fetch('LOG_LEVEL', "info")\nENV[key]\nENV.fetch(key)\nENV["#{prefix}_TOKEN"]`;
  expect(findRefs(src, "config.rb")).toEqual([
    { name: "DATABASE_URL", file: "config.rb", line: 1 },
    { name: "SECRET_KEY_BASE", file: "config.rb", line: 2 },
    { name: "LOG_LEVEL", file: "config.rb", line: 3 },
  ]);
});

test("finds literal PHP environment references with file and line", () => {
  const src = `<?php\ngetenv("API_KEY");\ngetenv('DB_URL');\n$_ENV["CACHE_KEY"];\n$_ENV['PORT'];\n$_SERVER['HTTP_HOST'];\ngetenv($name);\n$_ENV[$key];\ngetenv('PREFIX' . $suffix);`;
  expect(findRefs(src, "config.php")).toEqual([
    { name: "API_KEY", file: "config.php", line: 2 },
    { name: "DB_URL", file: "config.php", line: 3 },
    { name: "CACHE_KEY", file: "config.php", line: 4 },
    { name: "PORT", file: "config.php", line: 5 },
  ]);
});

test("scanDir discovers PHP files and groups references", async () => {
  const root = await mkdtemp(join(tmpdir(), "keyparity-php-"));
  try {
    await writeFile(join(root, "config.php"), `<?php\ngetenv('API_KEY');\n$_ENV['API_KEY'];`);
    const found = await scanDir(root);
    expect(found.get("API_KEY")).toEqual([
      { name: "API_KEY", file: "config.php", line: 2 },
      { name: "API_KEY", file: "config.php", line: 3 },
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("scanDir skips test files and fixtures by default, and scans them when asked", async () => {
  const root = await mkdtemp(join(tmpdir(), "keyparity-"));
  await mkdir(join(root, "src/__tests__"), { recursive: true });
  await writeFile(join(root, "src/app.ts"), "process.env.REAL");
  await writeFile(join(root, "src/app.test.ts"), "process.env.FROM_TEST");
  await writeFile(join(root, "src/__tests__/x.ts"), "process.env.FROM_DUNDER");
  expect([...(await scanDir(root)).keys()]).toEqual(["REAL"]);
  expect([...(await scanDir(root, [])).keys()].sort()).toEqual(["FROM_DUNDER", "FROM_TEST", "REAL"]);
  expect([...(await scanDir(root, ["src/app.ts"])).keys()].sort()).toEqual(["FROM_DUNDER", "FROM_TEST"]);
});


test("scanDir works with a relative root like the default '.'", async () => {
  const root = await mkdtemp(join(tmpdir(), "keyparity-"));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src/a.js"), "process.env.STRIPE_KEY");
  const cwd = process.cwd();
  process.chdir(root);
  try {
    const found = await scanDir(".");
    expect(found.get("STRIPE_KEY")?.[0]?.file).toBe("src/a.js");
  } finally {
    process.chdir(cwd);
  }
});

test("a file with 40,000 references scans in well under a second", () => {
  const source = Array.from({ length: 40_000 }, (_, i) => `x = process.env.NAME_${i};`).join("\n");
  const start = performance.now();
  const refs = findRefs(source, "big.ts");
  expect(performance.now() - start).toBeLessThan(1000);
  expect(refs).toHaveLength(40_000);
  expect(refs[39_999]!.line).toBe(40_000);
});

test("finds names destructured from process.env, Bun.env and import.meta.env", () => {
  const src = [
    "const { PORT, HOST } = process.env;", // 1
    "const {", // 2
    "  DB_URL,", // 3
    '  LOG_LEVEL: level = "info",', // 4
    "  ...rest", // 5
    "} = Bun.env;", // 6
    'const { API_BASE = "/", "QUOTED_NAME": q } = import.meta.env;', // 7
    "const { NOT_ENV } = config;", // 8
    "const { ALSO_NOT } = process.env.nested;", // 9
  ].join("\n");
  expect(findRefs(src, "a.ts").map((r) => `${r.name}:${r.line}`)).toEqual([
    "PORT:1",
    "HOST:1",
    "DB_URL:3",
    "LOG_LEVEL:4",
    "API_BASE:7",
    "QUOTED_NAME:7",
    // Not destructured, but process.env.nested itself reads a variable named nested.
    "nested:9",
  ]);
});

test("finds process.env?.NAME and process.env?.[\"NAME\"]", () => {
  const src = 'a(process.env?.LOG_LEVEL);\nb(process.env?.["SENTRY_DSN"]);\nc(Bun.env?.TZ_NAME);';
  expect(findRefs(src, "a.js").map((r) => `${r.name}:${r.line}`)).toEqual(["LOG_LEVEL:1", "SENTRY_DSN:2", "TZ_NAME:3"]);
});
