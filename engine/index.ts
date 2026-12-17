import { startServer } from './server.js';
import { loadEngineConfig } from './runtimePaths.js';

try {
  loadEngineConfig();
  const engine = await startServer();
  process.stdout.write('GuildDesk engine listening on http://127.0.0.1:47821\n');
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    process.stdin.pause();
    void engine.close().catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  if (process.env.GUILDDESK_MANAGED === '1') {
    process.stdin.setEncoding('utf8');
    let command = '';
    process.stdin.on('data', chunk => {
      command = (command + chunk).slice(-128);
      if (command.includes('shutdown\n')) stop();
    });
    process.stdin.once('end', stop);
    process.stdin.resume();
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
