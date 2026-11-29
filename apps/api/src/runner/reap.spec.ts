import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { reapProcessesOfHome } from './reap';

const linux = process.platform === 'linux' ? it : it.skip; // reads /proc

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const sleeper = (env: Record<string, string> = {}) =>
  spawn('sleep', ['60'], { detached: true, stdio: 'ignore', env: { PATH: process.env.PATH, ...env } });
const settle = () => new Promise((r) => setTimeout(r, 150));

describe('reapProcessesOfHome', () => {
  it('kills the daemon named in <home>/gateway.pid (its own session), and nothing else', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'reap-'));
    const daemon = sleeper();
    const bystander = sleeper();
    await fs.writeFile(path.join(home, 'gateway.pid'), JSON.stringify({ pid: daemon.pid, kind: 'hermes-gateway', hermes_home: home }));
    await settle();
    expect(await reapProcessesOfHome(home)).toBe(1);
    await settle();
    expect(alive(daemon.pid as number)).toBe(false);
    expect(alive(bystander.pid as number)).toBe(true);
    process.kill(bystander.pid as number, 'SIGKILL');
  });

  it('ignores a pid file that names a different home (the pid may belong to someone else by now)', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'reap-'));
    const other = sleeper();
    await fs.writeFile(path.join(home, 'gateway.pid'), JSON.stringify({ pid: other.pid, hermes_home: '/some/other/home' }));
    await settle();
    expect(await reapProcessesOfHome(home)).toBe(0);
    expect(alive(other.pid as number)).toBe(true);
    process.kill(other.pid as number, 'SIGKILL');
  });

  linux('also kills processes that carry the trial HERMES_HOME in their environment', async () => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'reap-'));
    const mine = sleeper({ HERMES_HOME: home });
    const other = sleeper({ HERMES_HOME: home + '-other' });
    await settle();
    expect(await reapProcessesOfHome(home)).toBe(1);
    await settle();
    expect(alive(mine.pid as number)).toBe(false);
    expect(alive(other.pid as number)).toBe(true);
    process.kill(other.pid as number, 'SIGKILL');
  });

  it('does nothing and does not throw when there is no pid file and nothing matches', async () => {
    expect(await reapProcessesOfHome('/nonexistent/home')).toBe(0);
  });
});
