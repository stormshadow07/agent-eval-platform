import { promises as fs } from 'fs';
import * as path from 'path';

/**
 * Kills the gateway daemon that `hermes chat` leaves behind for a trial home, plus anything else carrying that home.
 *
 * Why: `hermes chat` starts a per-home gateway daemon (`hermes_cli.main gateway run --quiet --idle-exit`) in its OWN
 * session, so killing the chat process group does not stop it. A daemon that outlives its attempt keeps the trial's
 * state.db open (the next attempt then rebuilds the home underneath it and Hermes refuses to start: "A gateway is
 * already running", "state.db was replaced underneath the gateway"), and each one holds about 230 MB of memory. In a real
 * run 29 of them used 6.7 GB of the 8 GB given to Docker and stalled the experiment.
 *
 * How: the daemon records itself in `<home>/gateway.pid` as JSON with its pid and `hermes_home`. That file is the
 * primary source, because reading another user's /proc/<pid>/environ needs CAP_SYS_PTRACE and fails in the container
 * even as root. As a fallback (Linux, when readable) every process whose environment has `HERMES_HOME=<home>` is killed.
 * Returns the number of processes signalled.
 */
export async function reapProcessesOfHome(homeDir: string): Promise<number> {
  const killed = new Set<number>();
  const kill = (pid: number) => {
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid || killed.has(pid)) return;
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, 'SIGKILL'); // the daemon is its own session and group leader: the group takes its children too
        killed.add(pid);
      } catch {
        /* already gone */
      }
    }
  };

  try {
    const info = JSON.parse(await fs.readFile(path.join(homeDir, 'gateway.pid'), 'utf8')) as { pid?: unknown; hermes_home?: unknown };
    // Only trust the file when it names this very home (a stale or foreign pid could be reused by another process).
    if (typeof info.pid === 'number' && info.hermes_home === homeDir) kill(info.pid);
  } catch {
    /* no pid file: the daemon never started, or is already cleaned up */
  }

  let entries: string[] = [];
  try {
    entries = await fs.readdir('/proc');
  } catch {
    return killed.size;
  }
  const needle = `HERMES_HOME=${homeDir}`;
  for (const e of entries) {
    if (!/^\d+$/.test(e)) continue;
    try {
      const env = await fs.readFile(`/proc/${e}/environ`, 'latin1');
      if (env.split('\0').includes(needle)) kill(Number(e));
    } catch {
      /* not readable: not ours to read */
    }
  }
  return killed.size;
}
