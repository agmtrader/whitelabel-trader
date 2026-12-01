import { spawn } from 'node:child_process';
import { networkInterfaces } from 'node:os';
import { isIPv4 } from 'node:net';

const children = [];
let shuttingDown = false;
const lanMode = process.argv.includes('--lan');

function findLanAddress() {
  if (process.env.LAN_IP && isIPv4(process.env.LAN_IP)) {
    return process.env.LAN_IP;
  }

  const interfaces = networkInterfaces();
  const addresses = Object.entries(interfaces)
    .flatMap(([name, values]) =>
      (values || [])
        .filter(
          (value) =>
            value.family === 'IPv4' &&
            !value.internal &&
            !value.address.startsWith('169.254.'),
        )
        .map((value) => ({ name, address: value.address })),
    )
    .sort((left, right) => {
      const preferred = /^(en0|wlan0|wi-fi)$/i;
      return Number(preferred.test(right.name)) - Number(preferred.test(left.name));
    });

  if (!addresses.length) {
    throw new Error('Could not find a local IPv4 address. Set LAN_IP and try again.');
  }
  return addresses[0].address;
}

function startProcess(name, command, args, env = process.env) {
  const child = spawn(command, args, {
    stdio: 'inherit',
    shell: false,
    env,
  });

  child.on('exit', (code, signal) => {
    if (shuttingDown) {
      return;
    }

    console.error(
      `[dev] ${name} exited unexpectedly${signal ? ` with signal ${signal}` : ` with code ${code}`}`
    );
    shutdown(typeof code === 'number' ? code : 1);
  });

  children.push(child);
  return child;
}

function shutdown(exitCode = 0) {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }

  setTimeout(() => {
    for (const child of children) {
      if (!child.killed) {
        child.kill('SIGKILL');
      }
    }
    process.exit(exitCode);
  }, 1000).unref();
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log('[dev] starting trader server and Expo web');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

if (lanMode) {
  const lanAddress = findLanAddress();
  const lanEnvironment = {
    ...process.env,
    TRADER_API_HOST: process.env.TRADER_API_HOST || '0.0.0.0',
    TRADER_ALLOWED_ORIGINS:
      process.env.TRADER_ALLOWED_ORIGINS || `http://${lanAddress}:8081`,
    EXPO_PUBLIC_TRADER_API_BASE_URL:
      process.env.EXPO_PUBLIC_TRADER_API_BASE_URL || `http://${lanAddress}:5100`,
  };

  console.log(`[dev] open http://${lanAddress}:8081/app/home on a device on this network`);
  startProcess('trader-server', npm, ['run', 'server'], lanEnvironment);
  startProcess('expo-web', npm, ['run', 'web:lan'], lanEnvironment);
} else {
  startProcess('trader-server', npm, ['run', 'server']);
  startProcess('expo-web', npm, ['run', 'web']);
}
