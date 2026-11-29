# Agent Evals Platform

This platform tells you whether changing an agent's model, skills, memory or tools made it better, worse or no different, and says how sure it is. It runs each task several times per configuration in an isolated Hermes Agent home, scores the runs with deterministic checks, and compares configurations task by task with a confidence interval and an exact permutation test. "No detectable difference", "inconclusive" and "no verdict is possible with this sample" are normal answers, each with its reason. NestJS API, Vue 3 web app, TypeScript throughout, one Docker Compose command.

```
docker compose up --build        # then open http://localhost:8080
```

**What you see after it starts (no API key needed).** The home screen shows seven imported experiments in three groups (Results, How I got there, Try it yourself), loaded from [`experiments/`](experiments/) on first boot. The sample problem is catalog extraction: the agent reads one scraped page of a (fictional) class-and-activity provider and returns ages, prices, schedules, the program list or the provider's contact details as JSON, which is compared with a gold answer.

| experiment (as named on the home screen)                     | adapter   | what it is                                                                                                                                                                                                   |
| ------------------------------------------------------------ | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Experiment 2: Main result, no rulebook vs rulebook skill** | real runs | 220 trials: giving the agent an extraction rulebook as a skill raises fully correct answers from 44.5% to 86.4% on 22 tasks selected by a pilot: **better, +41.8 points (95% CI +23.3 to +60.4, p < 0.001)** |
| Experiment 1: Sanity check, the same setup against itself    | real runs | 220 trials, two identical configurations: 84.5% and 87.3%, only 4 of 22 tasks differ, so **no verdict is possible**                                                                                          |
| Experiment 3: Follow-up, rules in memory and an older model  | real runs | 330 trials: rules in memory 97.3% against 82.7%, **no detectable difference** (+14.5 points, CI -0.5 to +29.6); the older model is **worse** (-33.6 points) and it opened the skill in only 4 of 110 trials  |
| Earlier run: Pilot on all 40 tasks                           | real runs | 240 trials, used to measure task difficulty and choose the 22 tasks before the experiments                                                                                                                   |
| Earlier run: First attempt (two experiments, replaced)       | real runs | 440 trials: they exposed a defect in the prompts (output format was only in the rulebook), which was fixed before the runs above. Kept for the record                                                        |
| Demo: simulated agent                                        | **mock**  | 160 simulated trials, no model called; here so you can start your own mock experiment without a key                                                                                                          |

Open an experiment to see the verdict sentence, a forest plot, the task by configuration grid and the pass rate per task category; click a grid cell, then a repeat, to read one run's scorer reasons and full event trace. The plan, the pilot, the defect and the results, in the order they happened: [docs/RESULTS.md](docs/RESULTS.md).

**Run a real experiment.** Put `ANTHROPIC_API_KEY=...` in a `.env` file next to `docker-compose.yml` (Compose reads it; the stack starts without it), run `docker compose up --build`, then in the UI choose "New experiment", pick the adapter `hermes`, and press Start on the draft page, which shows a cost estimate first. Real runs cost money: the budget guard refuses to start above the budget without confirmation and pauses a running experiment when it is reached. Costs are in [docs/COSTS.md](docs/COSTS.md).

## Deliverables

| #   | deliverable                                                    | where                                                                                                                             |
| --- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Production-grade source code in a Git repository with a README | this repository: `apps/api`, `apps/web`, `packages/shared`, `docker-compose.yml`; this README                                     |
| 2   | A design document covering the architecture and key decisions  | [docs/DESIGN.md](docs/DESIGN.md) (original plan: [docs/PLAN.md](docs/PLAN.md))                                                    |
| 3   | The known limits of the system                                 | [docs/LIMITS.md](docs/LIMITS.md)                                                                                                  |
| 4   | Approximate costs of running the system                        | [docs/COSTS.md](docs/COSTS.md)                                                                                                    |
| 5   | Results of one real experiment comparing two configurations    | [docs/RESULTS.md](docs/RESULTS.md) (experiment 2: no rulebook against a rulebook skill; stored in [`experiments/`](experiments/)) |

Also: [docs/spike/FINDINGS.md](docs/spike/FINDINGS.md) records how Hermes behaves, measured, not from its documentation.

### What the assignment asks the system to do, and where each point is implemented

| The assignment says                                                                               | Where                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build it on top of Hermes Agent                                                                   | `apps/api/src/runner/hermes.adapter.ts`, `hermes-home.ts`, `stream-parser.ts`: Hermes is driven as a subprocess with a full tool-call trace                                |
| Define a set of tasks, and how each task is scored                                                | `task-sets/` (YAML, versioned by content hash), `apps/api/src/tasksets`, `apps/api/src/scoring` (eight scorer types, a reason for every result)                            |
| Define agent configurations to compare, such as model, skills, memory and tools                   | `agentConfigInputSchema` in `packages/shared/src/schemas.ts`; `apps/api/src/configs`; UI page "Configurations and task sets"                                               |
| Run the tasks under each configuration                                                            | `ExperimentsService.create` (tasks x configurations x repeats), `apps/api/src/runner`: a fresh Hermes home per trial, per-slot unix users, frozen fixtures and skill packs |
| Show whether one configuration is better than another, and how confident we can be in that result | `apps/api/src/stats`, the comparison endpoint, the experiment page: difference, interval, exact p-value, and "no detectable difference" as a result                        |
| Let a user inspect an individual run to understand why it passed or failed                        | experiment page grid, run page (`TrialPanel.vue`), `GET /api/trials/:id`                                                                                                   |
| NestJS backend, Vue 3 frontend, TypeScript throughout; runs locally with a single command         | `docker compose up --build` (`make dev` for development)                                                                                                                   |
| Includes a sample task set that demonstrates the platform                                         | `task-sets/catalog` (the 22 tasks of the experiments), `task-sets/catalog-pool` (the 40 they were chosen from), and `task-sets/demo` for the mock adapter                  |
| Document any assumptions you make                                                                 | "Assumptions" below                                                                                                                                                        |

## Develop

```
npm ci
npm run lint        # eslint + prettier --check
npm test            # jest (api), 207 passed and 1 skipped at the time of writing; the skipped test reads /proc and runs on Linux only
npm run build       # shared, api, web
make dev            # both apps on the host, mock adapter, no Docker: API :3000, web :5173 (no API token, no per-slot users)
```

Node 20 and npm 11. CI (`.github/workflows/ci.yml`) runs the same lint, test and build.
The Docker images bake in `task-sets/`, `skills/` and `experiments/` (so they can be made root-only), so changes to them need `docker compose up --build`. `make dev` reads them live.

## How to add a task

Add an entry to `task-sets/<set>/tasks.yaml` (a directory name is the set's key; the format is the zod schema `taskSchema` in [`packages/shared/src/schemas.ts`](packages/shared/src/schemas.ts)):

```yaml
- key: prices-example-day-camp # unique in the set
  category: prices # free text; the UI groups by it
  workspaceFixture: fixtures/prices-example-day-camp # optional: folder copied into the trial workspace (here: page.html)
  checkFiles: [] # optional: fixture files restored before command scorers run
  steps: # each step is one Hermes session in the same home
    - prompt: 'The file page.html is a scraped provider page. Find the price of the program "Day Camp". Reply with a JSON object of the form {"amount": number|null, "unit": string|null}. Reply with the JSON object only.'
  scorers: # weighted; the task passes at passThreshold (default 1.0)
    - { type: json_match, expected: { amount: 55, unit: day } }
  timeoutSec: 150
  maxTurns: 10
```

Then re-read the sets (`POST /api/task-sets/sync` or the button on the "Configurations and task sets" page). A changed file becomes a new version (content hash of the YAML and all files in the set); old versions stay, and every experiment records the version it used. The experiment set is [`task-sets/catalog`](task-sets/catalog/tasks.yaml), generated from the pool; the 40-task pool is [`task-sets/catalog-pool`](task-sets/catalog-pool/tasks.yaml) (labels in `LABELING.md`; check it with `npm run check:tasks -w @evals/api -- catalog-pool`, which needs a reference answer under `reference-solutions/catalog-pool/<task>/answer.json`); the mock demo set is `task-sets/demo`.

## How to add a scorer

1. Add the spec to `scorerSpecSchema` in `packages/shared/src/schemas.ts` (and the name to `SCORER_TYPES` in `constants.ts`).
2. Implement `Scorer` (`type`, `score(spec, ctx)` returning `{score, passed, reason}`; the reason is required, it is what the run page shows) in `apps/api/src/scoring/scorers/`.
3. Register it in `buildScoringService` in `apps/api/src/scoring/scoring.module.ts`.
4. Add tests, including a failing case with a readable reason, to `apps/api/src/scoring/scorers.spec.ts`.

Throw `InfraScoringError` only for failures that say nothing about the agent; the trial is then an infrastructure error and is excluded.

## How to add a configuration

In the UI ("Configurations and task sets") or `POST /api/configs`: `name`, `model`, `provider`, `toolsets` (at least one; Hermes fails without `-t`), `skills` (pack names under `skills/<name>/SKILL.md`; needs the `skills` toolset), `memory` (`enabled`, optional `seedUserMd`, `seedMemoryMd`), `maxTurns`, and `label`. Configurations are immutable and content-addressed: identical settings return the existing one, and `label` is part of the identity, which is how an A/A experiment gets two arms. A new model needs a price in [`apps/api/src/pricing.ts`](apps/api/src/pricing.ts); without one, a Hermes experiment refuses to start.

## Assumptions

1. Trials of the same task are correlated, so the task, not the trial, is the unit of analysis; the 22 tasks are treated as a sample from tasks of this kind.
2. A task result is pass or fail from a deterministic check; an LLM judge exists but is not used in any stored experiment.
3. Hermes Agent v0.23.4 (image pinned by digest in [`apps/api/Dockerfile`](apps/api/Dockerfile)) behaves as measured in [docs/spike/FINDINGS.md](docs/spike/FINDINGS.md); other versions were not tested.
4. The provider is Anthropic through Hermes with `ANTHROPIC_API_KEY`; models `claude-haiku-4-5` and `claude-haiku-5-5`. No second provider is implemented.
5. Prices are a local table checked on 2026-11-24 against https://platform.claude.com/docs/en/about-claude/pricing and can go stale.
6. One user on one machine; no accounts. Access control is one shared token.
7. The agent runs commands inside the API container, as an unprivileged per-slot user (see [docs/DESIGN.md](docs/DESIGN.md)); that is weaker than one container per trial.
8. The task set is synthetic: fictional provider pages and gold answers written with an AI model for this project, checked by a second model, and selected by a pilot; I then checked the 22 answers of the experiment set by hand. It models a problem class I know well (catalog extraction from provider websites); it contains no real pages or data (see [docs/LIMITS.md](docs/LIMITS.md)).
9. Developed and run on an Apple M1 laptop with 16 GB RAM, Docker 20.10 with Compose v2.12 and 8 GB given to Docker. Not tested on other machines.

## How this was built

I set the plan first ([docs/PLAN.md](docs/PLAN.md), milestones M0 to M9), directed each stage, and chose the sample problem, catalog extraction from fictional class-and-activity provider pages, because it is a problem class I know well. I replaced the first task set after a pilot showed it was too easy to separate two configurations; [docs/RESULTS.md](docs/RESULTS.md) tells that story: the pilot, the prompt defect found in the first run (output-format rules were only in the rulebook), and the re-run.

What I decided, checked or ran myself:

- The problem choice and the task selection rule (pilot-measured difficulty, fixed before the experiments).
- Hand-checking all 22 gold answers against the pages and the rulebook on 2026-11-26.
- The first run's +78 point gap turned out to be inflated by output-format rules that were only in the rulebook; I had the prompts fixed and re-ran: +41.8 points.

I decided what to build, what to measure, and what to believe.
