import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadEnvFile } from 'node:process';

export function resolveEnginePaths(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
  platform: NodeJS.Platform = process.platform,
) {
  const production = env.NODE_ENV === 'production' || Boolean(env.GUILDDESK_DATA_DIR);
  const dataDir = env.GUILDDESK_DATA_DIR
    ? resolve(env.GUILDDESK_DATA_DIR)
    : production
      ? join(platform === 'win32' ? (env.APPDATA || join(homedir(), 'AppData', 'Roaming')) : join(homedir(), '.local', 'share'), 'GuildDesk')
      : resolve(cwd, 'data.local');
  return {
    dataDir,
    configPath: join(production ? dataDir : cwd, '.env'),
    databasePath: env.GUILDDESK_DB_PATH === ':memory:'
      ? ':memory:'
      : env.GUILDDESK_DB_PATH
        ? resolve(production ? dataDir : cwd, env.GUILDDESK_DB_PATH)
        : join(dataDir, 'guilddesk.sqlite'),
  };
}

export function loadEngineConfig() {
  const paths = resolveEnginePaths();
  mkdirSync(paths.dataDir, { recursive: true });
  if (existsSync(paths.configPath)) loadEnvFile(paths.configPath);
}
