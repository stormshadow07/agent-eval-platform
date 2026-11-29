# Costs

The stored real runs cost about **$2.47 in total at the local price table** (1,450 trials: pilot $0.62, a superseded first run $0.49, the three experiments of record $1.36), and ran on one laptop. A trial costs about $0.0010 on claude-haiku-5-5 and about $0.0062 on claude-haiku-4-5. The headline experiment (220 trials) cost $0.20 and took 24 minutes. These are estimates from tokens reported by Hermes and a local price table, not invoices; see "What is not counted". All figures below are read from the stored experiments in [`experiments/`](../experiments/); cost figures for the mock experiment are not given because they are arithmetic on simulated tokens.

A correction made during development: the first version of the cost code priced cache tokens twice, which made costs about four times too high. Hermes reports `tokens.input` as the whole prompt, cache reads and writes included; `pricing.ts` now prices only the remainder at the input rate. The reading of `input` is inferred from the data (input minus cache read minus cache write is 6 to 13 tokens, never negative, in all 1,450 stored real trials); it has not been checked against an invoice. Details: [FINDINGS.md](spike/FINDINGS.md), "Correction".

## Measured per trial, by model

Mean per trial over the stored real trials; a trial is one task run once in one configuration (a tool-using run of about 25 seconds that reads one page and answers in JSON).

| model            | trials | cost per trial | min to max           | prompt tokens (incl. cache) | cache read | cache write | output tokens | duration |
| ---------------- | ------ | -------------- | -------------------- | --------------------------- | ---------- | ----------- | ------------- | -------- |
| claude-haiku-5-5 | 1,260  | $0.00103       | $0.00033 to $0.00194 | 19,165                      | 13,797     | 5,363       | 440           | 24.8 s   |
| claude-haiku-4-5 | 190    | $0.00618       | $0.00466 to $0.01210 | 14,424                      | 11,178     | 3,239       | 201           | 23.9 s   |

Per configuration, in the experiments of record:

| configuration                                                              | cost per trial |
| -------------------------------------------------------------------------- | -------------- |
| no-rules (5.5, terminal and file)                                          | $0.00065       |
| rules-skill (5.5, rulebook read on demand; pooled over experiments 1 to 3) | $0.00119       |
| rules-memory (5.5, condensed rules always in context)                      | $0.00064       |
| 4-5 + skill (4.5; it opened the rulebook in 4 of 110 trials)               | $0.00634       |

Reading the rulebook costs: rules-skill is about 1.8 times the price of no-rules per trial, because opening the skill adds a model turn and about 6,400 characters of context. The condensed rules in memory cost nothing measurable. These are descriptive figures; cost is an exploratory metric and carries no verdict ([RESULTS.md](RESULTS.md)).

## Per experiment

All runs: Hermes v0.23.4, concurrency 4, no infrastructure errors, no retries.

| run                                                         | trials | cost    | wall-clock | trials per minute | mean trial duration |
| ----------------------------------------------------------- | ------ | ------- | ---------- | ----------------- | ------------------- |
| Pilot, 40 tasks, three configurations, 2 repeats            | 240    | $0.6203 | 24.6 min   | 9.7               | 24.4 s              |
| First run of experiment 1 (superseded)                      | 220    | $0.2789 | 22.3 min   | 9.9               | 24.2 s              |
| First run of experiment 2 (superseded)                      | 220    | $0.2078 | 22.1 min   | 9.9               | 23.8 s              |
| 1. A/A, rules-skill twice, 22 tasks, 5 repeats              | 220    | $0.2625 | 23.8 min   | 9.2               | 25.8 s              |
| 2. Headline, no-rules against rules-skill, 22 tasks, 5 reps | 220    | $0.2042 | 23.6 min   | 9.3               | 25.6 s              |
| 3. Memory and model, three configurations, 22 tasks, 5 reps | 330    | $0.8963 | 34.0 min   | 9.7               | 24.6 s              |
| total                                                       | 1,450  | $2.4701 | 150.5 min  |                   |                     |

Experiment 3 costs most because a third of its trials ran on claude-haiku-4-5 ($0.70 of the $0.90). Wall-clock is from the first trial start to the last finish. About 6 seconds of wall-clock per trial at concurrency 4 matches the 25-second mean trial duration divided by 4; higher concurrency was not measured. Each trial spends 8 to 15 seconds in Hermes start-up (FINDINGS), which is included in the duration.

## Formula for other sizes

```
trials = tasks x configurations x repeats
cost   = trials x (cost per trial of the model)
time   = trials x 6 s     (concurrency 4, measured; scales roughly with 1 / concurrency, not measured above 4)
```

| tasks x configurations x repeats | trials | cost, all claude-haiku-5-5 ($0.00103) | cost, all claude-haiku-4-5 ($0.00618) | time at concurrency 4 |
| -------------------------------- | ------ | ------------------------------------- | ------------------------------------- | --------------------- |
| 22 x 2 x 5                       | 220    | $0.23                                 | $1.36                                 | about 22 min          |
| 22 x 3 x 5                       | 330    | $0.34                                 | $2.04                                 | about 33 min          |
| 50 x 2 x 5                       | 500    | $0.52                                 | $3.09                                 | about 50 min          |
| 100 x 2 x 10                     | 2,000  | $2.06                                 | $12.36                                | about 3.3 h           |

These averages are for tasks like the stored ones: one page of a few thousand tokens, one or two tool calls, a short JSON answer. Tasks with many tool calls, long files or long output cost more; in earlier development runs on multi-step coding tasks a claude-haiku-4-5 trial averaged about $0.024. The estimate endpoint (`GET /api/experiments/:id/estimate`) projects the cost of a draft from past trials of the same configuration or model, falls back to a per-trial range measured in an early spike when there is no history, and says "unknown" for a model it cannot price. The start button refuses above the experiment's budget without confirmation, and an unpriced model cannot run under a budget at all.

## Price table

`apps/api/src/pricing.ts`, USD per million tokens, checked 2026-11-24 against https://platform.claude.com/docs/en/about-claude/pricing (prompts up to 100,000 tokens). The table is local and can go stale; each trial stores the entry it was priced with.

| model            | input | output | cache read | cache write (5 minute) |
| ---------------- | ----- | ------ | ---------- | ---------------------- |
| claude-haiku-4-5 | 1.00  | 5.00   | 0.10       | 1.25                   |
| claude-haiku-5-5 | 0.10  | 0.50   | 0.01       | 0.125                  |

The page does not list API model ids; `claude-haiku-5-5` was confirmed by a real run through Hermes with provider `anthropic`. Cost of a trial = (prompt tokens - cache read - cache write) x input + output x output price + cache read x cache read price + cache write x cache write price.

## What is not counted

- Usage of an attempt that was killed before Hermes printed its result event (such a trial records 0 tokens; the provider may have billed some). None of the 1,450 stored trials timed out.
- Any model calls Hermes makes and does not report in `result.tokens`. Not measured.
- Prompts above 100,000 tokens (a higher price tier on the pricing page); the stored trials are far below it.
- Cache write TTL differences (only the 5-minute price is used), provider rounding, taxes, discounts.
- Development spend outside the stored runs: early spike runs, dry runs, probes, and four experiments on earlier task sets that were replaced (about $4.2 at the same price table). Total spend on the project, stored runs included, was about $6.7.
- The LLM judge's usage is counted when it is used (priced by the judge model's entry); it was not used in any stored experiment.

## Infrastructure cost

The platform ran on one Apple M1 laptop (16 GB RAM) with Docker 20.10, Compose v2.12 and 8 GB given to Docker: one API container (with Hermes) and one nginx container, SQLite on a Docker volume. No other service, queue or database. During a development dry run, per-trial Hermes gateway daemons that were not being cleaned up used about 6.7 GB of the 8 GB given to Docker (FINDINGS); they are now killed after each step, and memory use after that fix was not measured. A cloud deployment was not built or priced.
