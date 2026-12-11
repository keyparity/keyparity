import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readAuditConfig } from "./config.ts";

test("reads and validates audit configuration", async () => {
  const root = await mkdtemp(join(tmpdir(), "keyparity-config-"));
  try {
    expect(await readAuditConfig(root)).toEqual({});
    const config = { ignore: ["scripts/**"], ignoreNames: ["CI"], includeTests: true, repo: "acme/app" };
    await writeFile(join(root, "keyparity.json"), JSON.stringify(config));
    expect(await readAuditConfig(root)).toEqual(config);
    await writeFile(join(root, "keyparity.json"), '{"typo":true}');
    await expect(readAuditConfig(root)).rejects.toThrow("typo");
    await writeFile(join(root, "keyparity.json"), '{"ignore":42}');
    await expect(readAuditConfig(root)).rejects.toThrow("ignore");
    await writeFile(join(root, "keyparity.json"), '{');
    await expect(readAuditConfig(root)).rejects.toThrow("invalid JSON");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("CLI flags override config and ignored names leave strict results", async () => {
  const root = await mkdtemp(join(tmpdir(), "keyparity-config-"));
  try {
    await writeFile(join(root, "app.ts"), "process.env.API_KEY; process.env.CI;");
    await writeFile(join(root, ".env.example"), "");
    await writeFile(join(root, "keyparity.json"), JSON.stringify({ ignoreNames: ["CI", "API_KEY"] }));
    const cli = join(import.meta.dir, "cli.ts");
    const fromFile = Bun.spawn(["bun", cli, "audit", "--path", root, "--skip-secrets", "--strict", "--json"], { stdout: "pipe" });
    expect(JSON.parse(await new Response(fromFile.stdout).text()).entries).toEqual([]);
    expect(await fromFile.exited).toBe(0);
    const override = Bun.spawn(["bun", cli, "audit", "--path", root, "--skip-secrets", "--strict", "--json", "--ignore-name", "CI"], { stdout: "pipe" });
    const result = JSON.parse(await new Response(override.stdout).text());
    expect(result.entries.map((entry: { name: string }) => entry.name)).toEqual(["API_KEY"]);
    expect(await override.exited).toBe(1);
    await writeFile(join(root, "keyparity.json"), '{"oops":true}');
    const invalid = Bun.spawn(["bun", cli, "audit", "--path", root, "--skip-secrets"], { stderr: "pipe" });
    expect(await new Response(invalid.stderr).text()).toContain("oops");
    expect(await invalid.exited).toBe(2);
  } finally { await rm(root, { recursive: true, force: true }); }
});
