import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configPath, loadConfig } from './config.ts';
import { makeRunner } from './exec.ts';
import { App } from './server.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

async function main(): Promise<void> {
  const file = configPath();
  const cfg = await loadConfig(file);
  const home = process.env.HOME || homedir();
  const run = makeRunner({
    HOME: home,
    USER: process.env.USER,
    LANG: 'en_US.UTF-8',
    PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    DOCKER_HOST: process.env.DOCKER_HOST || cfg.dockerHost,
    HOMEBREW_NO_AUTO_UPDATE: '1',
    HOMEBREW_NO_ANALYTICS: '1',
    HOMEBREW_NO_ENV_HINTS: '1',
  });

  const app = new App({ cfg, run, webDir: join(root, 'web'), configFile: file });
  await app.activity.load();
  const server = app.server();

  server.listen(cfg.listen.port, cfg.listen.host, () => {
    console.log(`Minder listening on http://${cfg.listen.host}:${cfg.listen.port} (config ${file})`);
  });
  server.on('error', (error) => {
    console.error(`Minder could not listen on ${cfg.listen.host}:${cfg.listen.port}: ${error.message}`);
    process.exit(1);
  });
  void app.warm();

  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
