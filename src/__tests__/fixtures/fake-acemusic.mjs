// Test fixture: a stand-in for the `acemusic` CLI (the real one needs the model).
//
//   acemusic ps             prints the address in use
//   acemusic service start  starts the mock service, prints the address
//   acemusic service stop   stops it
//   acemusic hardware       prints the plan it would choose
//   acemusic download       prints download progress lines
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const stateDir = process.env.FAKE_ACE_STATE ?? process.cwd();
const urlFile = join(stateDir, 'fake-ace-url.txt');
const pidFile = join(stateDir, 'fake-ace-pid.txt');
const serviceScript = fileURLToPath(new URL('./ace-mock-service.mjs', import.meta.url));

const args = process.argv.slice(2);
const command = args[0];

if (command === 'ps') {
  if (existsSync(urlFile)) console.log('service at ' + readFileSync(urlFile, 'utf8').trim());
  else console.log('no service running');
} else if (command === 'service' && args[1] === 'start') {
  // Detached, so the service outlives this command (a real service daemonises
  // the same way; a plain child is killed with its parent on Windows).
  const child = spawn(process.execPath, [serviceScript, urlFile], { stdio: 'ignore', detached: true });
  writeFileSync(pidFile, String(child.pid), 'utf8');
  child.unref();
  // The real CLI blocks until the service answers.
  const wait = setInterval(() => {
    if (!existsSync(urlFile)) return;
    clearInterval(wait);
    console.log('service started at ' + readFileSync(urlFile, 'utf8').trim());
    process.exit(0);
  }, 50);
} else if (command === 'service' && args[1] === 'stop') {
  if (existsSync(pidFile)) {
    try { process.kill(Number(readFileSync(pidFile, 'utf8').trim()), 'SIGTERM'); } catch { /* already gone */ }
  }
  console.log('service stopped');
} else if (command === 'hardware') {
  console.log('recommended: backend mlx, 4-bit language model, streamed');
} else if (command === 'download') {
  for (let i = 1; i <= 3; i++) {
    console.log('downloaded part ' + i + '/3');
  }
} else {
  console.error('unknown command: ' + command);
  process.exit(2);
}
