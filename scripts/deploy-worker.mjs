// Deploy step for the standalone Workers. Cloudflare Workers Builds runs this on every push to
// master: `npm run inbox:release` / `npm run alerts:release`.
//
// Remote D1 migrations run first, and a migration failure stops the deploy, so code never goes live
// ahead of its schema. Both Workers share one database and build from the same push, so one build can
// lose a race to apply the same migration. The retry covers that: the second attempt finds nothing
// left to apply. A migration that is really broken fails both times.
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const WORKERS = ['inbox', 'alerts'];

function runNpmScript(name) {
  // One command string: Windows needs a shell to run npm, and every name here is a constant.
  return spawnSync(`npm run ${name}`, { stdio: 'inherit', shell: true }).status ?? 1;
}

export async function release(worker, { run = runNpmScript, wait = sleep, retryMs = 20_000 } = {}) {
  if (!WORKERS.includes(worker)) {
    console.error(`Unknown worker "${worker}". Use one of: ${WORKERS.join(', ')}`);
    return 1;
  }
  let status = run('db:migrate:remote');
  if (status !== 0) {
    console.error(`Migration failed; retrying once in ${retryMs / 1000}s in case another build was applying it.`);
    await wait(retryMs);
    status = run('db:migrate:remote');
  }
  if (status !== 0) {
    console.error(`Migration failed twice. ${worker} was NOT deployed.`);
    return status;
  }
  return run(`${worker}:deploy`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await release(process.argv[2]);
}
