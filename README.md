# AgenticPrGuardrail

A pull request reviewer that checks facts first, asks an AI model second, and speaks only when it has evidence.

**Status:** Planning and architecture are complete. Phase 0 implementation is starting. There is nothing to install yet.

## About the project

AgenticPrGuardrail reviews code changes for security bugs and broken architecture rules. It is a hybrid tool:

- **Fixed rules** do most of the work. They are fast, free, and give the same answer every time.
- **A small AI agent** looks only at the few suspicious places that fixed rules cannot judge. It works inside strict limits for steps, data, and money.

It will run in two places: as a command line tool on your computer, and as a native GitHub Action on your pull requests. The first version will support TypeScript, JavaScript, and Python.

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

1. **Fixed checks come first.** A secret scanner and a [Tree-sitter](https://tree-sitter.github.io/tree-sitter/) code parser find leaked keys, forbidden imports, and suspicious places. This step costs nothing and needs no network.
2. **Nothing leaves without permission.** Before any model call, one privacy gate removes secrets and scans the final request again. If the gate has an error, nothing is sent. External models are off until you turn them on.
3. **The agent has a small job.** It gets one question, a few read-only tools, and at most four steps. Its answer must quote a real line of your code. If the quote is wrong, the answer is not accepted. Each review run has a default cost limit of $0.15.
4. **The model cannot block a merge alone.** Our code calculates the confidence from known evidence. A finding that comes only from a model is always advice.
5. **Quality is tested like code.** Every change to a rule or prompt must pass a benchmark of labeled pull requests. Some of these cases stay hidden, so we cannot tune the tool to pass its own test.

## How it helps day to day

**For developers**

- Check your staged changes before you commit. The goal is under 1.5 seconds, with no configuration and no API key.
- Get a few useful comments, not a long list of style opinions.
- See the exact line, the reason, and a suggested fix.

**For tech leads and reviewers**

- Spend review time on design and business logic, not on searching for leaked keys.
- Write your architecture rules once and let the tool protect them in every pull request.
- Start in advisory mode. Turn on blocking only for the rules you trust.

**For everyone**

- Keep all code on your machine with a local [Ollama](https://ollama.com) model, or use a hosted model with a fixed cost limit.

It does not replace a careful human reviewer, a linter, or a security test. It never approves a pull request and never changes your code.

## Planned usage and design targets

These commands show the planned design. They do not work yet.

```bash
# Check staged changes with fixed rules only
guardrail scan source=staged

# Review a branch with a local model
guardrail review base_ref=main provider=ollama

# Learn what a rule means and how to fix the problem
guardrail explain rule_id=GR_IDOR_UNSCOPED_LOOKUP
```

These numbers are **targets, not results**. We will publish measured results with sample sizes, including the ones we miss.

| Target | Goal |
| --- | --- |
| Local scan, 500 changed lines | under 1.5 seconds (P95) |
| Full CI review, 1,500 changed lines | under 45 seconds (P95) |
| Findings that block and are correct | at least 90% |
| All findings that are correct | at least 85% |
| Critical security bugs found | at least 90% |
| Clean pull requests with a false alarm | at most 10% |
| Model cost per review run | at most $0.15 |

## Roadmap

- **Phase 0, starting now:** six small experiments to test our riskiest assumptions.
- **Phase 1:** local command line tool, fixed checks, and the first limited model review.
- **Phase 2, v0.1:** GitHub Action, SARIF reports, and the public benchmark.
- **Phase 3:** more languages, better local models, and a single-file download.

The license is not decided yet. It will be added before the first release.
