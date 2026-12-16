import { startServer } from './server.js';

try {
  const engine = await startServer();
  process.stdout.write('GuildDesk engine listening on http://127.0.0.1:47821\n');
  const stop = () => {
    void engine.close().catch(error => {
      console.error(error);
      process.exitCode = 1;
    });
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
