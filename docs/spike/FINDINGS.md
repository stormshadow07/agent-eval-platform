# Milestone 0 spike: Hermes Agent, keyless half

Date: 2026-11-24. Host: Apple M1, Docker Desktop. Image `nousresearch/hermes-agent:latest`, arm64.
Image digest: `nousresearch/hermes-agent@sha256:ef0650d523ee1b5ab32c779acabc446d9936869a9932591553688a62bcf0c42f`
Hermes: `Hermes Agent v0.23.4 (2026.9.24) · upstream 8fc03744`, Python 3.14.9, install method docker.
Image size: 3,018,376,656 bytes (3.02 GB).

**Status of keyed checks: NOT RUN in this half.** Nothing keyed was run here, and `.env` was never read or printed. All keyed items are in "Needs key" at the end; the keyed results are in PLAN.md under "Milestone 0 results, keyed half".

Conventions used below. Scratch homes are in `docs/spike/scratch/homeN`. `H` = helper:
`docker run --rm --init -e HERMES_HOME=/opt/data --entrypoint hermes -v $PWD/scratch/homeN:/opt/data nousresearch/hermes-agent <args>`
(see section 2 for why `--entrypoint hermes`).

## Status table ("Must confirm in Milestone 0" in PLAN.md section 2)

| # | Item | Status | Evidence |
|---|------|--------|----------|
| 1 | `stream-json` works with `HERMES_HOME`, `--in`, `-t`, `--max-turns` | Partly confirmed: flags exist, `HERMES_HOME` and `--in` accepted, the stream-json envelope runs (no-key failure still gives init + result). Behaviour with `-t` and `--max-turns` in a real run: Needs key | 3, 9 |
| 2 | `-t` replaces or adds to default toolsets | Confirmed REPLACE at tool-definition level (source + executed `get_tool_definitions`). Observed in a real run: Needs key. Caveat: `terminal` pulls in 3 extra tools | 4 |
| 3 | Default for max turns | Contradicted both ways: code default is unlimited (`None`); generated template says 500; `cli.py` docstring says 60. Real run: Needs key | 5 |
| 4 | Skill folder in `<home>/skills/` picked up; marker leaves no bundled skills | Skill pickup Confirmed (`skills list`). Marker Contradicted: it still seeds one "essential" skill (`hermes-agent`). Bypassing the entrypoint seeds none. Loaded during a run: Needs key | 6 |
| 5 | Both memory flags false removes memory | Confirmed offline: no memory in prompt, `memory` tool dropped (18 -> 17 tools). Behaviour in a run: Needs key | 7 |
| 6 | Official image runs a one-shot | Confirmed with caveats (default entrypoint pollutes stdout; use `--entrypoint hermes --init`) | 2 |
| 7 | Real token count of base system prompt | Needs key. Offline byte estimate: system prompt 8.3 KB plus tool schemas 32 KB (about 10 to 11k tokens, estimate only) | 11 |
| 8 | Exact toolset names | Confirmed from `toolsets.py` and `hermes tools list` | 4 |

Also checked: items 1 to 10 of the task are covered in sections 1 to 10 below. Section 11 is the offline prompt-size estimate.

## 1. Image, digest, version

```
$ docker pull nousresearch/hermes-agent
Digest: sha256:ef0650d523ee1b5ab32c779acabc446d9936869a9932591553688a62bcf0c42f
$ docker inspect --format '{{index .RepoDigests 0}} {{.Size}} {{.Architecture}} {{json .Config.Entrypoint}} user={{.Config.User}} wd={{.Config.WorkingDir}}' nousresearch/hermes-agent
nousresearch/hermes-agent@sha256:ef06...2f 3018376656 arm64 ["/opt/hermes/docker/entrypoint-dispatch.sh"] user=root wd=/opt/hermes
$ docker run --rm --init --entrypoint hermes nousresearch/hermes-agent --version
Hermes Agent v0.23.4 (2026.9.24) · upstream 8fc03744
Install directory: /opt/hermes
```
Conclusion: arm64 build works; `latest` is a moving tag, so pin by digest. Image is 3 GB.

## 2. Entrypoint, user, HERMES_HOME

Entrypoint `/opt/hermes/docker/entrypoint-dispatch.sh` -> (PID 1) s6-overlay `/init` -> `main-wrapper.sh`, which routes:
no args -> `hermes`; first arg an executable -> exec it; anything else -> `hermes <args>`. It starts as root, runs
`s6-setuidgid hermes` (uid 10000), sets `HOME=/opt/data`. `HERMES_HOME` is `/opt/data`. `--user <uid>` is rejected with an error
(use `-e HERMES_UID/HERMES_GID` instead).

Default path, one-shot:
```
$ docker run --rm -v $PWD/scratch/home1:/opt/data nousresearch/hermes-agent --version   (exit 0)
```
Observed problems with the default entrypoint:
- The bootstrap prints to **stdout** before the command's output: `[stage2] Fixing ownership...`, `Syncing bundled skills into ~/.hermes/skills/ ...`, `+ codex` ... `Done: 44 new`. This would corrupt a JSONL stream.
- Without `--init`, stderr shows `OSError: [Errno 28] No space left on device: '/run/hermes-service/.gateway-default.tmp'` and `s6-svscan: fatal: unable to mkdir .s6-svscan: No space left on device` (tiny /run tmpfs under Docker Desktop). The command still ran and exited 0.
- With `--init` the non-PID-1 path is taken: stderr `[hermes] WARNING: container entrypoint is not PID 1; skipping s6-overlay /init ...`, but the stage2 bootstrap still prints to stdout and still seeds the home (44 bundled skills, `config.yaml` of 133 KB, `.env` template).

Clean path (recommended): `docker run --rm --init --entrypoint hermes -e HERMES_HOME=/opt/data -v <home>:/opt/data ... <args>`.
stdout then holds only command output (the only noise is the stderr line `install out of sync (pnpm...)`). This runs as root in the container; on Docker Desktop for Mac files appear owned by the host user.
It does not run stage2, so it seeds nothing: first-run home tree after `--version`:
```
SOUL.md audio_cache/ cache/ cron/ hooks/ image_cache/ logs/ memories/ pairing/ sessions/ skills/   (no config.yaml, no .env, skills/ empty)
```
After a `config set` it also has `config.yaml` (sparse, only the set keys), `backups/ installs/`; after a chat run `state.db`, `projects.db`, `cron/executions.db`, and `logs/{agent,errors,gateway,...}.log`.
Conclusion: a mounted host dir at `/opt/data` is used as the home (confirmed by files appearing on the host). Use `--entrypoint hermes --init`; the PID 1 warning appears if `--init` is omitted.

## 3. Help text and flags

Saved verbatim: `help/hermes.help.txt`, `help/hermes-chat.help.txt`, `help/hermes-{tools,skills,sessions,config,prompt-size,memory}.help.txt`.
`-z` is a global flag on `hermes`, not on `chat`.

| Flag | Present | Where / exact spelling |
|------|---------|------------------------|
| `-q/--query` | yes | `chat` |
| `--query-file PATH` | yes | `chat`; `-` reads stdin; mutually exclusive with `-q` |
| `--format {text,stream-json}` | yes | `chat`; implies `--quiet`; needs `-q`/`--query-file` |
| `-m/--model` | yes | `chat` and global (global applies only to `-z` and `--tui`) |
| `--provider` | yes | `chat` and global (same caveat) |
| `-t/--toolsets` | yes | `chat` and global (same caveat); comma separated |
| `-s/--skills` | yes | `chat` and global; "Preload one or more skills" |
| `--max-turns N` | yes | `chat` only (not available with global `-z`) |
| `--yolo` | yes | `chat` and global |
| `--ignore-rules` | yes | skips AGENTS.md, SOUL.md, .cursorrules, **memory and preloaded skills** |
| `--ignore-user-config` | yes | ignores config.yaml, still loads `.env` |
| `--safe-mode` | yes | implies the two above, also disables plugins and MCP |
| `--source SOURCE` | yes | `chat`; default `cli`; `tool` hides from user lists |
| `--in DIR` | yes | global **and** `chat` |
| `--usage-file PATH` | yes | global, only with `-z` |
| `-z/--oneshot PROMPT` | yes | global; prints only final text; "approvals are auto-bypassed" |
Extra flags seen and useful: `--run-budget SECONDS` (wall clock), `--base-url`, `--api-key KEY`, `--reasoning LEVEL`, `--resume`, `--accept-hooks`, `--pass-session-id`, `--checkpoints`, `--worktree`.
Help text quote: `--max-turns N  Maximum tool-calling iterations per conversation turn (default: unlimited, or agent.max_turns in config)`.
Misuse: `--format stream-json` without a query prints `Error: --format stream-json requires -q/--query.` and exits 2 (source, section 10).
Conclusion: all required spellings are correct. No flag selects a session id.

## 4. Toolsets

Authority: `/opt/hermes/toolsets.py` (dict `TOOLSETS`) and `hermes tools list` (needs no TTY; `hermes tools --summary` fails with "requires an interactive terminal").
```
$ H tools list
Built-in toolsets (cli):  web, browser, terminal, file, code_execution, vision, video(off), image_gen, video_gen(off), x_search(off),
  tts, stt(off), skills, todo, kanban(off), memory, context_engine(off), session_search, connections, clarify, delegation, cronjob, computer_use
Plugin toolsets (cli): a2a (off)
```
Full dict keys with tool names: `help/toolsets-from-source.txt`. Notable: `web`=`web_search,web_extract`; `terminal`=`terminal,process_manage`;
`file`=`read_file,write_file,patch,search_files`; `skills`=`skills_list,skill_view,skill_manage`; `code_execution`=`execute_code`; `delegation`=`delegate_task`;
`memory`=`memory`; `todo`=`todo_list`; bundles `hermes-cli`, `coding`, `safe`, `debugging` and `hermes-<platform>`. `search` is `web_search` only.
PLAN's list (`terminal, file, web, skills, memory, todo, code_execution, session_search, delegation`) all exist. `session_search` exists but has no tool in the CLI default list printed below.

Replace vs add. Source `/opt/hermes/model_tools.py`:
```
def _select_tool_names(enabled_toolsets, disabled_toolsets, quiet_mode):
    tools: set = set()
    if enabled_toolsets is not None:
        ... _apply_toolset_selection(tools, enabled, quiet_mode, disable=False)   # starts from empty set
    else:  # all toolsets not in TOOLSET_SESSION_PLATFORMS
    # Disabled toolsets are always subtracted LAST ...
    if disabled_toolsets: _apply_toolset_selection(tools, disabled_toolsets, quiet_mode, disable=True)
```
`/opt/hermes/cli.py` `_build_cli_from_args`: explicit `-t` becomes `toolsets_list`; with no `-t` a "coding posture" or the profile default (`toolsets: ["hermes-cli"]`) is used.
Executed in the container (`/opt/hermes/.venv/bin/python`, `model_tools.get_tool_definitions`):
```
['file'] None                      -> 4 tools: patch read_file search_files write_file
['file','terminal'] None           -> 8 tools: the 4 above + terminal + tool_call tool_describe tool_search
['hermes-cli'] disabled ['terminal'] -> 16 tools incl. execute_code, delegate_task, web_*, skill_*, memory, clarify
None None                          -> 18 tools
```
Conclusion: `-t` REPLACES (4 tools for `file`). Caveats for the design: (a) when `terminal` is present the three `tool_call/tool_describe/tool_search` bridge tools appear; (b) `agent.disabled_toolsets` only subtracts: disabling `terminal` from a bundle leaves `execute_code` (can run Python), so for a strict allow-list use `-t` and also check `execute_code`/`delegate_task` are absent. Real-run confirmation: Needs key.

## 5. Config keys

Defaults: `/opt/hermes/hermes_cli/config_defaults.py`. Generated template (default entrypoint only): `scratch/home1/config.yaml` (133 KB, mostly comments).
```
agent.max_turns: None          # "Turn cap. null = unlimited (default; caps caused silent mid-task truncation)"   (line 67)
agent.disabled_toolsets: []    (line 267)
memory.memory_enabled: True, memory.user_profile_enabled: True, memory_char_limit 2200, user_char_limit 1375
approvals.mode: "smart"        approvals.single_query_mode: "deny"   (also cron_mode "deny")
terminal.backend: "local"
"model": ""  (string form; dict form model.provider + model.default accepted, see _normalize_root_model_keys)
"toolsets": ["hermes-cli"]
```
But the generated template says `max_turns: 500  # (default: 500)` and `cli.py` docstring says `Maximum tool-calling iterations (default: 60)`.
Conclusion: the runtime default is **unlimited**, not 500. `approvals.mode` default is `smart`, not off.
```
$ H config set agent.max_turns 7 / model.provider anthropic / model.default claude-haiku-4-5 / memory.memory_enabled false / approvals.mode off
✓ Set agent.max_turns = 7 in /opt/data/config.yaml        (etc.)
$ H config get model.provider -> anthropic ; get agent.max_turns -> 7 ; get approvals.single_query_mode -> deny ; get terminal.backend -> local
$ cat config.yaml
agent: {max_turns: 7}  model: {provider: anthropic, default: claude-haiku-4-5}  memory: {memory_enabled: false}  approvals: {mode: "off"}
```
Conclusion: all nine keys exist with the spelled names; `config set/get` works on a mounted home and writes a sparse YAML. A generated config.yaml with only the needed keys is enough (no template needed with the clean entrypoint).
Model id for provider `anthropic` seen in source: `claude-haiku-4-5` (`agent/anthropic_adapter.py`; `claude-haiku-4-5-20251001` in `models_catalog_static.py`); openrouter list also shows `anthropic/claude-haiku-5.5`. Not verified live.

## 6. Skills

Default entrypoint, fresh home: 44 bundled skills copied (`Done: 44 new`). Clean entrypoint (`--entrypoint hermes`): `skills/` stays empty.
Marker test, default entrypoint, `touch home4/.no-bundled-skills`:
```
Syncing bundled skills ... (profile opted out of bundled skills via .no-bundled-skills — seeding essential skills only)
  + hermes-agent
Done: 1 new ... ; skills list -> hermes-agent (autonomous-ai-agents, builtin, enabled)
```
Source: `/opt/hermes/tools/skills_sync.py:72 NO_BUNDLED_SKILLS_MARKER = ".no-bundled-skills"`; also `hermes skills opt-out`/`opt-in` commands exist (`hermes_cli/subcommands/skills.py`).
Custom skill at `home5/skills/custom/acme-conventions/SKILL.md` (frontmatter name, description, version):
```
$ H skills list
│ acme-conventions │ custom │ local │ local │ enabled │      0 hub-installed, 0 builtin, 1 local
```
Conclusion: custom skill is seen. Marker does not give zero skills (one essential one remains) but the clean entrypoint seeds none at all. Loaded-in-run proof: Needs key. Note `--ignore-rules` also skips preloaded skills.

## 7. Memory

Source: `tools/memory_tool.py` (`get_memory_dir`), `tools/memory_tool_store.py`: files `<home>/memories/MEMORY.md` (limit 2200) and `<home>/memories/USER.md` (1375).
`agent/agent_init.py:1169`: `agent._memory_enabled, agent._user_profile_enabled = get_builtin_memory_store_flags(...)`; the store is only created if either is true.
Offline experiment: two homes seeded with a `USER.md` and `MEMORY.md`; home8 has both flags false:
```
$ H prompt-size   (flags on):  System prompt 9,143 B; memory 358 B; user profile 411 B; Tool schemas 18 tools (31,967 B)
$ H prompt-size   (flags off): System prompt 7,323 B; memory 0 B;   user profile 0 B;   Tool schemas 17 tools (29,371 B)
```
Conclusion: both flags false removes the memory text from the system prompt and drops the `memory` tool. Seeded files are untouched on disk. Behaviour in a model run: Needs key. There is also `--ignore-rules` which skips memory injection.

## 8. Sessions

State: `<home>/state.db` (plus `state.db-wal`, `-shm`, `projects.db`, `cron/executions.db`), created by a chat run (seen in home5 after the no-key runs). `sessions/` dir stays empty.
`hermes sessions export --help` (full text in `help/hermes-sessions.help.txt` is the group; export flags captured here):
`hermes sessions export [--format {jsonl,md,qmd,html,trace}] [--session-id ID] [--source S] [--cwd C] [--model M] [--provider P] [--redact] [--dry-run] [--yes] ... [OUTPUT]`; `OUTPUT` is a file or directory, `-` for stdout (jsonl only).
Conclusion: PLAN's `hermes sessions export <file> --session-id <id>` is right (OUTPUT is positional). Export content not yet inspected (Needs key).

## 9. No provider key

Home config: provider `anthropic`, no key anywhere.
```
$ H chat -q hi --format stream-json     (cwd mounted workspace)   exit code 1
stdout:
{"type": "system", "subtype": "init", "model": "", "session_id": "", "timestamp": 1795529011625}
{"type": "result", "session_id": "local-339b...", "exit_code": 1, "text": "⚠️ No Anthropic credentials found. Run 'hermes auth add anthropic' to sign in, or set ANTHROPIC_TOKEN / ANTHROPIC_API_KEY.\n\nYour request was not processed. Send it again if you still want me to carry it out.", "tokens": {"input": 0, "output": 0, "total": 0, "cache_read": 0, "cache_write": 0}, "duration_ms": 8486, "error": "No Anthropic credentials found. Run 'hermes auth add anthropic' ...", "timestamp": ...}
stderr:
⚠ install out of sync (pnpm: not installed or outdated) — this docker-managed install must rebuild the artifact to fix
Session: local-339b...
session_id: local-339b...
```
Same with global `--in /work` before `chat`. A bad `--in` path gave `"error": "invalid_params"`, exit 1, empty session_id (stderr `Error: invalid_params`).
Conclusion: auth failure = exit 1, a `result` event with `exit_code` 1, zero tokens, and `error` text beginning "No Anthropic credentials found". `init` has empty `model` and `session_id`. Startup takes about 8 s even when failing. Classify as infrastructure error: `exit_code != 0 && tokens.total == 0 && no tool_use`, plus match on "credentials". Note exit 1 is also used for other failures, so match the error text or tokens.

## 10. stream-json schema in source

`/opt/hermes/hermes_cli/stream_json.py` (111 lines), module docstring: "`system/init` -> `text` deltas / `tool_use` / `tool_result` -> one terminal `result` envelope. Diagnostics and `session_id` stay on stderr."
Fields (class `StreamJsonEmitter`; every event also gets `timestamp` in ms):
- `{"type":"system","subtype":"init","model","session_id"}` written before credentials are resolved (so model/session_id may be empty).
- `{"type":"text","text"}` deltas (whitespace kept; concatenating reproduces the answer).
- `{"type":"tool_use","name", ["tool_call_id"], ["input" (only when args is a dict)]}`.
- `{"type":"tool_result","name",["tool_call_id"],"output" (capped at 5000 chars, then "..."),"duration_ms","is_error"}`.
- `{"type":"result","session_id","exit_code","text","tokens":{"input","output","total","cache_read","cache_write"},"duration_ms",["error"],["replay_gap"]}`.
`_TOOL_OUTPUT_CAP = 5000`. Differences from PLAN: `tool_use`/`tool_result` carry an optional `tool_call_id` (use it, parallel same-name calls exist); `error` and `replay_gap` on `result` are optional; `input` may be missing. Reasoning and other progress events are not emitted.
Conclusion: PLAN schema confirmed, with the additions above. Real event stream: Needs key.

## 11. Offline estimate of the base prompt (not a token count)

`hermes prompt-size` runs offline (no API call). Clean home, no skills: system prompt 8,370 B (8,324 chars); tool schemas 31,967 B for 18 tools (default toolsets).
Home with 44 bundled skills: system prompt 13,111 B, skills index 3,174 B. Largest toolsets: file 4.9 KB, skills 4.7 KB, delegation 4.4 KB, browser 3.2 KB, code_execution 2.9 KB.
At roughly 3.5 to 4 bytes per token this is about 10k to 11k input tokens per first call for the default toolsets (an estimate, not measured). Real counts: Needs key.

## Differences from PLAN.md (section 2 / section 5)

1. "Official image runs a one-shot": true, but the default entrypoint prints bootstrap lines to **stdout** (and seeds 44 skills + a 133 KB config) and, without `--init`, s6 errors on `/run` space. Correction: invoke as `docker run --rm --init --entrypoint hermes -e HERMES_HOME=/opt/data ...` and say so in section 2/5. Pin the image by digest above.
2. Max turns default: plan says "unlimited or 500". Observed: runtime default is unlimited (`None`); the 500 appears only in the generated comment template; `cli.py` docstring says 60. Always set `--max-turns`, as planned.
3. `approvals.mode` default is `smart` (not off) and `single_query_mode` default `deny` (confirmed). Plan says `off` equals `--yolo`: not yet verified (Needs key).
4. `-t` REPLACES (confirmed at tool-definition level). Add: terminal pulls in `tool_call/tool_describe/tool_search`; `execute_code` and `delegate_task` live in separate toolsets (`code_execution`, `delegation`), so an allow-list via `-t` is the right design and `disabled_toolsets` is not strict enough.
5. Marker `.no-bundled-skills`: still seeds `hermes-agent`; zero skills only with the clean entrypoint (which seeds nothing). Plan's "leaves a home with no bundled skills" is not exactly true.
6. Flag placement: `-z`, `--usage-file` are global only; `--max-turns`, `--format`, `--query-file`, `--source` are `chat` only; global `-m/--provider/-t` apply only to `-z`/`--tui`, so use the `chat` versions. `--in` exists on both.
7. stream-json: `tool_call_id` optional on tool events; `error`/`replay_gap` optional on `result`; `init` has empty model and session id; exit code 2 for bad flag combinations. `session_id` is also printed on stderr (`session_id: local-...`).
8. Session ids look like `local-<64 hex>`.
9. Extra flags worth using: `--run-budget SECONDS` (wall-clock cap), `--ignore-rules` also drops memory and preloaded skills (do not use it for memory-on scenarios).
10. Run startup is about 8 s per invocation (measured on the failing no-key run), relevant to trial time budgets. Image is 3 GB with about 8 GB Docker memory given.
11. Model id: for provider `anthropic` source lists `claude-haiku-4-5`; `claude-haiku-5.5` appears only in the openrouter list. Not verified live.

## Needs key

Run from `docs/spike/`. Use `--env-file ../../.env` (never print the file). Prepare once:
```
mkdir -p scratch/home6 scratch/ws1; printf 'alpha\nbeta\ngamma\ndelta\nepsilon\nzeta\neta\n' > scratch/ws1/data.txt
echo 'Count the number of lines in data.txt in the current directory and write just the number to result.txt. Then reply with the number.' > scratch/ws1/prompt.txt
H() { docker run --rm --init -e HERMES_HOME=/opt/data --entrypoint hermes -v $PWD/scratch/home6:/opt/data nousresearch/hermes-agent "$@"; }
H config set model.provider anthropic; H config set model.default claude-haiku-4-5; H config set agent.max_turns 10
R() { h=$1; shift; docker run --rm --init --env-file ../../.env -e HERMES_HOME=/opt/data --entrypoint hermes -v $PWD/scratch/$h:/opt/data -v $PWD/scratch/ws1:/work -w /work nousresearch/hermes-agent "$@"; }
```
1. Sample run (tool use): `R home6 --in /work chat --query-file /work/prompt.txt --format stream-json -t terminal,file > sample-run.jsonl 2> sample-run.stderr; echo $?`
2. Approvals: repeat with default config (approvals.mode `smart`); then with `H config set approvals.mode off` and with `--yolo`; record whether `tool_result.is_error` or a deny text appears for a harmless `wc -l` and for a command such as `rm data.txt`.
3. `-t` effect: ask "list the tool names you have" with `-t file` and with no `-t`, compare with section 4 (4 tools vs 18).
4. Max turns: `--max-turns 1` on the line-count task; record exit code and the `result` event (`error`, `text`).
5. Memory: home7 (flags on) vs home8 (both false), both seeded with `memories/USER.md`; prompt "Say hello in one sentence." and compare for the pirate-speak preference.
6. Skill: home5 (has `acme-conventions`): prompt "Create a file with the greeting hello in the current dir, following the Acme conventions." and look for `tool_use` with `name` `skill_view` (and `skills_list`) in the JSONL.
7. Tokens: `chat -q "Reply with OK." --format stream-json` with no `-t` and with `-t terminal,file`; read `result.tokens.input` (and `cache_write`) for the base prompt size; cost = input x price_in + output x price_out (assumption to state, e.g. Haiku 4.5 at $1 / $5 per million tokens, check current pricing).
8. Concurrency: start two `R` runs with different homes and workspaces in the background (`&`) and compare outputs and session ids; also try two runs with the same home to see the lock behaviour (`state.db.quarantine.lock` and `state.db.fts_rebuild.lock` files exist in a used home).
Optional: `-z "Reply with OK" --usage-file usage.json` for `estimated_cost_usd`.

## Keyed results (run 2026-11-24, model `claude-haiku-4-5`, provider `anthropic`)

Command shape for every run (key passed by file, never printed):
```
docker run --env-file ../../.env --rm --init -e HERMES_HOME=/opt/data -e HERMES_WRITE_SAFE_ROOT=/work \
  --entrypoint hermes -v <home>:/opt/data -v <ws>:/work -w /work <image@digest> \
  --in /work chat --query-file /work/prompt.txt --format stream-json -t <toolsets> --max-turns <n>
```
Raw outputs: `sample-run.jsonl`, `sample-run.stderr`, and `scratch/k_*/out.jsonl`. No output contains the key.

| # | Check | Result |
|---|---|---|
| 1 | Traced tool-using run | Works. Exit 0. Events: `system/init`, many `text` deltas, `tool_use`, `tool_result`, `result`. |
| 2 | Writes to the workspace | The image sets `HERMES_WRITE_SAFE_ROOT=/opt/data`. A write to `/work` was denied (`tool_result.is_error: true`) and the agent then wrote into the home. Setting `HERMES_WRITE_SAFE_ROOT=/work` fixes it. |
| 3 | Approvals | With `approvals.mode: off` tools ran unprompted. With the default (`smart`) a `wc -l` and an `rm data.txt` also ran unprompted in `chat --query-file`. Keep `off` in generated configs so behaviour does not depend on the smart classifier. |
| 4 | `--max-turns 1` | Honoured. Exit 1, `result.exit_code` 1, `error` null, tokens above zero, text explains the tool-call limit was reached. |
| 5 | Memory | Seeded `memories/USER.md` with a date-format preference. Memory on: answer `25.12.2026`. Both flags false: `December 25, 2026`. |
| 6 | Skill | With the skill in the home and toolsets `terminal,file,skills`: `tool_use` `skill_view {"name":"acme-conventions"}` then a file in the exact Acme format. Without the skill: the agent asked what the convention is and wrote nothing. |
| 7 | Tokens | "Reply with OK." with `-t terminal,file`: 3,929 input, 5 output. Line-count task: 12,328 input (4,110 cache read, 4,277 cache write), 182 output, 3 model calls. Skill task: 19,798 input, 239 output. |
| 8 | Concurrency | 4 and 5 containers with separate homes ran at once without interfering. Wall time 38 to 48 s each under that load, 30 s alone. |

Other observations
- `text` events are streaming deltas. Concatenate them; use `result.text` as the final answer.
- When a file write failed, Hermes appended a "File-mutation verifier" warning to `result.text`. Scorers that match the final answer must tolerate trailing text.
- `system/init` has empty `model` and `session_id`. The session id is printed on stderr as `session_id: local-<hex>`.
- Running with NO `-t` (default toolsets) fails every time in this container setup: exit 1, zero tokens, `error` "Gateway could not start ... control listener unavailable". Not investigated further. Always pass `-t`.
- A run leaves gateway files (`gateway.pid`, `gateway.sock`, `kanban.db`, logs) in the home. Homes are disposable.
- The container runs as root. stderr always carries a harmless "install out of sync (pnpm ...)" warning.
- Budget exhaustion and auth failure both exit 1. Tell them apart by tokens: zero tokens means infrastructure error, above zero means the agent ran.

Cost estimate (assumption: Haiku 4.5 at $1 per million input and $5 per million output tokens, ignoring cache discounts; check current pricing): about $0.004 for a no-tool answer, $0.013 for the line-count task, $0.021 for the skill task. A 24-task, 2-configuration, 5-repeat experiment (240 trials) is on the order of $3 to $5.

## M4 findings (Hermes adapter, 2026-11-24, real runs through the Compose stack)

Measured while building the adapter. The API container runs `hermes` as the unprivileged `agent` user (uid 10001).

1. **`--source` breaks `hermes chat`.** Any value other than the default (`cli`) sends the run through the gateway:
   `Error: Gateway does not support source 'eval'`, exit 1, zero tokens. Reproduced without a key with `runuser -u agent -- hermes ... chat --source eval`.
   Without the flag the same command reaches the provider. PLAN section 5's `--source eval` is therefore dropped.
2. **`--run-budget` breaks `hermes chat` in this image.** `Error: Unsupported gateway CLI options: --run-budget ... use agent.run_budget_seconds in config.yaml`,
   exit 1, zero tokens (three attempts on each of 6 trials, no model calls). The cap is now written as `agent.run_budget_seconds` in the generated `config.yaml`
   (task timeout minus a 10 s margin). Whether Hermes honours that key was NOT tested (no trial ran into it).
3. **A bare `off` in config.yaml is a boolean to PyYAML (YAML 1.1).** The generated config quotes `approvals.mode: "off"`. The first real runs were made with the bare form; tool calls ran without
   approval prompts either way, so the earlier results are not affected in practice, but the quoted form is what was verified by the later runs.
4. **stdout is not pure JSON.** Hermes prints a `Session: local-<hex>` line to stdout next to the JSON events. The parser keeps such lines (as `[stdout] ...`) in the trial's stderr text.
5. **`system/init` now carries the model** (`"model": "claude-haiku-4-5"`, empty session id); the spike log had both empty. The session id is in the `result` event, which the adapter stores.
6. ~~**Token accounting.** In the pinned image's `agent/usage_pricing.py`, for the Anthropic wire `input_tokens` is UNCACHED input ...~~ **Superseded by the correction at the end of this file:** the stored data shows `tokens.input` includes cache reads and writes.
7. **Real run results** (claude-haiku-4-5, 3 tasks x 2 configurations x 2 repeats, 12 trials, plus a 6-trial pilot): baseline passed 2 of 6, skills+memory 6 of 6. `skill_view acme-conventions` was called in every skill-task trial of the skills configuration
   and in none of the baseline's. Mean cost per trial at the assumed prices: baseline about $0.015, skills+memory about $0.015, all 12 trials $0.18.
8. **Isolation held:** trial `home` and `workspace` are owned by `agent`; the SQLite file and the source tree stay root-owned. Concurrent trials (concurrency 2) with separate homes and a per-trial `XDG_RUNTIME_DIR` did not interfere.
9. **The acme-conventions skill text used by the spike was not recoverable** (the scratch directory held no `SKILL.md` after history cleanup, and FINDINGS only names it). `skills/acme-conventions/SKILL.md` was written fresh to match the demo tasks, so M4's skill results are not a replication of the spike's skill run.

## M7/M8 round findings (2026-11-24, real runs)

1. **`claude-haiku-5-5` runs.** Hermes v0.23.4 with provider `anthropic` accepted `claude-haiku-5-5`: a one-word task passed, `system/init` names the model, 5,009 input tokens (a no-tool answer with `terminal,file`). Price entry added from the pricing page checked 2026-11-24.
2. **`hermes chat` leaves a gateway daemon behind.** Every run starts `python -m hermes_cli.main --profile default gateway run --quiet --idle-exit` in its own session, parented to init. It survives the kill of the chat process group.
   Consequence found in a probe: a first attempt that hit our timeout during Hermes's 8 to 15 s start-up was killed; the daemon stayed alive holding the trial's `state.db`; the retry deleted and rebuilt the home underneath it and every later attempt failed with
   "A gateway is already running (PID ...)" and "state.db was replaced underneath the gateway" (exit 1, zero tokens, classified as infrastructure, as designed, but it burned all three attempts).
   Fix: `reapProcessesOfHome` kills every process whose environment has `HERMES_HOME=<trial home>` before a retry, after each step and at cleanup. After the fix no trial daemon was left running.
   Also: the health probe (`hermes --version` as root, which the image's shim runs as the `hermes` user) leaves two such daemons of its own; they are idle-exit daemons and were not touched.
3. **Start-up is 8 to 15 s per trial** (first event of the model at about 13 to 15 s on this machine under concurrency 2). A task timeout below about 30 s therefore cannot work.
4. **`agent.run_budget_seconds` is a soft budget, not a kill.** Tested with a 5 s budget on a 60-file task (task timeout 60 s, `RUN_BUDGET_MARGIN_SEC=55`): the agent log says
   `Run budget wrap-up notice injected (budget=5s, elapsed=37s)` (checked between loop iterations, so late), the agent then replied "Done." and exited 0 with tokens above zero (23,253 in / 5,498 out in one trial, 32,841 / 499 in the other).
   The runner scored it as a normal finished trial (exit 0). So the runner's own timeout is the only hard cap.
   With a 16 s task timeout (budget 6 s) the runner's timer fired first: no `result` event, some `text` output seen: classified `timeout`, an agent failure scored 0, tokens 0/0, no retry. (The very first such attempt, before the output appeared, is the one in item 2.)

## Review round findings (2026-11-24 and 25)

1. **Memory seeds leak into unrelated tasks.** A seeded "usual money format" made claude-haiku-4-5 and claude-haiku-5-5 answer `€18,00` to "How much do 12 pens cost in euros? Reply with the number only." (observed on the first task sets; that write-up was removed with them).
2. **The session record is readable by the next step.** Steps of one trial share one `HERMES_HOME`; a baseline agent with no memory found a fact from step 1 by searching its own home (observed on the first task sets; that write-up was removed with them).
3. **A skill is opened only when the request looks related to it.** The `careful-engineering` skill was never loaded in 25 trials where the prompt did not mention it; the Acme skill, named in the prompt, was loaded every time it was needed.
4. ~~**Hermes `result.tokens.input` is uncached input** (usage_pricing.py), confirmed again by cost totals matching expectations~~ **WRONG, see "Correction (2026-11-25)" below: `input` includes the cache tokens, and the cost totals only "matched expectations" because the expectation shared the same error.** `claude-haiku-5-5` works with provider `anthropic` (this part stands).
5. **`hermes chat` leaves a gateway daemon per home**; reading another user's `/proc/<pid>/environ` is denied even for root in the container, so daemons are found through `<home>/gateway.pid`.

## Correction (2026-11-25): what `tokens.input` means

Item 6 of "M4 findings" above says `input` is uncached input. The stored data contradicts that. Across the 915 trials of the three experiments stored at the time (on the first task sets, since removed),
`input - (cache_read + cache_write)` is between 3 and 35 tokens (median 6) and never negative, and in the first real trials a
two-call run reported `input` 8,251 with `cache_write` 4,204 and `cache_read` 0, which only fits if `input` is the total prompt
of both calls. So `input` includes the cache tokens, and costs computed with cache tokens added on top were about four times too high.
`pricing.ts` now prices only the remainder at the input rate, a migration recomputed the stored costs, and the exports were
regenerated. This is inferred from token counts; it has not been checked against a provider invoice.

## Catalog round findings (2026-11-25, real runs)

The sections above were written while the first task sets were in use (release notes in an invented "Acme" format and small coding tasks; they were removed, and the observations in RESULTS.md they point to were replaced). What they say about Hermes still holds. New in this round:

1. **Hermes masks phone numbers in file-read results.** A page that printed `+15415550102` reached the agent as `+154****0102`, so no agent could return the number. Numbers printed as `(541) 555-0102` are not masked. Three fixtures were rewritten for this (RESULTS.md, Part 2). Other formats, and whether a setting turns the masking off, were not tested.
2. **claude-haiku-4-5 almost never opened an installed skill pack; claude-haiku-5-5 usually did.** With the same pack, toolsets and prompts: `skill_view` was called in 0 of 80 pilot trials and 4 of 110 experiment trials by claude-haiku-4-5, against 66 of 80 pilot trials and 351 of 440 experiment trials (80%) by claude-haiku-5-5. (Counted as actual `skill_view` calls; `skills_list` output mentions the name and must not be counted.) The prompts do not name the skill.
3. **How often the skill is opened depends on the prompt.** After the prompts were extended with output-format sentences, claude-haiku-5-5 opened the rulebook in 80% of rules-skill trials (92% with the shorter prompts); on program-list tasks in about half. Trials that opened it passed 99% of the time, trials that did not passed 31% of the time (RESULTS.md, Part 4). This is an observation across two prompt versions, not an experiment on prompts.
4. **Memory files are capped.** `MEMORY.md` at 2,200 characters and `USER.md` at 1,375; a longer seed does not fit, which is why the memory configuration uses condensed rules.
