import { exitMeaning, type LaunchdJob } from './collectors/launchd.ts';
import type { Container } from './collectors/docker.ts';

// One fixed ramp for every kind of thing Minder shows.
// 0 fine, 1 worth knowing, 2 needs attention, 3 broken.
export type Severity = 0 | 1 | 2 | 3;

export type State =
  | 'running'
  | 'idle'
  | 'scheduled'
  | 'starting'
  | 'stopped'
  | 'disabled'
  | 'retired'
  | 'degraded'
  | 'crashloop'
  | 'failed'
  | 'unknown';

export type Verdict = { state: State; severity: Severity; status: string };

export function launchdVerdict(job: LaunchdJob): Verdict {
  if (job.parseError) return { state: 'failed', severity: 2, status: `Plist could not be read: ${job.parseError}` };
  if (job.retired && !job.loaded) return { state: 'retired', severity: 0, status: 'Retired (plist renamed .disabled)' };
  if (!job.programExists) {
    return { state: 'failed', severity: 3, status: 'Its program or script no longer exists' };
  }
  if (job.disabledOverride && !job.loaded) return { state: 'disabled', severity: 0, status: 'Disabled' };
  const shouldRun = job.keepAlive || (job.runAtLoad && !job.schedule);
  if (!job.loaded) {
    return shouldRun
      ? { state: 'stopped', severity: 2, status: 'Not loaded, though it is set to run' }
      : { state: 'stopped', severity: 1, status: 'Not loaded' };
  }
  if (job.pid) return { state: 'running', severity: 0, status: 'Running' };

  const code = job.lastExitCode;
  const failedExit = code !== null && code !== undefined && code !== 0;
  if (job.keepAlive) {
    if (failedExit || (job.runs ?? 0) > 3) {
      return {
        state: 'crashloop',
        severity: 3,
        status: `Keeps exiting (${exitMeaning(code, job.lastExitText)}), ${job.runs ?? 0} restarts`,
      };
    }
    return { state: 'starting', severity: 1, status: 'Waiting to restart' };
  }
  if (job.schedule) {
    return failedExit
      ? { state: 'failed', severity: 3, status: `Last run failed: ${exitMeaning(code, job.lastExitText)}` }
      : { state: 'scheduled', severity: 0, status: code === 0 ? 'Last run succeeded' : 'Waiting for its first run' };
  }
  return failedExit
    ? { state: 'failed', severity: 2, status: `Exited: ${exitMeaning(code, job.lastExitText)}` }
    : { state: 'idle', severity: 0, status: code === 0 ? 'Ran and exited cleanly' : 'Loaded, not running' };
}

export function containerVerdict(c: Container): Verdict {
  switch (c.state) {
    case 'running':
      if (c.health === 'unhealthy') return { state: 'degraded', severity: 2, status: 'Running but unhealthy' };
      if (c.health === 'starting') return { state: 'starting', severity: 1, status: 'Starting, health check pending' };
      return { state: 'running', severity: 0, status: c.health === 'healthy' ? 'Running, healthy' : 'Running' };
    case 'restarting':
      return { state: 'crashloop', severity: 3, status: `Restarting over and over (${c.restartCount} restarts)` };
    case 'paused':
      return { state: 'stopped', severity: 1, status: 'Paused' };
    case 'created':
      return { state: 'stopped', severity: 0, status: 'Created, never started' };
    case 'dead':
      return { state: 'failed', severity: 3, status: 'Dead' };
    case 'exited': {
      if (c.exitCode === 0) {
        const finishedTask = c.restartPolicy === 'no';
        return { state: finishedTask ? 'idle' : 'stopped', severity: finishedTask ? 0 : 1, status: finishedTask ? 'Finished' : 'Stopped' };
      }
      // 143 and 137 are what `docker stop` leaves behind: a stop, not a crash.
      if (c.exitCode === 143 || c.exitCode === 137) {
        return { state: 'stopped', severity: 1, status: `Stopped (exit ${c.exitCode})` };
      }
      const wanted = c.restartPolicy === 'always' || c.restartPolicy === 'unless-stopped';
      return { state: 'failed', severity: wanted ? 3 : 2, status: `Exited with code ${c.exitCode}` };
    }
    default:
      return { state: 'unknown', severity: 1, status: c.state };
  }
}

export function worst(verdicts: Verdict[]): Severity {
  return verdicts.reduce<Severity>((max, v) => (v.severity > max ? v.severity : max), 0);
}
