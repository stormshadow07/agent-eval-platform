# Design

The platform answers one question with evidence: did a change to an agent's model, skills, memory or tools make it better, worse or the same? It does this by running each task several times per configuration in a fresh, isolated Hermes home, scoring every run with a deterministic check, and comparing configurations task by task. The verdict is `better` or `worse` only when an exact permutation test (Holm-adjusted) and a paired t-interval over tasks both agree; otherwise it says "no detectable difference", "inconclusive" or that no verdict is possible, and why (for example that too few tasks differ). Everything below is what was built; [PLAN.md](PLAN.md) is the original plan and is superseded where it differs.

## 1. Architecture

```
Browser (Vue 3 SPA)
   |  http :8080
nginx (web container)  -- adds X-Api-Token -->  NestJS API (api container, root)
                                                 |
   modules:  Health  TaskSets  Configs  Scoring  Runner  Experiments  Stats
                                                 |
        SQLite (TypeORM, migrations)  <-- trials table IS the queue
                                                 |
   RunnerService: pump per experiment, concurrency slots (agent1..agent8)
        |  per trial: TrialExecutor -> AgentAdapter
        |      MockAdapter  : deterministic fake agent, same event shape as Hermes
        |      HermesAdapter: spawns `hermes chat --format stream-json` as the slot's
        |                     unix user, one process group, fresh HERMES_HOME + workspace
        v
   events stored per trial -> ScoringService (exact, contains, regex, json_match, file,
   command, trajectory, llm_judge) -> ScoreResult rows -> Trial status
                                                 |
   StatsService (stats.ts: pure functions) <- comparison endpoint -> UI verdict, forest plot
```

Code map: `apps/api/src/runner` (queue, executor, adapters), `scoring`, `stats`, `experiments` (creation, freezing, export/import), `security.ts` (token guard), `pricing.ts`; `packages/shared` holds the zod schemas and types used by both apps; `apps/web/src` has the five screens. The queue is the `trials` table: pending rows are the backlog, so a restart resumes where it stopped (`RunnerService.recover`). Progress reaches the UI over server-sent events (`/api/experiments/:id/stream`).

## 2. Trial lifecycle and failure classification

Trial statuses: `pending`, `running`, `scored`, `infra_error`, `cancelled` (`packages/shared/src/constants.ts`). `scored` includes agent failures, which score 0. Experiments: `draft`, `running`, `paused` (budget), `completed`, `cancelled`.

For each attempt `TrialExecutor` creates a fresh home and workspace under `/trials/<id>`, runs each step as its own Hermes session in the same home, stores every event (consecutive text deltas merged into one row), classifies the end, scores, and deletes the directory. The classification is the part that protects the statistics:

| situation                                                                                                                                      | classified as                                                                                                               |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| finished, scorers run                                                                                                                          | `scored`, pass or fail from the scorers                                                                                     |
| exit 1, tokens used, no error text (what Hermes does when `--max-turns` runs out)                                                              | agent failure `turn_budget`, scored 0; any other non-zero exit with tokens used and no provider-error text is `agent_error` |
| exit non-zero, zero tokens                                                                                                                     | infrastructure error                                                                                                        |
| exit non-zero, tokens used, `result.error` matches a provider or transport pattern (429, 5xx, overloaded, connection reset, provider timeouts) | infrastructure error `infra_provider`; the patterns are heuristic (`runner/classify.ts`)                                    |
| no model output within the start-up allowance (default 90 s)                                                                                   | infrastructure error `infra_timeout`                                                                                        |
| model output, then the task timeout runs out (clock starts at the first model output)                                                          | agent failure `timeout`, scored 0                                                                                           |
| a scorer or adapter cannot run for reasons unrelated to the agent (judge unreachable, spawn failure)                                           | infrastructure error                                                                                                        |

Infrastructure errors are retried twice with exponential backoff, capped at 6 attempts per trial over its life (so `resume` cannot loop), and then excluded from every score. They are never counted as agent failures and are always shown: per configuration the API returns the share of finished trials excluded, plus a sensitivity verdict computed as if every excluded trial had failed; the verdict sentence carries a warning when the exclusion rates differ by more than 5 points or any arm exceeds 10%. On graceful shutdown in-flight trials stay `running` and boot recovery re-runs them (a trial interrupted on its last allowed attempt becomes `infra_error`).

The Hermes facts behind this ([docs/spike/FINDINGS.md](spike/FINDINGS.md)): zero tokens with exit 1 means authentication or gateway failure, tokens above zero with exit 1 means the agent ran; `--max-turns` exhaustion exits 1 with tokens; `agent.run_budget_seconds` is a soft wrap-up notice, not a kill, so the runner's own timer is the only hard cap; starting Hermes takes 8 to 15 seconds under load, which is why the task clock starts at the first output; `hermes chat` leaves a gateway daemon per home, which is killed through `<home>/gateway.pid`; `--source` and `--run-budget` break `hermes chat` in the pinned image and are not used.

## 3. Isolation and the threat model

The agent has a shell. The threat is not malice but that an agent under test, optimising for the task, reads the answer key, another trial's state, the database, or calls the API. Mitigations (`apps/api/Dockerfile`, `security.ts`, `hermes-home.ts`, `trial-executor.ts`), each checked by running commands as `agent1` inside the container with [`scripts/verify-isolation.sh`](../scripts/verify-isolation.sh) (run on 2026-11-24: API calls got 401; the token file, database, source, task sets, skills, exports and other trials gave "Permission denied"; a search of the whole filesystem for a text that occurred only in a reference answer of the task set then in use found nothing):

- Each concurrency slot is its own unix user (`agent1`..`agent8`); the trial directory is that user's, mode 0700, and `/trials` can be entered but not listed. Concurrent trials cannot read each other's files or process environment.
- The application source, `task-sets/`, `skills/`, `experiments/`, the database directory and the token file are root-only. They are baked into the image rather than bind-mounted for this reason.
- Every API request needs `X-Api-Token`, generated at start into a root-only file on a shared volume and added by nginx; the API port is not published. A request from the agent without it gets 401.
- The Hermes process gets an allow-list environment: `PATH`, locale, the Hermes image's own variables, the provider key, `HERMES_HOME`, `HERMES_WRITE_SAFE_ROOT=<workspace>`, `HOME`, `XDG_RUNTIME_DIR`. The provider key, the token and anything shaped like `sk-ant-...` are scrubbed from every stored event, final text, stderr and score result, and an export is refused if it still contains one.
- Tasks whose grader is a test file list it in `checkFiles`; it is restored from the frozen fixture before the check runs, so the agent cannot edit the test.
- The fixtures and skill packs an experiment uses are copied at creation into `data/experiments/<id>/` and every trial runs from that copy; skill pack content hashes are stored in each trial's configuration snapshot.

What this does not give: it is one container with a shared kernel, the agent has network egress and the provider key in its process environment, and root inside the container is the API. See [LIMITS.md](LIMITS.md).

## 4. Scoring

A scorer returns `{score 0..1, passed, reason, details}`; the reason is required because the run page shows it. A task combines its scorers by weight and passes when the weighted score reaches `passThreshold` (default 1). Types: `exact`, `contains`, `regex` (case, whitespace and number normalisation; they look at the answer without Hermes's trailing verifier warning), `json_match`, `file`, `command` (runs as the slot user in the workspace with a timeout that kills the process group, without the provider key), `trajectory` (tool called or not, skill loaded, call counts), and `llm_judge` (pinned judge model, reply validated as `{score, reason}`, prompt and reply stored). A judge that cannot be reached is an infrastructure error; a judge reply that is not valid JSON after one retry scores 0 with the raw replies kept. All tasks in the stored experiments use deterministic scorers (`json_match` for the catalog tasks); the judge is covered by unit tests with a mocked HTTP call and two real calls made once.

## 5. Statistics

**Estimand.** For task `t` and configuration `c`, `m(t,c)` is the mean over that pair's scored repeats of pass (1) or fail (0). The effect of B against A is the mean over tasks of `d(t) = m(t,B) - m(t,A)`: the average change in a task's pass fraction. Tasks present in both configurations are paired; others are dropped and counted.

**Why the task is the unit.** Repeats of one task are correlated: a task is easy or hard whatever the configuration. Treating 22 tasks x 5 repeats as 110 independent observations would give intervals that are far too narrow. The analysis works on per-task means and per-task differences, so the effective sample is the number of tasks (`apps/api/src/stats/stats.ts`, header comment).

**Why paired.** Both configurations run the same tasks, so task difficulty cancels in `d(t)`.

**The verdict rule** (primary metric, pass rate, only; revised on 2026-11-25 after a second review):

1. Interval: paired t-interval, `mean(d) +/- t(0.975, n-1) x sd(d) / sqrt(n)`, with the t quantile computed in code and tested against 2.776 (4 df), 2.262 (9), 2.069 (23).
2. p-value: exact two-sided sign-flip permutation test over the `d(t)` (all 2^k sign patterns over the k tasks with a non-zero difference, up to k = 20; 10,000 seeded random flips beyond, which no stored experiment needs), Holm-adjusted across the comparisons against the baseline.
3. `better` or `worse` only if the adjusted p is below 0.05 and the interval excludes zero; `inconclusive` when only one of the two holds; `no detectable difference` when neither does; `not enough data` with fewer than 8 paired tasks or fewer than 6 differing tasks and an interval that includes zero.
4. The exact test can only reach a p-value of 2/2^k when k paired tasks have a non-zero difference. With k below 6 the smallest reachable p is above 0.05 and no verdict is possible whatever the effect; the response carries k and that smallest p, and the sentence says "only k of N paired tasks differ ... no verdict is possible with this sample". If in that case the interval excludes zero the word is `inconclusive`.
5. When the interval excludes zero but the exact test does not reject, or the test rejects and the interval includes zero, the word is `inconclusive` and the sentence says which of the two happened. (Example from the tests: 4 of 24 tasks going from 0 to 1 gives an interval just above zero, while the smallest reachable p-value is 0.125.)
6. Detectable effect: when k is at least 6 and the verdict is "no detectable difference", the page says what uniform improvement the rule would detect in 80% of simulated repeats. It is found by simulation under the rule itself: resample the observed per-task differences, remove their mean, add a shift, apply "interval excludes zero and sign-flip p below 0.05" (a single comparison, no Holm), and bisect for the shift detected 80% of the time (`detectableShift` in `stats.ts`, tested). It assumes every task can improve, so it is optimistic when tasks are at the ceiling. It is not given when k is below 6 or when there is no variation. An earlier version printed (1.96 + 0.84) x SE, a normal approximation that the rule does not use; for the then-headline data (on the first task sets) it was wrong and was removed.
7. Secondary metrics (score, cost, duration, tokens, tool calls) and every per-category result are labelled exploratory: effect, interval and task counts, no verdict word. Cost per successful trial is a plain pooled figure with no interval.

**Two interval methods were tried and rejected.** The plan first specified a two-level percentile bootstrap (resample tasks, then redraw trials inside each task). Simulation (24 tasks x 5 repeats, both arms from the same distribution, interval for the paired difference should contain 0 in 95%) gave 99.0% coverage over 300 simulations: too wide, because each task's observed mean already contains run-to-run noise and redrawing trials counts it twice. It was replaced by a plain cluster bootstrap over tasks, which covered 92.8% over 1,000 simulations (93.7% in a 300-simulation run), mean width 0.222 against 0.303. A cluster bootstrap over tasks alone is still a percentile interval from few clusters; its coverage was 92.8% at 24 tasks x 5 repeats and 92.4% at 12 tasks x 5 (1,000 simulations each), that is, the interval excluded the true value of zero in 7.2% and 7.6% of identical-arm datasets, and a verdict decided from the interval alone could print "better" next to a large p-value. A separate AI review session independently reported 6 to 14% wrong verdicts for it; that figure is its report, not a measurement in this repository. The rule above replaced it, and the cluster-bootstrap code was deleted. Measured with the final rule (seeded, 5 repeats per task, both arms identical, [`stats.spec.ts`](../apps/api/src/stats/stats.spec.ts)): wrong verdict 3.8% over 400 datasets at 24 tasks and 1.0% over 400 datasets at 8 tasks; with a true +40 point effect on every task the verdict was `better` in 100% of 300 datasets at 24 tasks and 81.3% of 300 at 8 tasks.

## 6. Reproducibility

Every trial stores its configuration snapshot (including the price table entry used and skill pack hashes), the task set version (a content hash of `tasks.yaml` and every fixture file, `__pycache__` ignored), the Hermes version and the full event trace; the experiment stores its seed and the adapter. Experiments run from frozen copies of fixtures and skill packs. Results are exportable as one JSON file per experiment and imported on first boot when the database is empty (`experiments/`). The mock adapter is deterministic given the seed. Real model runs are not reproducible bit for bit (hosted models change and sample); repeats measure that variation, and results are dated and record the model id.

## 7. Key decisions and the alternative rejected

| decision                                                                | rejected alternative                              | why                                                                                                                      |
| ----------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Drive Hermes as a subprocess with `--format stream-json`                | import its Python classes                         | the stream is the documented automation surface, gives the tool-call trace, and a crash or hang cannot take the API down |
| Fresh `HERMES_HOME` and workspace per trial                             | one shared home                                   | memory and sessions live in the home; sharing it lets trial 1 teach trial 2                                              |
| Per-trial `HERMES_HOME`, binary called directly                         | the image's default entrypoint                    | the entrypoint prints bootstrap text to stdout and seeds 44 skills and a large config (FINDINGS section 2)               |
| Per-slot unix users in one container                                    | a container per trial                             | far simpler to run on a laptop with one command; weaker isolation, stated in LIMITS                                      |
| Task as the unit, paired t-interval plus exact permutation test         | a binomial interval on pooled trials; a bootstrap | pooled trials give false precision; the bootstrap was measured to be too wide, then too narrow                           |
| Verdict only for the primary metric, with Holm and a minimum of 8 tasks | verdicts on every metric and category             | many comparisons produce false positives; small categories have no power                                                 |
| Tasks, skills and fixtures as files, hashed into versions               | tasks in the database through a UI                | reviewed and versioned like code; every run records the exact version                                                    |
| In-process queue backed by the `trials` table, SQLite                   | Redis/BullMQ, Postgres                            | no extra services for a one-command local run; the scale path is stated in LIMITS                                        |
| Deterministic scorers for all stored tasks                              | LLM judge as the default                          | no calibration against human labels exists for the judge                                                                 |
| Mock adapter with the real event shape                                  | no keyless mode                                   | a user can start and watch an experiment without a key; unit tests run without money                                     |
| Cost from tokens and a local price table                                | provider invoices                                 | no invoice access; the table and what it misses are documented in [COSTS.md](COSTS.md)                                   |
| API token injected by the proxy                                         | none, or login                                    | the agent shares the container and could otherwise call the API; accounts are out of scope                               |

## 8. Corrections made after review

Each was found by a separate review or by checking the stored data, and fixed: interval and verdict rule; agent isolation, API token, secret scrubbing, provider-error classification, frozen inputs, fail-closed budget; gateway daemons leaking memory; cost computed with cache tokens counted twice (see [FINDINGS.md](spike/FINDINGS.md) "Correction").
