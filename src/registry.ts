import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

// What Minder itself set up for each service it added, so `remove` can undo
// exactly that and nothing else.
export type Registered = {
  name: string;
  label: string;
  plist: string;
  run: string;
  dir: string;
  port?: number;
  log: string;
  description?: string;
  tailnet?: { httpsPort: number; url: string };
  public?: { host: string; tunnelConfig: string; connectorLabel?: string; accessAppId?: string; accessPolicyId?: string; open: boolean };
  createdAt: string;
};

export function registryPath(): string {
  return process.env.MINDER_REGISTRY || join(homedir(), '.config/minder/services.json');
}

export async function readRegistry(path = registryPath()): Promise<Registered[]> {
  try {
    const data = JSON.parse(await readFile(path, 'utf8'));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

export async function writeRegistry(entries: Registered[], path = registryPath()): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  await writeFile(tmp, `${JSON.stringify(entries, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, path);
}
