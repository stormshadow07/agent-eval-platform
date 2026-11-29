# Agent Evals Platform — Implementation Plan

## Status (added 2026-11-25)

This is the original plan, written before implementation. It is kept as written, except for the dated correction notes in section 7.
What was built differs in these places, and [DESIGN.md](DESIGN.md) describes what was built:

- Statistics (section 7): the two-level bootstrap and the 5-task minimum were replaced three times (see the corrections in section 7). The verdict is now a paired t-interval plus the
  exact permutation test with Holm adjustment, at least 8 paired tasks, pass rate only; everything else is exploratory.
- Running a trial (section 5): `--source eval` and `--run-budget` break `hermes chat` in the pinned image and are not used; the timeout starts at the first model
  output with a separate start-up allowance; each concurrency slot is its own unix user; tasks, skills and fixtures are frozen per experiment;
  provider-error classification, an API token and secret scrubbing were added.
- Cost: `tokens.input` includes cache tokens (corrected 2026-11-25, see spike/FINDINGS.md).
- Demo set and experiments (section 10): the first task sets (release notes and small coding tasks) turned out too easy to separate two configurations and were
  replaced on 2026-11-25 by catalog extraction from provider pages: a 40-task pool (`task-sets/catalog-pool`), a pilot that measured difficulty, and the 22-task
  set `task-sets/catalog`. The headline experiment compares no rules against a rulebook skill. Plan, pilot and results: [RESULTS.md](RESULTS.md).
- Milestones M0 to M9 were completed. GLM and a second provider were not built.


Take-home for HighLevel (SDE 3, AI Native Development). Author of the submission: Shivam Krishan Sharma.
This file is the build plan. Read all of it before writing code.

## 1. What we are building and what wins

The assignment: a platform, built on Hermes Agent, that tells you with evidence whether changing an
agent's model, skills, memory or tools made it better, worse or the same. Stack is fixed: NestJS backend,
Vue 3 frontend, TypeScript throughout, runs locally with one command.

Showing two pass rates side by side does
not answer the question, because agents are stochastic: the same configuration run twice gives different
pass rates. The submission wins on three things, in this order:

1. **The verdict is statistically honest.** Every comparison reports a difference, a 95% confidence
   interval and a plain verdict: better, worse, or no detectable difference. "We cannot tell yet" is a
   first-class result, and the UI says how much more data would be needed.
2. **Every result is explainable.** One click from a number to the run behind it: the full trace of tool
   calls, the final answer, and each scorer's reason for passing or failing it.
3. **Runs are isolated and reproducible.** Each trial gets its own fresh Hermes home, so memory, skills
   and sessions cannot leak between trials or configurations. The exact configuration and task version
   are stored with every run.

Scope discipline: build those three well. Do not add auth, multi-user features, a task editor UI, or
distributed workers. They are listed under known limits instead.

## 2. Facts about Hermes Agent

Researched from the Hermes docs and source on 2026-11-24. Items under "Verified" were read in the docs or
source. Items under "Must confirm in Milestone 0" were not confirmed and the design depends on them.

### Verified

- Licence MIT. Install: `curl -fsSL https://hermes-agent.nousresearch.com/install.sh | bash`. Hermes
  supports only Python 3.14; the installer manages it. Do not install it with bare pip or uv.
- Official Docker image `nousresearch/hermes-agent`; inside it `HERMES_HOME` is `/opt/data`.
- `HERMES_HOME` selects the whole config and data home: `config.yaml`, `.env`, `memories/`, `skills/`,
  `state.db`, `logs/`. Hermes's own tests use a temporary `HERMES_HOME`. This is the isolation lever.
- Headless run with a trace:
  `hermes chat -q "<prompt>" --format stream-json` (also `--query-file PATH`). It prints one JSON event
  per line, each with a `timestamp` in ms:
  - `system` (subtype `init`; `model`, `session_id`)
  - `text`
  - `tool_use` (`name`, `input`)
  - `tool_result` (`name`, `output` capped at 5000 chars, `duration_ms`, `is_error`)
  - `result` (`session_id`, `exit_code`, `text`, `tokens{input,output,total,cache_read,cache_write}`,
    `duration_ms`, `error`). This record is the completion signal.
    Exit codes: 0 completed, 1 failed/partial/budget, 130 interrupted.
- Flags on `hermes chat`: `-m/--model`, `--provider`, `-t/--toolsets <csv>`, `-s/--skills <names>`,
  `--max-turns N`, `--yolo`, `--ignore-rules`, `--ignore-user-config`, `--source <tag>`.
  Global `--in <dir>` sets the working directory. There is no flag to choose a session id.
- Alternative headless run: `hermes -z "<prompt>" --usage-file <path>` prints only the final text and
  writes a usage JSON including `estimated_cost_usd`, token counts and `api_calls`. It gives no trace.
- `config.yaml` keys: `model.provider`, `model.default`, `model.base_url`; `agent.max_turns`,
  `agent.disabled_toolsets`; `memory.memory_enabled`, `memory.user_profile_enabled`;
  `approvals.mode` (`off` equals `--yolo`); `approvals.single_query_mode` defaults to `deny`, which
  would block tool approvals in `chat -q` runs unless approvals are turned off; `terminal.backend`.
- Memory: `memories/MEMORY.md` (2,200 chars) and `memories/USER.md` (1,375 chars) under the home. They
  are read once at session start and frozen into the system prompt. A write made during a session shows
  up only in the next session.
- Skills: `skills/<category>/<skill-name>/SKILL.md` under the home, with frontmatter `name`,
  `description`, `version`. The system prompt carries a skill index; the agent loads a skill's body on
  demand with the `skill_view` tool. Bundled skills are copied into the home; a `.no-bundled-skills`
  marker in the home opts out.
- Provider keys go in `<home>/.env` or the process environment, for example `OPENROUTER_API_KEY`.
- Sessions are stored in `<home>/state.db`; `hermes sessions export <file> --session-id <id>` exports
  one as JSONL.
- Env `HERMES_WRITE_SAFE_ROOT` hard-blocks file writes outside the listed paths.
- The docs warn against two agents sharing one home concurrently.

### Must confirm in Milestone 0

- That `--format stream-json` works together with `HERMES_HOME`, `--in`, `-t`, `--max-turns`.
- Whether `-t` replaces the default toolsets or adds to them. The design needs "exactly these toolsets".
  If `-t` adds, use `agent.disabled_toolsets` in the generated config instead.
- The default for max turns: one page says unlimited, another says 500. Always set it explicitly.
- That a skill folder copied into `<home>/skills/` is picked up, and that the opt-out marker really
  leaves a home with no bundled skills.
- That `memory.memory_enabled: false` plus `memory.user_profile_enabled: false` removes memory entirely.
- Whether the official image runs a one-shot (`docker run ... chat -q ...`). The image does have an
  arm64 build (checked 2026-11-24; the dev machine is an M1 with 8 GB given to Docker).
- The real token count of Hermes's base system prompt, which drives the cost estimate.
- The exact toolset names (docs list `terminal`, `file`, `web`, `skills`, `memory`, `todo`,
  `code_execution`, `session_search`, `delegation` and others).

### Milestone 0 results so far (keyless half, 2026-11-24)

Evidence is in `spike/FINDINGS.md`. These override anything above that conflicts.

- Pin `nousresearch/hermes-agent@sha256:ef0650d523ee1b5ab32c779acabc446d9936869a9932591553688a62bcf0c42f`
  (Hermes v0.23.4, Python 3.14.9, arm64, 3.02 GB). `latest` moves.
- The image's default entrypoint prints bootstrap lines to stdout and seeds 44 skills and a large
  config into the home. Both would corrupt a trial. Always invoke the `hermes` binary directly
  (`--init --entrypoint hermes` under `docker run`; in our API image, call the binary, never the
  image's entrypoint script). Then stdout is clean and an empty home stays empty.
- Starting Hermes takes about 8 seconds per run. Budget for it in timeouts and estimates.
- Use the flags on `chat`, not the global ones: `chat -m`, `chat --provider`, `chat -t`,
  `chat --max-turns`, `chat --format`, `chat --query-file`, `chat --source`. `--in` is global.
- `-t` replaces the default toolsets, so it is the allow-list. `terminal` also brings in
  `tool_call`, `tool_describe` and `tool_search`.
- The real default for max turns is unlimited. Always pass `--max-turns`. `--run-budget SECONDS`
  caps wall-clock time and should be set as a second guard under our own timeout.
- `approvals.mode` defaults to `smart` and `single_query_mode` to `deny`. Write
  `approvals.mode: off` in every generated config. Whether that alone is enough is a keyed check.
- The `.no-bundled-skills` marker still leaves one skill. It is not needed: with the direct binary
  call nothing is seeded. Do not write the marker.
- Both memory flags false removes the memory text and the `memory` tool (checked offline).
- Without credentials a run exits 1 and emits `init` then `result` with zero tokens and an `error`
  starting "No Anthropic credentials found". Classify exit 1 with zero tokens as an infrastructure
  error. A bad flag combination exits 2.
- stream-json: `tool_use` and `tool_result` carry an optional `tool_call_id` (use it to pair them);
  `error`, `replay_gap` and `input` are optional. Session ids look like `local-<64 hex>`.
- `hermes prompt-size --json` reports the prompt size offline. Use it for the cost estimate.
- Model id listed in source for the `anthropic` provider: `claude-haiku-4-5` (not yet run live).

### Milestone 0 results, keyed half (2026-11-24, `claude-haiku-4-5`)

All eight keyed checks ran. Evidence is in `spike/FINDINGS.md` and `docs/spike/sample-run.jsonl`.

- A real tool-using run works and produces the documented events. `text` events are streaming
  deltas; `result.text` is the final answer. `system/init` has empty `model` and `session_id`; the
  session id is on stderr as `session_id: local-<hex>`.
- The image sets `HERMES_WRITE_SAFE_ROOT` to the home, so a write to the workspace is denied unless
  the runner sets `HERMES_WRITE_SAFE_ROOT=<workspace>`. Section 5 already requires this; it is mandatory.
- Always pass `-t`. A run with default toolsets fails in the container with a gateway start error.
  AgentConfig must require a non-empty toolset list.
- `--max-turns` is honoured. Exhaustion exits 1 with tokens above zero. Auth and gateway failures
  exit 1 with zero tokens. Rule: zero tokens means infrastructure error; above zero means the agent
  ran and is scored.
- Memory and skills both produce a clear, observable effect. Seeded `USER.md` changed the answer
  format; with both memory flags false it did not. With the skill installed the agent called
  `skill_view` and produced the exact format; without it the agent asked for clarification.
  Skill configurations must include the `skills` toolset.
- Hermes may append a verifier warning to `result.text`. Answer scorers must tolerate trailing text.
- Five containers with separate homes ran concurrently without interference. A run takes about
  30 s alone and 40 to 48 s under that load on the dev machine.
- Measured tokens: about 3,900 input for a no-tool answer with `terminal,file`; 12,000 to 20,000
  input for a short tool task. At assumed Haiku 4.5 prices ($1 and $5 per million, to be checked)
  that is about $0.004 to $0.02 per trial, so a 240-trial experiment is on the order of $3 to $5.
- The image runs Hermes as root. The API image must create an unprivileged user for it.

Milestone 0 is complete. Not investigated: why default toolsets fail in the container.

## 3. Architecture

```
Vue 3 SPA  ──HTTP/SSE──►  NestJS API ──► SQLite (TypeORM)
                             │
                             ├─ Runner (in-process queue, bounded concurrency)
                             │     └─ AgentAdapter
                             │           ├─ HermesAdapter  → spawns `hermes chat -q … --format stream-json`
                             │           │                    with a fresh HERMES_HOME + workspace per trial
                             │           └─ MockAdapter    → deterministic fake agent (tests, keyless demo)
                             ├─ Scoring (pluggable scorers, each returns score + reason)
                             └─ Stats (pure TypeScript, seeded, unit-tested)
```

### Decisions and the reason for each

| Decision                                                                    | Reason                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drive Hermes as a subprocess with stream-json                               | It is the documented automation surface, it gives the tool-call trace needed for run inspection, and a crash or hang in the agent cannot take down the API. Importing the Python class would tie us to Hermes internals and Python 3.14. |
| Fresh `HERMES_HOME` and workspace per trial                                 | Memory and sessions persist in the home. Sharing one would let trial 1 teach trial 2, which silently corrupts every comparison.                                                                                                          |
| `AgentAdapter` interface with a mock                                        | Tests run without an API key or money, people can see the platform work without a key, and it shows the platform is not welded to one harness.                                                                                        |
| SQLite through TypeORM                                                      | "Runs locally with a single command" with no database container. TypeORM is the conventional NestJS choice. Postgres is a config change later.                                                                                           |
| In-process queue backed by the trials table                                 | No Redis needed locally. Trials are rows with a status, so a restart resumes them. BullMQ is the documented scale path.                                                                                                                  |
| Tasks and skills as files in the repo, synced to the DB with a content hash | Task sets are reviewed and versioned like code, and every run records the exact task version it used.                                                                                                                                    |
| Statistics in our own TypeScript module                                     | The verdict is the product. It must be readable, seeded and tested, not hidden in a library call.                                                                                                                                        |
| Everything in Docker Compose                                                | One command, and the agent's terminal tool runs inside a container instead of on the reviewer's machine.                                                                                                                                 |

### Repository layout

```
apps/api/           NestJS
apps/web/           Vue 3 + Vite + Pinia + Vue Router + Tailwind
packages/shared/    Types and zod schemas used by both apps
task-sets/demo/     tasks.yaml + fixtures/
skills/             Skill packs that configurations can install
experiments/        Committed export of the real experiment (JSON)
docs/               DESIGN.md, LIMITS.md, COSTS.md, RESULTS.md
docker-compose.yml  Makefile  README.md  .env.example
```

npm workspaces, Node 20, strict TypeScript, ESLint and Prettier.

## 4. Data model

- **TaskSet**: `id`, `name`, `version` (content hash), `description`.
- **Task**: `id`, `taskSetId`, `key`, `category`, `steps[]` (each step is one prompt run as its own
  Hermes session in the same home; most tasks have one step), `workspaceFixture` (folder copied into
  the trial workspace), `scorers[]`, `passThreshold` (default 1.0), `timeoutSec`, `maxTurns`.
- **AgentConfig**: `id`, `name`, `hash`, `model`, `provider`, `toolsets[]`, `skills[]` (pack names),
  `memory { enabled, seedMemoryMd?, seedUserMd? }`, `maxTurns`. Immutable: an edit creates a new row.
- **Experiment**: `id`, `name`, `taskSetId`, `taskSetVersion`, `baselineConfigId`, `configIds[]`,
  `repeats`, `concurrency`, `budgetUsd`, `seed`, `status`, timestamps.
- **Trial**: `id`, `experimentId`, `taskId`, `configId`, `repeatIndex`, `status`
  (`pending | running | scored | infra_error | cancelled`), `attempt`, `score`, `passed`,
  `finalText`, `tokensIn`, `tokensOut`, `costUsd`, `durationMs`, `toolCallCount`, `apiTurns`,
  `exitCode`, `errorKind`, `configSnapshot`, `hermesVersion`, timestamps.
- **TrialEvent**: `trialId`, `seq`, `stepIndex`, `ts`, `type`, `payload`. The parsed stream-json.
- **ScoreResult**: `trialId`, `scorerType`, `score`, `passed`, `reason`, `details`.

## 5. Running a trial

For each trial the runner:

1. Creates `data/trials/<trialId>/home` and `data/trials/<trialId>/workspace`.
2. Writes `home/config.yaml` from the AgentConfig: model, provider, `agent.max_turns`, memory flags,
   `approvals.mode: off`, `terminal.backend: local`. The home starts empty, so no bundled skills load.
3. Copies each selected skill pack from `skills/` into `home/skills/`. If memory is enabled and seeds
   are given, writes `home/memories/MEMORY.md` and `USER.md`.
4. Copies the task's fixture into the workspace.
5. For each step, spawns
   `hermes --in <workspace> chat --query-file <file> --format stream-json -m <model> --provider <p> -t <toolsets> --max-turns <n> --source eval`
   with env `HERMES_HOME=<home>`, the provider key, and `HERMES_WRITE_SAFE_ROOT=<workspace>`.
   Prompts go through a file, never through shell interpolation.
6. Reads stdout line by line, stores every event, and pushes it to the UI over SSE. Stores stderr.
7. Enforces the task timeout by killing the process group.
8. Runs the scorers against the final text, the workspace and the event list. Stores each result.
9. Computes cost from tokens and a per-model price table in config. Records the Hermes version.

Failure handling, which matters for the statistics:

- An **infrastructure error** is a provider 429 or 5xx, a spawn failure, or a timeout with no model
  output. It is retried up to twice with backoff. If it still fails the trial is `infra_error` and is
  **excluded** from scores and shown in a visible count. It is never counted as an agent failure.
- An **agent failure** is the agent finishing with a wrong answer, running out of turns, or timing out
  after producing output. It is scored 0.
- Before launch the API estimates cost from past trials and refuses to start past `budgetUsd` without
  confirmation. During a run, exceeding the budget pauses the experiment.
- On boot, trials left `running` are reset to `pending`.

Safety: in Compose the agent runs as an unprivileged user that can write only to the trial directory.
The SQLite file and the source tree are not writable by that user.

## 6. Scoring

A scorer takes the trial context and returns `{ score: 0..1, passed, reason, details }`. The reason is
required, because it is what the run page shows.

| Scorer                       | Checks                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------------- |
| `exact`, `contains`, `regex` | The final answer, with optional normalisation (case, whitespace, numbers)                         |
| `json_match`                 | The final answer parses as JSON and named fields equal expected values                            |
| `file`                       | A workspace file exists, equals, contains, or matches a regex                                     |
| `command`                    | Runs a check command in the workspace; exit code 0 passes. This is how code tasks are graded      |
| `trajectory`                 | The trace: a tool was or was not called, a skill was loaded, tool calls under a limit             |
| `llm_judge`                  | A fixed judge model at temperature 0 grades against a rubric and returns score and reason as JSON |

A task combines scorers with weights. The task passes when the weighted score reaches `passThreshold`.
Prefer deterministic scorers. Use `llm_judge` only where no deterministic check exists, pin the judge
model, and store its full prompt and reply. Document in LIMITS.md that the judge is itself a model and
is not calibrated against human labels in this submission.

## 7. Statistics

Implement in `apps/api/src/stats/` as pure functions with a seeded PRNG (mulberry32). No I/O.

Definitions. For task `t` and configuration `c`, `m(t,c)` is the mean score over that pair's scored
trials. The pass-rate metric uses `passed` (0 or 1) in place of score.

- **Configuration summary**: the mean of `m(t,c)` over tasks. Its 95% interval comes from a bootstrap
  that resamples tasks with replacement and, inside each drawn task, resamples its trials. Use 10,000
  resamples and the percentile method. Resampling tasks first matters: trials of the same task are
  correlated, and treating all trials as independent would make the interval falsely narrow.
- **Comparison of B against baseline A**: `d(t) = m(t,B) − m(t,A)` for tasks present in both. The
  effect is the mean of `d(t)`. Its interval comes from the same two-level bootstrap applied to pairs.
  The comparison is paired by task because both configurations see the same tasks, which removes
  task-difficulty noise.
- **p-value**: a sign-flip permutation test on `d(t)`. Exact enumeration when there are 20 tasks or
  fewer, otherwise 10,000 random flips. Two-sided.
- **Verdict**: `better` if the interval is entirely above zero, `worse` if entirely below, otherwise
  `no detectable difference`. In the last case show the half-width of the interval as "differences
  smaller than about X points cannot be detected with this sample".
- **More than two configurations**: each is compared with the baseline and p-values get a Holm
  correction. Pass rate is the primary metric. Others are labelled secondary.
- **Secondary metrics**, same method: cost per trial, duration, tokens, tool calls, and cost per
  successful trial.
- **Per task**: pass fraction per configuration, a flag for flaky tasks (fraction strictly between 0
  and 1), and lists of tasks that regressed and improved.
- Refuse to give a verdict with fewer than 5 paired tasks; show "not enough data".

Unit tests (required): identical data gives an effect of 0 and an interval containing 0; all-pass
against all-fail gives effect 1 and verdict `better`; an exact permutation p-value matches a
hand-computed case with 4 tasks; the same seed gives identical intervals; a task missing from one
configuration is dropped from the pairing and counted; infra-error trials are excluded.

### Correction after Milestone 6 (2026-11-24)

The interval method above ("resample tasks, then resample trials inside each drawn task") is replaced.
Simulation in M6 showed it covers the true value about 99% of the time against a nominal 95%, because it
counts run-to-run noise twice: each task's observed mean already contains that noise, and redrawing
trials adds it again. The method is now a plain cluster bootstrap: resample tasks with replacement and
use each drawn task's observed per-configuration mean as is. In the same simulation that covered about
94%, with intervals roughly a quarter narrower. State both measured figures in DESIGN.md and LIMITS.md,
including that 94% is slightly under nominal with 24 tasks. Everything else in this section stands.


### Second correction after review (2026-11-24): the verdict rule

The percentile bootstrap, even as a cluster bootstrap over tasks, is too narrow with few tasks. A separate review measured, with two
truly identical arms, a wrong "better" or "worse" in 6 to 8% of runs at 24 tasks and 13 to 14% at 5 or 6 tasks, and the page could
print "better" next to p = 0.12. This replaces the interval and verdict rules above:

1. The unit stays the per-task difference d(t). The interval for the paired mean effect is the paired t-interval,
   mean(d) +/- t(0.975, n-1) x sd(d) / sqrt(n), with the t quantile computed numerically. Per-configuration summaries use the same
   t-interval on the per-task means, clipped to the metric's range.
2. The p-value is the exact sign-flip test (Monte Carlo above 20 tasks), unchanged.
3. Verdict, primary metric (pass rate) only: `better` or `worse` only when the Holm-adjusted p-value (across the comparisons against
   the baseline in the experiment) is below 0.05 AND the t-interval excludes zero; otherwise `no detectable difference`.
4. At least 8 paired tasks are needed (was 5); below that the answer is `not enough data`.
5. Secondary metrics and every per-category breakdown are exploratory: effect, interval and task counts, no verdict word. Cost per
   successful trial is a plain figure per configuration, with no interval and no p-value.
6. "Differences smaller than X cannot be detected" is replaced by the minimum detectable effect at 80% power,
   (1.96 + 0.84) x SE of the paired mean, worded "this sample would detect a true difference of about X 80% of the time".
   (Superseded again on 2026-11-25: that figure comes from a normal approximation that the verdict rule does not use, and is false when few
   tasks differ. See the third correction below and DESIGN.md section 5.)
7. The cluster bootstrap is removed. Measured rates of a wrong verdict with identical arms are in the README.

### Third correction after review (2026-11-25): what a verdict needs

- The exact sign-flip test can only reach a p-value of 2 / 2^k when k paired tasks have a non-zero difference. With k below 6 the smallest
  reachable p is above 0.05, so no verdict is possible whatever the effect; the response reports k and that smallest p, and the
  sentence says so. No detectable-effect figure is printed in that case.
- When the interval excludes zero but the exact test does not reject (or the reverse), the verdict word is `inconclusive`.
- Otherwise the detectable effect is found by simulation under the actual rule, not by 2.8 x SE (DESIGN.md section 5).
- No interval is shown below 8 tasks anywhere, and a difference of proportions is clipped to [-100, +100] points.

## 8. API

```
GET  /api/task-sets            GET /api/task-sets/:id        POST /api/task-sets/sync
GET  /api/configs              POST /api/configs             GET /api/configs/:id
GET  /api/experiments          POST /api/experiments         GET /api/experiments/:id
POST /api/experiments/:id/start | /cancel | /resume
GET  /api/experiments/:id/estimate
GET  /api/experiments/:id/comparison?baseline=&metric=
GET  /api/experiments/:id/trials?taskId=&configId=&status=
GET  /api/experiments/:id/stream          (SSE: progress and trial status)
GET  /api/experiments/:id/export          POST /api/experiments/import
GET  /api/trials/:id                      (trial, events, score results, config snapshot)
GET  /api/health                          (includes Hermes version and whether a provider key is set)
```

Validate every body with DTOs. Return a consistent error shape. Generate OpenAPI with `@nestjs/swagger`.

## 9. Frontend

Five screens. Keep the visual design plain and legible.

1. **Experiments list**: name, status, progress, headline verdict.
2. **New experiment**: pick a task set, a baseline and one or more other configurations, repeats,
   concurrency, budget. Shows the cost estimate before start.
3. **Experiment detail**, the main screen:
   - A verdict sentence at the top, for example "B is better than A: pass rate +18 points
     (95% CI +6 to +31, p = 0.01), 24 tasks × 5 repeats."
   - A forest plot (hand-drawn SVG): one row per metric, a dot for the effect, a bar for the interval,
     a vertical line at zero.
   - A summary table per configuration: pass rate with interval, mean cost, mean duration, tool calls.
   - A task × configuration grid. Each cell shows passes over repeats, coloured by fraction. Regressed
     and improved tasks are marked. Clicking a cell lists its trials.
   - Counts of infra errors and excluded trials, always visible.
   - Live progress while running.
4. **Run detail**: verdict and score at the top, then each scorer with its reason, then a timeline of
   events (prompt, text, tool call with input, tool result with output and duration, final answer),
   then the configuration snapshot, tokens, cost, duration and raw stderr. A "compare" control opens
   the same task and repeat under the other configuration side by side.
5. **Configurations and task sets**: list and view; create a configuration from a form.

## 10. Demo task set and the real experiment

About 24 tasks in `task-sets/demo/`, built so that each lever has tasks it should move and tasks it
should not. Tasks that should not move are the control: if they move, something is wrong with the setup.

| Category                          | Count | Example                                                                                                                | Lever it tests                       |
| --------------------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Procedure known only from a skill | 6     | "Generate a release note for these commits in Acme format" where the format lives only in the `acme-conventions` skill | Skills                               |
| Preference known only from memory | 5     | "Convert this report's dates and units to my usual format" with the preference seeded in `USER.md`                     | Memory                               |
| Memory written by the agent       | 2     | Two steps: step 1 states a fact and asks the agent to remember it, step 2 in a new session asks for it                 | Memory, end to end                   |
| File and terminal work            | 6     | Fix a failing test in a small fixture project; graded by running the tests                                             | Tools, model                         |
| Reasoning and extraction          | 5     | Extract fields from a messy document into JSON                                                                         | Model; control for skills and memory |

Write the tasks so a deterministic scorer grades them wherever possible.

**Headline experiment for the deliverable**: same model in both arms.

- A, `baseline`: toolsets `terminal,file`, no skills, memory off.
- B, `skills+memory`: same, plus the `acme-conventions` skill pack and memory on with seeds.
- 5 repeats. Report overall and per category. The expected and honest result is a clear gain on the
  skill and memory categories and no detectable difference on the controls.

If budget allows, a second experiment compares two models with everything else fixed.
Commit the export to `experiments/` and write it up in `docs/RESULTS.md` with real numbers only.
On first boot the app imports that export, so a user sees real results before running anything.

Model choice (decided 2026-11-24): use Anthropic Claude through Hermes's `anthropic` provider for now,
with the key in `ANTHROPIC_API_KEY`. Use the lowest-cost current Claude model (Haiku class) for the
headline experiment and confirm the exact model id against the provider in Milestone 0. GLM will be
added later as a second provider (`GLM_API_KEY`), which also gives a natural model-versus-model
experiment. Nothing in the code may assume one provider: model and provider are plain fields on
AgentConfig and the price table is keyed by model id.

## 11. Single command and environments

- `docker compose up --build` starts the API (with Hermes installed in its image) and the web app.
  `.env.example` documents `OPENROUTER_API_KEY` (or another provider key) and the default model.
- Without a key the app still starts: imported results are browsable and experiments can run with the
  mock adapter. The UI states clearly when it is in mock mode.
- `make dev` runs both apps on the host for development against a locally installed `hermes`
  (`HERMES_BIN` overrides the path).
- If Milestone 0 shows Hermes cannot be built into the image reliably within half a day, fall back to
  host mode as the single command and record the reason in DESIGN.md.

## 12. Milestones

Do them in order. Each ends with something runnable and committed. Do not start a milestone before the
previous one meets its acceptance check.

**M0. Hermes spike (half a day, no product code).** Use the official Docker image
`nousresearch/hermes-agent`, pinned by digest. Do not run the Hermes install script on the host. Do
the checks that need no model first (flags, config keys, skill pickup, toolset names, one-shot in a
container), then the model-backed checks once `ANTHROPIC_API_KEY` is in `.env`. By hand, run one tool-using prompt
with a temporary `HERMES_HOME` and capture the stream-json output to `docs/spike/`. Resolve every item
in "Must confirm in Milestone 0" and write the answers into `spike/FINDINGS.md`. Update this plan
where reality differs.
_Accept_: a saved real event log, and written answers to every open item.

**M1. Skeleton.** Workspaces, NestJS app, Vue app, shared package, TypeORM with migrations, lint,
test runner, Compose file, health endpoint, CI workflow running lint and tests.
_Accept_: `docker compose up --build` serves the web app, which shows API health.

**M2. Domain and task loading.** Entities, zod schema for `tasks.yaml`, sync with content hash,
configuration CRUD, experiment creation that expands into pending trials.
_Accept_: syncing the demo set and creating an experiment yields tasks × configs × repeats trial rows.

**M3. Runner with the mock adapter.** Queue, concurrency, status transitions, retries, timeout,
resume on boot, SSE progress, event storage.
_Accept_: an experiment on the mock adapter runs to completion; killing the API mid-run and
restarting finishes it; tests cover retry and timeout.

**M4. Hermes adapter.** Home and workspace builder, spawn, stream parsing, error classification,
cost calculation, budget guard.
_Accept_: one real task runs end to end and its events match the M0 log shape; a parser test replays
the saved M0 log.

**M5. Scoring.** All scorers, weighted combination, reasons.
_Accept_: unit tests per scorer, including a failing case with a readable reason.

**M6. Statistics.** Section 7 in full, with the listed unit tests, and the comparison endpoint.
_Accept_: tests pass; the endpoint returns effect, interval, p-value and verdict on mock data.

**M7. Frontend.** The five screens.
_Accept_: from the experiment page a user reaches the failing run for a task in two clicks and can
read why it failed.

**M8. Demo set, skill pack, real experiment.** Write the tasks and fixtures, run the headline
experiment, export and commit it, seed-import on first boot.
_Accept_: a clean clone shows the real results after one command.

**M9. Documents and video.** README (quick start, how to add a task, how to add a configuration),
`DESIGN.md`, `LIMITS.md`, `COSTS.md` (measured tokens and cost per trial from M8, cost of the headline
experiment, a formula for other sizes), `RESULTS.md`, assumptions section, and a short "how this was
built" note. A 5 to 8 minute video script: the problem, create
an experiment, watch it run, read the verdict, open a failed run, show a no-difference result.
_Accept_: every numbered deliverable in the assignment maps to a file.

Deadline: submit by 29 November 2026. Aim to finish M8 by the 27th so the 28th is documents and video.
Rough schedule against a 5-day limit: day 1 M0 to M2, day 2 M3 and M4, day 3 M5 and M6, day 4 M7 and
M8, day 5 M9 and buffer. If time runs short, cut in this order: second experiment, `llm_judge`,
multi-step memory tasks, side-by-side run compare. Never cut the statistics, run inspection or isolation.

## 13. Known limits to document

- The LLM judge is not calibrated against human labels.
- Repeats measure run-to-run variance but a 24-task set is small; the interval says so.
- Hosted model versions drift, so results are dated and the model id is recorded.
- One process, one machine. Scale path: BullMQ and Redis for the queue, Postgres, one container per trial.
- The agent's terminal runs inside the API container as an unprivileged user, which is weaker than a
  per-trial container.
- Tool outputs in the trace are capped at 5,000 characters by Hermes.
- Cost uses a local price table, not provider invoices.
- No authentication or multi-tenancy.
- Tasks are authored as files; there is no task editor.

## 14. Implementation rules

- Never invent a result, a price or a Hermes behaviour. If something was not measured, say so.
- Never hide a failed or errored trial from the counts.
- If Hermes behaves differently from section 2, stop, record it in `spike/FINDINGS.md`, and
  adjust the plan before continuing.
- Keep secrets out of the repository, the database and the logs.
- Commit small, with messages that say what changed.
