# AgenticPrGuardrail

A pull request reviewer that checks facts first, asks an AI model second, and speaks only when it has evidence.

**Status:** `v0.1.0` is ready for local CLI use and GitHub Actions (`node24`). Supports TypeScript, JavaScript, and Python.

## About the project

AgenticPrGuardrail reviews code changes for security bugs and broken architecture rules. It is a hybrid tool:

- **Fixed rules** do most of the work. They are fast, free, and give the same answer every time.
- **A small AI agent** looks only at the few suspicious places that fixed rules cannot judge. It works inside strict limits for steps, data, and money.

It runs in two places: as a command line tool on your machine, and as a native `node24` GitHub Action on pull requests.

## What is the problem?

AI assistants help us write code much faster. They do not help us review it at the same speed.

Imagine a pull request with 900 changed lines. The reviewer is tired, the code looks clean, and the tests pass. But one new endpoint loads an invoice by its ID and never checks which customer is asking. Now any customer can read any invoice.

This kind of bug is easy to miss. So are broken login checks, SQL injection, server side request forgery (SSRF), and leaked keys. Architecture also breaks slowly, one small import at a time, until nobody remembers what the layers were for.

## Why it matters

**Linters are useful, but they miss context.** A linter can find an unused variable. It cannot easily see that an ownership check is missing.

**A model alone is not enough.** If you send a whole diff to a language model, you can get invented problems, a bill you did not expect, and private code on a server you did not choose. After a few false alarms, people stop reading the comments.

**A merge gate must earn trust.** It should be predictable, private by default, and measured with real numbers. If it blocks your work, it must be able to show why.

## How it solves it

```text
Changed code
   |
   v
1. Fixed checks         secrets, code structure, architecture rules     $0
   |
   v
2. Privacy gate         removes secrets, stops if anything is unclear
   |
   v
3. Small AI agent       at most 4 steps, must point to real lines       capped
   |
   v
4. Confidence score     calculated by our code, not by the model
   |
   v
Clear findings, or silence
```

1. **Fixed checks come first.** A linear-time secret scanner and a [Tree-sitter](https://tree-sitter.github.io/tree-sitter/) WASM code parser find leaked keys, forbidden imports, dangerous sinks, and missing access controls. This step costs nothing and needs no network.
2. **Nothing leaves without permission.** Before any model call, one fail-closed privacy gate removes secrets, scans the final request a second time, and signs an `egress_receipt`. If the gate has an error, nothing is sent. External models are off until you turn them on.
3. **The agent has a small job.** It gets one question, six read-only tools, and at most four steps. Its answer must quote a real anchored line (`L`/`C`) of your code. If the quote is wrong, the answer is discarded. Each review run has a default pre-call cost reservation limit of $0.15.
4. **The model cannot block a merge alone.** Confidence is calibrated in code from known evidence. A finding that comes only from a model is always advisory, enforced in both the JSON Schema and SQLite constraints.
5. **Quality is tested like code.** Every change to a rule, prompt, or schema runs against a 60-case golden benchmark in deterministic replay mode with strict CI regression gates.

## How it helps day to day

**For developers**

- Check your staged changes before you commit with no `.guardrail.yml` and no API key.
- Get a few useful comments, not a long list of style opinions.
- See the exact line, the reason, and a suggested fix.

**For tech leads and reviewers**

- Spend review time on design and business logic, not on searching for leaked keys.
- Write your architecture rules once in `.guardrail.yml` and let the tool protect them in every pull request.
- Policy and suppressions in CI are always read from the base commit, so a pull request cannot weaken its own rules.
- Start in advisory mode. Turn on blocking only for the rules you trust.

**For everyone**

- Keep all code on your machine with a local [Ollama](https://ollama.com) model, or use Anthropic, OpenAI, or Gemini with a fixed cost cap and zero third-party AI SDKs.

It does not replace a careful human reviewer, a linter, or a security test. It never approves a pull request and never changes your code.

## Quick start

Requires Node.js 22.13+ (tested on Node 24).

```bash
git clone https://github.com/amilasuranjith-dev/AgenticPrGuardrail.git
cd AgenticPrGuardrail
npm ci
npm run build
```

### CLI commands

```bash
# Check staged changes with fixed rules only (no config, no API key)
node dist/cli.js scan source=staged

# Scan a commit range against main
node dist/cli.js scan source=range base_ref=main head_ref=HEAD

# Export findings as SARIF 2.1.0
node dist/cli.js scan source=staged format=sarif output=results.sarif

# Review a branch with a local Ollama model (or anthropic, openai, gemini)
node dist/cli.js review base_ref=main provider=ollama

# Preview redacted model requests without sending anything
node dist/cli.js review base_ref=main provider=ollama preview_egress=true

# Create a starter .guardrail.yml and validate it
node dist/cli.js init
node dist/cli.js config check

# Check environment, policy, and provider readiness
node dist/cli.js doctor

# Learn what a rule means and how to fix the problem
node dist/cli.js explain rule_id=GR_IDOR_UNSCOPED_LOOKUP

# Run the golden benchmark suite in offline replay mode
npm run bench:replay
```

### GitHub Action

Use on `pull_request` only (the action hard-refuses `pull_request_target` before reading any file, policy, or secret). Fork pull requests automatically run in deterministic-only mode with zero model calls and zero writes.

```yaml
name: guardrail
on:
  pull_request:

permissions:
  contents: read
  pull-requests: write
  checks: write

jobs:
  review:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@11bd71901bbe5b1630ceea73d27597364c9af683 # v4.2.2
        with:
          fetch-depth: 0
      - uses: amilasuranjith-dev/AgenticPrGuardrail@main
        with:
          provider: none
          format: sarif
          sarif_output: guardrail.sarif
```

## Measured results (`v0.1.0`)

Measured on the repository's 60-case synthetic golden benchmark in deterministic replay mode (`npm run bench:gate`) and local test suite (`npm run verify`):

| Metric | Gate | Measured (`v0.1.0`, replay) |
| --- | --- | --- |
| Automated tests (`vitest`) | all pass | 514 passed across 44 files |
| Blocking precision | >= 0.90 | 1.00 |
| Overall precision | >= 0.85 | 0.972 |
| Critical security recall | >= 0.90 | 1.00 |
| Overall recall | >= 0.70 | 1.00 |
| Provider secret recall | >= 0.95 | 1.00 |
| Architecture recall | >= 0.98 | 1.00 |
| Clean PR false positive rate | <= 0.10 | 0.05 (1 / 20 clean cases) |
| Wrongly blocked clean PRs | <= 0.02 | 0.00 (0 / 20 clean cases) |
| Max recorded cost per PR | <= $0.15 | $0.001039 |
| Leaked canaries / unknown tool calls / over-cap runs | 0 | 0 |

**Honest limits:** Replay mode verifies the deterministic analyzers, privacy gate, grounding, calibration, and pipeline against 25 SHA-256-hashed recorded model responses. It does not measure live model judgment on unseen code or novel prompt injections. One clean case (`clean-containment-check-ts`) currently triggers a non-blocking path traversal advisory because the static analyzer does not yet trace `path.resolve` + `startsWith` containment checks.

## Roadmap

- **Phase 0 (done):** six validation spikes covering Tree-sitter WASM memory safety, linear-time secret scanning, SQLite WAL + HMAC cache, build-time AJV validators, fail-closed egress receipts, and `micro_usd` budget reservation.
- **Phase 1 (done):** local CLI, deterministic analyzers, hexagonal boundary enforcement, privacy egress gate, budget controller, bounded review agent, four pure-`fetch` providers, calibration, and signed cache.
- **Phase 2 (`v0.1.0`, done):** native `node24` GitHub Action, base-branch policy trust, fork safety, SARIF 2.1.0 reporter, expiring suppressions, and 60-case golden benchmark with CI regression gate.
- **Phase 3 (next):** live holdout evaluation, additional languages, and single-file binary distribution.

## License

MIT License. See [LICENSE](./LICENSE).
