# Limits

The most important limit: the headline result is about 22 synthetic tasks that were selected, with a pilot, for being tasks on which these configurations differ. It shows that the platform can detect a real difference and say how sure it is; it does not measure how much a rulebook helps on provider pages in general. The limits are listed most important first; each has its consequence and the way out.

## 1. The task set is small, synthetic and selected

- **Synthetic.** The 40 pages in [`task-sets/catalog-pool`](../task-sets/catalog-pool/tasks.yaml) are invented providers, written for this project with an AI model. They imitate the problems of scraped provider pages (ages in months, cash and card prices, umbrella programs, obfuscated emails) but they are not real pages, and nothing says the mix of problems matches real ones.
- **Labelled by models, then checked by me.** The gold answers were written with an AI model and checked by a second, independent model that did not see them (40 of 40 agreed). After the experiments, on 2026-11-26, I read each of the 22 pages of the experiment set against its gold answer and the rulebook and agreed with all 22. That check was not blind (the gold answer was shown), it was made by one person, and the other 18 tasks of the pool were not hand-checked.
- **Selected using the configurations under test.** A pilot ran all 40 tasks on three configurations, and tasks that every configuration passed (17) or failed (1) every time were dropped. The rule is symmetric and the experiments are fresh runs, but the remaining 22 tasks are by construction the ones where these configurations vary. Effect sizes on such a set are expected to be larger than on the pool. With the old prompts the gap was +78.2 points on the selected 22 and +38.8 on all 40; the pool was not run again with the corrected prompts, so the inflation in the result of record (+41.8) is not measured.
- **Unbalanced.** The set has 8 provider tasks, 7 program-list tasks, 3 ages, 3 prices and 1 schedule task; the schedule tasks were too easy and 7 of 8 were dropped. Per-category figures rest on very few tasks and carry no verdict.
- **The selection was made with the old prompts.** After the prompts were corrected (section 2) the pilot was not repeated. In the headline experiment 9 of the 22 tasks were passed 5 of 5 times by both configurations, so only 13 carry information.
- Scale path: real pages with human labels, a few hundred tasks, difficulty measured on configurations other than the ones compared, and a held-out set that is never used for selection.

## 2. Defects found during the runs

All of these are recorded in [RESULTS.md](RESULTS.md) with the numbers before and after.

- **The first run of the headline experiment mixed output format with extraction.** Four format conventions (phone as `+1` and ten digits, 2-letter state, lower-case email, sorted program list) were only in the rulebook, so the configuration without it could not know them. That run showed +78.2 points. The prompts were corrected for every configuration and all experiments were run again; the result of record is +41.8 points. The first-run exports are kept in `experiments/`. The correction was made after seeing a result, which is exactly the situation in which a researcher can fool himself: the defect, the re-scoring estimate and the expected size of the corrected gap were written down before the re-run.
- **Three fixtures could not be answered by any agent**, because Hermes masks phone numbers written like `+15415550102` when the agent reads a file. Found in the pilot (0 of 6 on three tasks), fixed by printing the numbers as `(541) 555-0102`. Those three tasks entered the set without a pilot result in their fixed form.
- **"The skill" is really "the skill, if the agent opens it".** Hermes shows the agent a skill's name and description; the agent decides whether to read it. claude-haiku-5-5 opened the rulebook in 351 of the 440 rules-skill trials of the experiments of record (80%) and passed 99% of those; when it did not open it, it passed 31%. So the rules-skill pass rate is a mixture of two behaviours, and it moved when the prompt changed (92% opened with the shorter prompts). An effect of the rulebook's content alone was not measured.
- **The model comparison is confounded.** claude-haiku-4-5 almost never opened the rulebook (0 of 80 pilot trials, 4 of 110 in experiment 3). "4-5 + skill" therefore ran almost entirely without rules, and its comparison with rules-skill mostly says that this model does not load an available skill with these prompts, not how well it extracts with the rules.
- **The memory configuration differs from the skill configuration in two ways.** Hermes limits `MEMORY.md` to 2,200 characters, so rules-memory carries condensed rules (1,721 characters) always in context, against a 6,400-character rulebook read on demand. A difference between the two cannot be assigned to length or to placement.
- **`json_match` is strict.** One wrong field fails the task; a list with one missing item fails; so does a correct list in another order. That is the intended primary metric (a record is usable or it is not), and the share of correct fields is reported next to it, but small format slips count as failures.

## 3. The results are one run each

Each experiment of record was run once. Experiments 1 and 2 were also run before the prompt correction, which is not a replication because the prompts changed. Hosted models change, so results are dated (2026-11-25) and record the model id and the Hermes version. Model drift is not measured.

## 4. Statistics: what the intervals do and do not cover

- The unit is the task, so the effective sample is 22 tasks. The t-interval assumes roughly symmetric per-task differences; the exact permutation test does not. A verdict needs both to agree (adjusted p below 0.05 and an interval that excludes zero), which makes it conservative where they differ; how often they differ on real data was not measured.
- Calibration was measured in simulation only: wrong "better" or "worse" in 3.8% (24 tasks) and 1.0% (8 tasks) of 400 identical-arm datasets each ([DESIGN.md](DESIGN.md) section 5). Real tasks are not independent Bernoulli draws with spread-out difficulty.
- The verdict rule is for the primary metric (pass rate). Everything else, including every per-category figure, is exploratory and carries no verdict, so the question "does it help on skill tasks" is answered only descriptively.
- The A/A experiment is a weak calibration check: one run, 22 tasks, and only 4 of them differed between the two identical arms, so the platform said no verdict was possible. It shows no false alarm in one draw; the calibration evidence is the simulation.
- The earlier interval rules were measured to be too wide (99.0% coverage) and then too narrow (92.8% coverage; [DESIGN.md](DESIGN.md) section 5); the current rule's false-verdict rates (3.8% and 1.0%) are measured only in simulation.
- A verdict needs at least 6 tasks whose pass fraction differs between the arms; with a task set that is mostly at ceiling that can be impossible. That happened twice with the first task sets of this project (difficulty was guessed), which is why the pilot exists.

## 5. Costs come from a local price table, and the cost semantics are inferred

- Cost = tokens reported by Hermes x a price table in `apps/api/src/pricing.ts`, checked on 2026-11-24 against https://platform.claude.com/docs/en/about-claude/pricing. It can go stale. Costs are not invoices; no invoice was compared.
- Hermes's `tokens.input` was found to include cache tokens (input minus cache read and write was 6 to 13 tokens in all 1,450 stored real trials). The first stored costs priced them twice and were about four times too high; they were recomputed ([COSTS.md](COSTS.md), [FINDINGS.md](spike/FINDINGS.md)). The corrected figures rest on that inference.
- Not counted: usage of an attempt killed before Hermes printed its result (a timed-out trial has 0 tokens recorded although the provider may have billed some), any model calls Hermes makes that it does not report, prompts above the 100,000-token price tier, cache TTL differences, rounding and taxes.
- Mock experiments show cost as "n/a (simulated)".

## 6. Classification of provider errors is heuristic

An exit with tokens used and an error text that looks like a provider or transport failure is excluded as infrastructure (`apps/api/src/runner/classify.ts`). The patterns cover the wordings I expected (429, 5xx, overloaded, connection reset, provider timeouts) and were tested with representative strings, not with real failures: no such failure occurred in the stored experiments (0 infrastructure errors in 1,450 real trials). They will miss some texts and could match an agent-caused error that mentions one of the words. Consequence: a provider failure may be scored as an agent failure, or the reverse; the sensitivity result and exclusion warning exist to expose that.

## 7. The run budget is soft

`agent.run_budget_seconds` is a wrap-up notice injected between loop iterations, not a kill (FINDINGS, M7/M8 round item 4). The runner's own timeout is the hard cap. A trial can overrun Hermes's budget; budgets in dollars are enforced only between trials (in-flight trials finish), so an experiment can overshoot its budget by up to the cost of the trials in flight.

## 8. Trials share one container; isolation is per unix user, not per container

Each concurrency slot runs as its own unix user; the application, task sets, skills, exports, database and token are root-only; the API needs a token ([DESIGN.md](DESIGN.md) section 3, checked with [`scripts/verify-isolation.sh`](../scripts/verify-isolation.sh) on 2026-11-24). Consequences:

- A single kernel and container; a local privilege escalation by the agent would defeat it. Not tested.
- The agent has network egress (nothing in the code blocks it; not measured either way) and the provider key is in its process environment, because Hermes needs it. An agent could use the key or reach other hosts.
- The Hermes home and workspace are readable by the same user across the steps of one trial ([FINDINGS.md](spike/FINDINGS.md), "Review round findings", item 2).
- Scale path: one container per trial, no key in the agent's container (a provider proxy), egress limited to the provider.

## 9. Single process, SQLite, no real authentication

One API process runs the queue; SQLite has one connection, so writes are serialised (`common/db.ts`); there is no distributed worker. Access control is one shared token, not accounts; a user of the UI has full control. Scale path: BullMQ and Redis for the queue, Postgres, a container per trial.

## 10. The LLM judge is not calibrated

`llm_judge` exists (pinned model, validated JSON reply, stored prompt and reply) but is not used in any stored experiment, and was exercised by unit tests with mocked HTTP plus two real calls. It has not been compared with human labels, so a judge score is a model's opinion.

## 11. Other limits

- Only Anthropic models through Hermes v0.23.4 were run; no second provider is implemented.
- Tool outputs in traces are capped at 5,000 characters by Hermes.
- Only the stored experiments' tasks and the Linux Hermes image were exercised; behaviour on other Hermes versions or hosts is not tested.
- The pages were loaded and exercised in a browser during review (experiments list, experiment page, run page, run comparison). There are no automated UI tests.
- There is no OpenAPI description of the HTTP API (`@nestjs/swagger` was planned and not built).
- The catalog tasks are single-step and read one file; the multi-step, file-writing and command-scored task types are covered by unit tests and by earlier development runs, not by a stored experiment.
- The mock adapter's pass probabilities are invented; the mock demo shows how the pages work, not anything about agents.
- Slot users are reused across trials. Trial directories are deleted after each trial; with `KEEP_TRIAL_DIRS=1` a later trial in the same slot could read earlier ones, so do not use it for experiments.
- The CI workflow has not run on GitHub.
