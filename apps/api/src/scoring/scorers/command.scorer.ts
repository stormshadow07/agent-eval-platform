import { spawn } from 'child_process';
import type { Scorer } from '../scoring';

const OUTPUT_CAP = 20_000;

/**
 * Runs a check command in the workspace as the unprivileged agent user; exit code 0 passes (this is how code tasks
 * are graded). A timeout kills the whole process group. The environment is minimal: no provider key.
 */
export const commandScorer: Scorer = {
  type: 'command',
  score(spec, ctx) {
    if (spec.type !== 'command') throw new Error('wrong spec');
    return new Promise((resolve) => {
      const child = spawn('sh', ['-c', spec.command], {
        cwd: ctx.workspaceDir,
        env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: ctx.workspaceDir, LANG: 'C.UTF-8' },
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        ...(ctx.runAs ?? {}),
      });
      let output = '';
      const collect = (d: Buffer) => {
        if (output.length < OUTPUT_CAP) output += d.toString('utf8');
      };
      child.stdout?.on('data', collect);
      child.stderr?.on('data', collect);
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        if (child.pid !== undefined) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch {
            /* gone */
          }
        }
      }, spec.timeoutSec * 1000);
      const finish = (code: number | null, err?: Error) => {
        clearTimeout(timer);
        const tail = output.trim().split('\n').slice(-8).join('\n').slice(-600);
        const details = { exitCode: code, output: output.slice(0, OUTPUT_CAP) };
        if (err) return resolve({ score: 0, passed: false, reason: `Could not run "${spec.command}": ${err.message}`, details });
        if (timedOut)
          return resolve({
            score: 0,
            passed: false,
            reason: `Command "${spec.command}" timed out after ${spec.timeoutSec}s.${tail ? ` Output so far: ${tail}` : ''}`,
            details,
          });
        if (code === 0) return resolve({ score: 1, passed: true, reason: `Command "${spec.command}" exited 0.`, details });
        resolve({ score: 0, passed: false, reason: `Command "${spec.command}" exited ${code}.${tail ? ` Output: ${tail}` : ''}`, details });
      };
      child.once('error', (e) => finish(null, e));
      child.once('close', (code) => finish(code));
    });
  },
};
