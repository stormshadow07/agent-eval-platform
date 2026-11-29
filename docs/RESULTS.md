# Results

**The result of record (Part 4):** on 22 catalog-extraction tasks (selected by a pilot, see [LIMITS.md](LIMITS.md) section 1), 5 repeats each, giving claude-haiku-5-5 the extraction rulebook as a skill raised the share of fully correct answers from 44.5% to 86.4%. The platform's verdict: **rules-skill is better than no-rules, +41.8 points (95% CI +23.3 to +60.4 points, p < 0.001)**. Two identical configurations run against each other gave no verdict (only 4 tasks differed, so none was possible).

This file is written in the order things happened, and each part was written before the next step was run: the plan (Part 1), the pilot that chose the tasks (Part 2), a first run and the defect it exposed (Part 3), and the results of record (Part 4). All runs are stored in [`experiments/`](../experiments/) and are imported when the stack starts, so every number below can be opened in the UI. Earlier, different task sets were replaced on 2026-11-25 before any of this; they and their experiments were removed.

## Part 1. Plan, written before the pilot

### The task pool

[`task-sets/catalog-pool`](../task-sets/catalog-pool/tasks.yaml): 40 tasks, 8 in each of 5 categories (ages, schedules, prices, programs, provider). Each task gives the agent one scraped page of a fictional class-and-activity provider and asks for one JSON answer; the answer is compared with a gold answer by `json_match`, and the task passes only when every top-level field is right. The prompt states the answer shape. The edge rules (months to years, card price over cash, which listings are not programs, and so on) are only in the rulebook, [`skills/catalog-extraction-rules/SKILL.md`](../skills/catalog-extraction-rules/SKILL.md).

How the gold answers were checked, without calling the models under test:

- `npm run check:tasks -w @evals/api -- catalog-pool`: 40 of 40 verified both ways (an empty answer fails, the reference answer passes).
- A second, independent labelling pass: a different model was given only the pages, the prompts and the rulebook, not the gold answers, and wrote its own 40 answers. **All 40 agreed with the gold.** It marked 5 tasks where the rulebook allows two readings (`ages-07`, `schedules-08`, `programs-07`, `programs-08`, `provider-08`) and chose the gold's reading in each. Both the pages and both sets of labels were written by AI models, not by a person; agreement between two models is weaker evidence than a human check.

### Configurations

| name         | model            | toolsets               | rules                                                                                                |
| ------------ | ---------------- | ---------------------- | ---------------------------------------------------------------------------------------------------- |
| no-rules     | claude-haiku-5-5 | terminal, file         | none                                                                                                 |
| rules-skill  | claude-haiku-5-5 | terminal, file, skills | the full rulebook as a skill pack (about 6,400 characters, read only if the agent opens it)          |
| rules-memory | claude-haiku-5-5 | terminal, file, memory | the condensed rules in [`compact-rules.md`](compact-rules.md) (1,721 characters), seeded into memory |
| 4-5 + skill  | claude-haiku-4-5 | terminal, file, skills | the full rulebook as a skill pack                                                                    |

The memory arm cannot hold the full rulebook: Hermes limits `MEMORY.md` to 2,200 characters. So rules-memory differs from rules-skill in two ways at once, length and placement, and a difference between them cannot be assigned to either alone.

### Pilot and the selection rule

Twice before, task difficulty was guessed and the sets came out too easy to tell two configurations apart. This time it is measured first.

- Pilot: all 40 tasks, 2 repeats, on three configurations: no-rules, rules-skill, 4-5 + skill. 240 trials.
- A task is **dropped** if all 6 of its pilot trials pass (too easy for every configuration) or all 6 fail. Before dropping an all-fail task its traces are read: if the task or its gold is defective, the defect is fixed, recorded here, and the task is kept.
- Every other task is kept. No task is chosen or dropped by looking at which configuration did better on it: the rule uses only the pooled count.
- If fewer than 20 tasks remain, the pool is made harder and the pilot is repeated once.
- The kept tasks become the task set `catalog` used by all three experiments. The experiments are fresh runs; pilot trials are not reused.

Known weakness of this rule: tasks are selected using the same configurations that are later compared. The rule is symmetric in the configurations, and the experiments use new runs, but a selected set is by construction one on which these configurations disagree or vary, so effect sizes on it are larger than on the unselected pool. They are results about this task set, not about provider pages in general.

### Experiments (5 repeats each, run once, reported as they come out)

1. **A/A**: rules-skill against an identically configured second arm. Expectation: no verdict of better or worse.
2. **Headline, two configurations**: no-rules (baseline) against rules-skill. Question: does giving the agent the rulebook as a skill raise the share of fully correct answers?
3. **Follow-up, baseline rules-skill**: against rules-memory (same model, condensed rules always in context) and against 4-5 + skill (other model, same rules). Two comparisons, Holm-adjusted.

Primary metric: pass rate (answer fully correct). The mean score (share of correct top-level fields) is reported as exploratory, with no verdict. Verdict rule as in [DESIGN.md](DESIGN.md) section 5.

### Predictions

- Experiment 2: rules-skill is **better**. The rule-dependent tasks cannot be answered correctly without the rules except by luck. The risk to this prediction is that the agent does not open the skill: in an earlier experiment a skill pack was never loaded in 25 trials.
- Experiment 3, memory: **no detectable difference** from rules-skill, or rules-memory better if the skill is often not opened.
- Experiment 3, model: no prediction. In the earlier experiments claude-haiku-5-5 passed more than claude-haiku-4-5 but the difference was never established.

### Budget

Pilot about $1 to $2; experiments about $3 to $4; guard set per experiment. Spent before this plan, on the earlier task sets: about $4.2. Spending cap: $15 in total.

## Part 2. Pilot (run once, 2026-11-25; written before the experiments were started)

240 trials (40 tasks x 2 repeats x 3 configurations), 0 infrastructure errors, $0.62.

| configuration | trials passed | opened the rulebook (`skill_view`) | cost  |
| ------------- | ------------- | ---------------------------------- | ----- |
| no-rules      | 39 of 80      | not available to it                | $0.05 |
| rules-skill   | 70 of 80      | 67 of 80 trials                    | $0.10 |
| 4-5 + skill   | 40 of 80      | **0 of 80 trials**                 | $0.48 |

**claude-haiku-4-5 never opened the skill pack.** The pack was installed for it exactly as for claude-haiku-5-5, which opened it in 67 of 80 trials. So "4-5 + skill" behaved like a configuration without rules, and its pass count is the same as no-rules. The model comparison planned for experiment 3 therefore mostly measures whether a model loads an available skill, not how well it extracts when it has the rules. It is run as planned and read with that in mind.

Selection, by the rule in Part 1:

- **18 tasks dropped.** 17 were passed in all 6 pilot trials (4 ages, 5 prices, 1 programs, 7 schedules). 1 was failed in all 6 with no defect found: `ages-07-saturday-sparks`, where every configuration answered with the age range from the hidden JSON-LD (10 to 16) although the visible page gives 6 to 14. The independent labeller got it right, so the task stands, but under the rule it is uninformative and is dropped.
- **3 tasks failed in all 6 because of a defect in the fixture, and were fixed and kept**: `provider-01`, `provider-02`, `provider-06`. Their pages printed the phone number already in the form `+15415550102`. Hermes masks such numbers in file-read results (the agent saw `+154****0102`), so no agent could answer. The pages now print the number as `(541) 555-0102`; the gold answers are unchanged. These three have no pilot result in their fixed form.
- **19 tasks kept as they were.** With the 3 fixed ones the experiment set [`task-sets/catalog`](../task-sets/catalog/tasks.yaml) has **22 tasks**: 3 ages, 1 schedules, 3 prices, 7 programs, 8 provider. That is above the minimum of 20, so the pilot is not repeated.

What the selection did to the set: the schedule tasks turned out too easy for all three configurations (7 of 8 dropped), so the set is now mostly program lists and provider details. Results are about these 22 tasks.

## Part 3. First run, and a defect it exposed (2026-11-25; written before the re-run)

Experiments 1 and 2 were run once on the 22-task set as it then stood. Stored as `experiments/3-first-run-aa-rules-skill.json` and `experiments/4-first-run-headline-no-rules-vs-rules-skill.json`.

| experiment                         | result as the platform printed it                                                        |
| ---------------------------------- | ---------------------------------------------------------------------------------------- |
| 1. A/A, rules-skill against itself | 95.5% and 90.9%: no detectable difference (-4.5 points, 95% CI -10.0 to +0.9, p = 0.183) |
| 2. no-rules against rules-skill    | 15.5% and 93.6%: rules-skill is better (+78.2 points, 95% CI +63.2 to +93.1, p < 0.001)  |

**The defect.** Reading the failures of no-rules showed that part of the gap was output format, not extraction. The prompts stated the answer shape (`"phone": string|null`) but four format conventions were only in the rulebook: phone as `+1` and ten digits, the 2-letter state code, lower-case email, and alphabetical order of the program list. An agent without the rulebook could not know them. no-rules failed the phone field in 40 of 40 provider trials, and 10 of its 35 program-list failures were the right programs in a different order.

Size of it: re-scoring the stored answers outside the platform with format forgiven (phone compared by digits, lists compared sorted, email compared in lower case) gives no-rules 47 of 110 (42.7%) instead of 17 of 110 (15.5%), and leaves rules-skill at 103 of 110. So about 27 of the 78 points were format. This re-scoring is my own calculation, not a platform verdict.

**The fix.** The prompts of all configurations now state the output format: ages as numbers in years with at most 2 decimals; schedule entries one per day and time slot, sorted; program names sorted in ASCII order; state code, phone format and lower-case email. The rulebook is unchanged (it repeats these conventions) and so are the gold answers and the choice of the 22 tasks. The selection in Part 2 was made with the old prompts and is not repeated: some of the 22 may now be passed every time by every configuration.

**The re-run.** Experiments 1, 2 and 3 are run once on the corrected set and are the results of record (Part 4). The first-run numbers above stay in this file and in `experiments/`. The prediction for experiment 2 is unchanged in direction (rules-skill better); from the re-scoring, a gap near 50 points is expected instead of 78.

## Part 4. Results of record (run once, 2026-11-25, on the corrected prompts)

770 trials, 0 infrastructure errors, no retries, $1.36. Hermes v0.23.4, concurrency 4. Verdict sentences are copied from the platform.

### Experiment 1. A/A: rules-skill against an identical second arm

Stored as `experiments/5-experiment-1-aa-rules-skill.json`.

| configuration            | pass rate        | mean score |
| ------------------------ | ---------------- | ---------- |
| rules-skill              | 84.5% (93 / 110) | 0.867      |
| rules-skill (second arm) | 87.3% (96 / 110) | 0.877      |

> Only 4 of 22 paired tasks differ between rules-skill (second arm) and rules-skill on pass rate (effect +2.7 points, 22 tasks x 5 repeats), so no verdict is possible with this sample. With 4 differing task(s) the smallest p-value the exact test can give is 2/2^4 = 0.125; a verdict needs at least 6 differing tasks.

As expected: identical configurations, no verdict. With only 4 differing tasks a verdict was arithmetically impossible, so this run could not have produced a false alarm and says little about the false-alarm rate (that is the simulation in [DESIGN.md](DESIGN.md) section 5). In the first-run A/A (Part 3) 6 tasks differed, a verdict was possible, and the answer was no detectable difference. The two A/A runs are two draws of the run-to-run noise on this set: 2.7 points here, 4.5 in the first run.

### Experiment 2 (headline). no-rules against rules-skill

Stored as `experiments/6-experiment-2-headline-no-rules-vs-rules-skill.json`.

| configuration | pass rate        | mean score | cost per trial |
| ------------- | ---------------- | ---------- | -------------- |
| no-rules      | 44.5% (49 / 110) | 0.627      | $0.00065       |
| rules-skill   | 86.4% (95 / 110) | 0.877      | $0.00120       |

> rules-skill is better than no-rules on pass rate: +41.8 points (95% CI +23.3 to +60.4 points, p < 0.001), 22 tasks x 5 repeats.

13 of the 22 tasks differ between the two configurations; the other 9 were passed 5 of 5 times by both. The sensitivity analysis (infrastructure errors counted as failures) gives the same verdict; there were none.

By category (trials passed; exploratory, no verdict, very few tasks each):

| category  | tasks | no-rules | rules-skill |
| --------- | ----- | -------- | ----------- |
| ages      | 3     | 10 / 15  | 15 / 15     |
| prices    | 3     | 3 / 15   | 12 / 15     |
| programs  | 7     | 10 / 35  | 23 / 35     |
| provider  | 8     | 21 / 40  | 40 / 40     |
| schedules | 1     | 5 / 5    | 5 / 5       |

What the failures of no-rules look like, from the run pages: `prices-07-junior-soccer` lists a cash price of 118 and a card price of 122; no-rules answered 118 in 5 of 5 trials, and the rulebook says card (trial `aae309ae-fda7-4948-b94d-649e26e3daf1`, against `8ee3870d-9131-4078-a8bd-5fc05e69f4df`). `ages-04-junior-builders` gives the range in school grades; no-rules answered null in 5 of 5, and the rulebook's grade-to-age rule gives 8 to 10.

The cost of the gain: rules-skill costs about 1.8 times as much per trial ($0.00120 against $0.00065), because the rulebook is read into the context. Exploratory, no verdict.

### Experiment 3. rules-skill against rules-memory and against claude-haiku-4-5 + skill

Stored as `experiments/7-experiment-3-memory-and-model.json`. Two comparisons with the same baseline, Holm-adjusted.

| configuration          | pass rate         | mean score | opened the rulebook | cost per trial |
| ---------------------- | ----------------- | ---------- | ------------------- | -------------- |
| rules-skill (baseline) | 82.7% (91 / 110)  | 0.841      | 83 of 110 trials    | $0.00117       |
| rules-memory           | 97.3% (107 / 110) | 0.993      | not available to it | $0.00064       |
| 4-5 + skill            | 49.1% (54 / 110)  | 0.648      | 4 of 110 trials     | $0.00634       |

> No detectable difference between rules-memory and rules-skill on pass rate: +14.5 points (95% CI -0.5 to +29.6 points, p = 0.070, Holm-adjusted p = 0.070), 22 tasks x 5 repeats. If every task really improved by the same amount, the verdict rule would detect a difference of about 19.1 points in 80% of simulated repeats of this experiment (simulated from the observed per-task differences; optimistic for tasks already at the ceiling).

> 4-5 + skill is worse than rules-skill on pass rate: -33.6 points (95% CI -50.4 to -16.9 points, p < 0.001, Holm-adjusted p < 0.001), 22 tasks x 5 repeats.

How to read these two:

- **Memory.** rules-memory had the highest pass rate of any configuration and was also the cheapest with rules, but the difference from rules-skill is not established: the interval reaches just below zero. "No detectable difference" here means "not shown", not "the same"; the experiment could reliably detect about 19 points and observed 14.5. The observed difference is almost all in the program-list tasks (35 of 35 against 19 of 35), which is where the agent most often did not open the skill (next section). The two configurations also differ in the length of the rules (Part 1), so even an established difference could not be assigned to placement alone.
- **Model.** The verdict is correct as a statement about the two configurations, and misleading as a statement about the two models. claude-haiku-4-5 opened the rulebook in 4 of 110 trials, so it worked almost entirely without rules, and its 49.1% is close to no-rules on claude-haiku-5-5 (44.5% in experiment 2). The likely reading is that this model, with these prompts, does not load an available skill. It also cost about 5 times as much per trial.

### A finding the experiments were not designed for: the skill helps only when it is opened

A skill pack is not in the agent's context. Hermes lists its name and description, and the agent decides whether to read it. Over the 440 rules-skill trials on claude-haiku-5-5 in experiments 1 to 3:

| the agent...              | trials | passed    |
| ------------------------- | ------ | --------- |
| opened the rulebook       | 351    | 347 (99%) |
| did not open the rulebook | 89     | 28 (31%)  |

These 440 trials are 22 tasks repeated 20 times, not 440 independent observations, and whether the rulebook is opened depends on the task, so the table mixes the effect of opening with the difficulty of the task. Split by task it is sharper. All 28 passes without the rulebook come from three tasks that are passed either way (`ages-08`, `programs-01`, `programs-05`). On the six tasks that had unopened trials and need the rules, trials that did not open the rulebook passed 0 of 61 and trials that opened it passed 56 of 59.

75 of the 89 unopened trials are program-list tasks. This is the likely reason why rules-skill passes less often here (83% to 87%) than in the first run (91% to 96%, Part 3): with the shorter first-run prompts the rulebook was opened in 92% of trials, with the corrected prompts in 80%. One reading is that a prompt that looks complete gives the agent less reason to look for rules. That is a comparison across two prompt versions, and trials are not randomised to "opened", so it is an observation, not an experiment. It is still the most useful thing these runs showed about skills: availability is not use, and a configuration that keeps short rules always in context (rules-memory) does not have this failure.

### Against the predictions in Part 1

| prediction                                                                                              | outcome                                                                                             |
| ------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Experiment 1: no verdict of better or worse                                                             | held (no verdict possible, 4 tasks differ)                                                          |
| Experiment 2: rules-skill better; after the correction, a gap near 50 points                            | direction held; size +41.8 against an expected 50 (50 is inside the interval)                       |
| Experiment 3, memory: no detectable difference, or rules-memory better if the skill is often not opened | no detectable difference (+14.5, p = 0.070); the skill was not opened in 25% of the baseline trials |
| Experiment 3, model: no prediction                                                                      | 4-5 + skill worse; consistent with the skill not being opened (4 of 110 trials)                     |
| The risk named for experiment 2: the agent does not open the skill                                      | happened in 19% of rules-skill trials and accounts for most of its failures                         |

### What these results do and do not show

- They show that on this task set a rulebook skill makes claude-haiku-5-5 right much more often, with an interval that excludes zero by a wide margin, and that in the A/A runs the platform called no difference (in the run of record no verdict was possible; in the first run one was possible and it said no detectable difference).
- They do not show the size of the effect on real provider pages. The pages are synthetic, the labels were made by models and checked by hand only afterwards (below), and the 22 tasks were selected for being tasks on which these configurations vary ([LIMITS.md](LIMITS.md) section 1). How much the selection inflates the result of record is not measured: with the old prompts the gap was +78.2 points on the selected 22 tasks and +38.8 on all 40, and the pool was not run again with the corrected prompts.
- Each experiment was run once.

### Corrections to the parts above

Parts 1 to 3 are kept as they were written. Three things in them need a note:

- Part 2 says the pass count of "4-5 + skill" is the same as no-rules. It is almost the same: 40 against 39 of 80.
- Part 3, re-scoring: the rule that gives 47 of 110 compares the first ten digits of the phone number, so it also forgives a missing or extra extension on one task (`provider-04`, 5 trials). Forgiving format only, without that, gives 42 of 110 (38.2%), and about 23 of the 78 points were format.
- Skill-opening counts. They were first counted as trials with "skill_view" anywhere in the trace. In 2 trials of experiment 3 and 1 of the pilot that text appeared only inside the output of `skills_list` (which lists the skills and mentions `skill_view` as a hint), without the skill being opened. Counted as actual `skill_view` calls, the figures are: pilot 66 of 80 (Part 2 says 67), first run 303 of 330 (92%, earlier given as 95%), and the figures in this part, which are the corrected ones. The platform now reports this count itself on the experiment page.
- p-values. During these runs the permutation test enumerated all sign patterns only up to 20 tasks and used 10,000 random flips above that, so with 22 tasks the printed p-values were Monte Carlo estimates (0.183 in Part 3; 0.072 for the memory comparison). Tasks with no difference cannot change the result, so the test now enumerates over the differing tasks only and is exact for all stored experiments. The sentences quoted in Part 4 are the current, exact output (0.070); the first-run A/A now prints p = 0.188. No verdict changed.

### Hand check of the gold answers (2026-11-26, after the experiments)

I read each of the 22 pages of the experiment set against its gold answer and the rulebook, and agreed with all 22. No gold answer was changed, so no experiment was run again. The check was not blind (the gold answer was shown) and was made by one person; the 18 pool tasks that are not in the experiment set were not hand-checked.

### Spend

| runs                                                     | trials | cost at the local price table |
| -------------------------------------------------------- | ------ | ----------------------------- |
| Pilot                                                    | 240    | $0.62                         |
| First run (experiments 1 and 2, superseded)              | 440    | $0.49                         |
| Results of record (experiments 1, 2 and 3)               | 770    | $1.36                         |
| Catalog task set, total                                  | 1,450  | $2.47                         |
| Earlier task sets and development runs (not stored here) |        | about $4.2                    |

About $6.7 in total against the cap of $15. Details: [COSTS.md](COSTS.md).
