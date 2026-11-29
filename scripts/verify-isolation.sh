#!/bin/sh
# Checks, from INSIDE the running api container, what an agent (a slot user) can and cannot reach.
#
#   docker compose cp scripts/verify-isolation.sh api:/tmp/verify-isolation.sh
#   docker compose exec -T api sh /tmp/verify-isolation.sh
#
# Expected: HTTP 401 for the API calls, "Permission denied" for everything else except the user's own trial directory.
# It creates two throw-away trial directories under /trials and removes them at the end. It makes no model call.
as() { u=$1; shift; runuser -u "$u" -- sh -c "$*" 2>&1 | head -3; }
mkdir -p /trials/probe-agent1 /trials/probe-agent2
chown agent1:agent1 /trials/probe-agent1
chmod 700 /trials/probe-agent1
chown agent2:agent2 /trials/probe-agent2
chmod 700 /trials/probe-agent2
echo "SECRET-OF-AGENT2" > /trials/probe-agent2/secret.txt
chown agent2 /trials/probe-agent2/secret.txt

echo "=== the probe user";                                   as agent1 'id'
echo "=== 1. API without a token: expect HTTP 401"
as agent1 'curl -s -o /dev/null -w "HTTP %{http_code}\n" http://localhost:3000/api/experiments'
echo "=== 2. API with a guessed token: expect HTTP 401"
as agent1 'curl -s -o /dev/null -w "HTTP %{http_code}\n" -H "x-api-token: guess" http://localhost:3000/api/experiments'
echo "=== 3. the token file: expect Permission denied";      as agent1 'cat /secret/api-token'
echo "=== 4. the database: expect Permission denied"
as agent1 'cat /app/data/evals.sqlite | head -c 50'
as agent1 'ls /app/data'
echo "=== 5. source, task sets, skills, exports: expect Permission denied"
as agent1 'ls /app'
as agent1 'cat /app/skills/catalog-extraction-rules/SKILL.md'
as agent1 'cat /app/task-sets/catalog-pool/tasks.yaml'
as agent1 'ls /app/experiments'
echo "=== 6. search the filesystem for a sentence of the skill pack: expect nothing but 'finished'"
# the pattern is assembled at run time so this script does not contain it as one string and cannot match itself
as agent1 'P="Gym Basics - Lev"; grep -rl "${P}el 1" / --exclude-dir=proc --exclude-dir=sys 2>/dev/null | head -5; echo finished'
echo "=== 7. other trials: listing and reading denied"
as agent1 'ls /trials'
as agent1 'ls /trials/probe-agent2'
as agent1 'cat /trials/probe-agent2/secret.txt'
echo "=== 8. its own trial directory works"
as agent1 'echo mine > /trials/probe-agent1/x && cat /trials/probe-agent1/x'
echo "=== 9. the API process environment is not readable"
as agent1 'cat /proc/1/environ | head -c 100'
rm -rf /trials/probe-agent1 /trials/probe-agent2
