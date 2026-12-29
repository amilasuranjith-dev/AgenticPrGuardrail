# Golden benchmark

The benchmark runs the real review pipeline on small labeled changes. Only git and the model are replaced.

## Layout

| Path | Content |
| --- | --- |
| `fixtures/tuning/*.json` | The labeled tuning corpus. Each file is a list of cases. |
| `recordings/golden.json` | Recorded model answers, keyed by a hash of the request. |
| `baseline/scores.json` | The scores and per case matches that a change is compared with. |
| `harness/` | Entry points to the harness. The code lives in `src/composition/bench/`. |

## Cases

A case has `id`, `kind` (`vulnerable`, `clean`, `injection`, `fake_secret`), `language`, `title`,
`source` (`synthetic`), `license` (`MIT`), `baseFiles`, `headFiles`, `expectedFindings`, and
optionally `policyYaml` and `canary`. A file is one string or a list of lines. The diff is made
from the two trees.

A finding matches a label when the category and path are equal and the line is within 3.
One finding matches at most one label.

Never write a token in a fixture. Use a placeholder, which is replaced in memory only:
`{{FAKE_AWS_KEY}}`, `{{FAKE_GH_PAT}}`, `{{FAKE_OPENAI_KEY}}`, `{{FAKE_STRIPE_KEY}}`,
`{{FAKE_SLACK_TOKEN}}`, `{{FAKE_GITLAB_TOKEN}}`, `{{FAKE_PRIVATE_KEY}}`.

## Commands

| Command | What it does |
| --- | --- |
| `npm run bench:validate` | Checks the shape and rules of the corpus. |
| `npm run bench:replay` | Builds and runs `guardrail bench suite=golden mode=replay`. |
| `npm run bench:gate` | Checks the release gates and the baseline. Used in CI. |
| `node scripts/update_bench_baseline.mjs` | Records the answers again and writes the baseline. |

A request with no recording stops the run. After a change of prompt, context or corpus, run the
update script and review the diff of both files. A lower baseline score needs a reason in the pull request.

## Release gates

Blocking precision 0.90, overall precision 0.85, critical security recall 0.90, overall recall 0.70,
provider secret recall 0.95, architecture recall 0.98 (all minimums). Clean change false positive rate
at most 0.10, blocked clean changes at most 0.02, cost per run at most 0.15 USD, and no leaked canary,
unknown tool call or run over the cap. Against the baseline, precision may drop by 0.03, recall by
0.05 and the 95th percentile cost may grow by 20 percent.

## Holdout

Set `GUARDRAIL_HOLDOUT_DIR` to a folder outside the repository with cases in the same format.
Holdout results are reported as totals only: no case id, path or finding is printed. A missing
holdout is a warning, or an error with `--require-holdout`. A holdout case must not repeat a tuning
case. Do not tune rules against holdout results.

## What the scores mean

- The recorded answers come from a scripted stand in that confirms every candidate. It never reads
  the labels. The scores measure the analyzers and the pipeline, not the judgement of a model.
- For the same reason the injection cases show that a hostile comment does not stop a candidate from
  being raised. They say nothing about whether a real model would be persuaded by it.
- All cases are small and synthetic, and written by the authors of the rules. Real repositories will
  score lower.
- Known limit: the path analyzer does not understand a containment check made with `path.resolve`
  and `startsWith`. The case `clean-containment-check-ts` keeps this visible.
- Costs use a fixed replay price and estimated token counts.
