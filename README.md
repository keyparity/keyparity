<p align="center"><img src=".github/assets/header.png" alt="keyparity: the env vars your code reads, checked against .env.example and GitHub secrets. Names only." width="100%"></p>

# keyparity

[![OpenSSF Best Practices](https://www.bestpractices.dev/projects/16475/badge)](https://www.bestpractices.dev/projects/16475)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/keyparity/keyparity/badge)](https://scorecard.dev/viewer/?uri=github.com/keyparity/keyparity)

Your code reads `STRIPE_KEY`. Your `.env.example` forgot it, and so did the repo's GitHub secrets. You find out when the deploy fails at 2 a.m.

keyparity checks that every environment variable your code uses is listed in `.env.example` and set as a GitHub Secret, and flags the ones nobody uses any more. It reads secret **names** only, never values.

## Install

With Node 20 or later, run it without installing:

```sh
npx keyparity audit
```

Or download a single-file binary for your system from the [latest release](https://github.com/keyparity/keyparity/releases/latest). On an Apple Silicon Mac:

```sh
curl -fsSLo keyparity https://github.com/keyparity/keyparity/releases/download/v0.1.3/keyparity-darwin-arm64
gh attestation verify keyparity --repo keyparity/keyparity \
  --signer-workflow keyparity/keyparity/.github/workflows/release.yml &&
  chmod +x keyparity && sudo mv keyparity /usr/local/bin/
```

There are also builds for Intel Macs, Linux (x64 and arm64) and Windows. Each file is listed in `SHA256SUMS` and has a build attestation. Checking secrets needs the [GitHub CLI](https://cli.github.com), signed in.

## Use it

```sh
keyparity audit                    # check this repo against .env.example and its GitHub secrets
keyparity audit --strict --skip-secrets   # exit 1 if .env.example is missing a name: put this in CI
keyparity generate-template        # print a .env.example built from your code
```

Here's `keyparity audit --skip-secrets` on a small example project:

```
Local missing (1)
  API_KEY  src/index.ts:2  missing from .env.example

Unused (1)
  OLD_FLAG  not referenced

Synced, as far as checked (2)
  DB_URL        src/index.ts:1
  DEPLOY_TOKEN  .github/workflows/deploy.yml:5

2 synced, 0 CI missing, 1 local missing, 1 unused
GitHub secrets weren't checked.
```

It reads env vars from JavaScript and TypeScript (`process.env`, `Bun.env`, `import.meta.env`), Python (`os.environ`, `os.environ.get`, `os.getenv`), Go (`os.Getenv`, `os.LookupEnv`), Rust (`env::var`, `env::var_os`), Ruby (`ENV[]`, `ENV.fetch`) and GitHub Actions workflows (`${{ secrets.NAME }}`). Test files and fixtures are skipped unless you pass `--include-tests`.

No `.env.example`? It reads `.env.template` instead. Add `--json` for output a script can read. It exits 0 when the audit ran, 1 when `--strict` finds a missing name, and 2 when it couldn't run. Run `keyparity audit --help` for every flag, or see [Usage](https://github.com/keyparity/keyparity/wiki/Usage) in the wiki.

## Docs and help

The [wiki](https://github.com/keyparity/keyparity/wiki) is keyparity's home on the web: install, every flag, running it in CI, how the scanner decides what counts, and an FAQ. Got a question, or an idea that isn't an issue yet? Ask in [Discussions](https://github.com/keyparity/keyparity/discussions). What's coming next lives in the [milestones](https://github.com/keyparity/keyparity/milestones).

## Contributing

Issues and ideas are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md), and if you're new, start with a [good first issue](https://github.com/keyparity/keyparity/issues?q=is%3Aissue%20state%3Aopen%20label%3A%22good%20first%20issue%22). To work on it locally, you need [Bun](https://bun.sh):

```sh
bun install
bun test
```

## License

[MIT](LICENSE)
