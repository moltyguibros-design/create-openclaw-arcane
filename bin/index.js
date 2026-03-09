#!/usr/bin/env node
/**
 * create-openclaw-arcane — One-command OpenClaw Arcane ecosystem installer.
 *
 * Usage:
 *   npx create-openclaw-arcane              # full install (interactive)
 *   npx create-openclaw-arcane --all        # install everything, no prompts
 *   npx create-openclaw-arcane --node-only  # just the node layer
 *   npx create-openclaw-arcane --dry-run    # show what would happen
 *   npx create-openclaw-arcane --update     # refresh existing install
 *   npx create-openclaw-arcane --status     # check what's installed
 *
 * Layers:
 *   1. openclaw-node   — identity, skills, souls, daemon, Mission Control
 *   2. openclaw        — multi-channel AI gateway (npm global)
 *   3. openclaw-mesh   — NATS, shared folder, mesh CLI (requires Tailscale)
 */

const { execSync, spawnSync } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');
const readline = require('readline');

// ── Colors ──
const c = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  cyan: '\x1b[36m',
  magenta: '\x1b[35m',
};

const BANNER = `
${c.magenta}${c.bold}╔══════════════════════════════════════════════════════════╗
║              create-openclaw-arcane v1.0.0                ║
║       Full OpenClaw Arcane Ecosystem Installer            ║
╚══════════════════════════════════════════════════════════╝${c.reset}
`;

const OPENCLAW_ROOT = path.join(os.homedir(), '.openclaw');
const WORKSPACE = path.join(OPENCLAW_ROOT, 'workspace');

// ── Helpers ──

function log(msg) { console.log(msg); }
function info(msg) { console.log(`${c.cyan}ℹ${c.reset} ${msg}`); }
function ok(msg) { console.log(`${c.green}✓${c.reset} ${msg}`); }
function warn(msg) { console.log(`${c.yellow}⚠${c.reset} ${msg}`); }
function fail(msg) { console.log(`${c.red}✗${c.reset} ${msg}`); }
function step(msg) { console.log(`\n${c.bold}${c.cyan}── ${msg} ──${c.reset}`); }

function has(cmd) {
  try {
    execSync(`command -v ${cmd}`, { stdio: 'pipe' });
    return true;
  } catch { return false; }
}

function run(cmd, opts = {}) {
  const { silent = false, canFail = false } = opts;
  try {
    const result = execSync(cmd, {
      stdio: silent ? 'pipe' : 'inherit',
      timeout: 300000, // 5 min
      env: { ...process.env, FORCE_COLOR: '1' },
    });
    return result ? result.toString().trim() : '';
  } catch (err) {
    if (!canFail) throw err;
    return null;
  }
}

function runSilent(cmd) {
  return run(cmd, { silent: true, canFail: true });
}

function ask(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(`${c.yellow}?${c.reset} ${question} `, (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase());
    });
  });
}

// ── Detection ──

function detect() {
  const status = {
    os: process.platform === 'darwin' ? 'macos' : process.platform === 'linux' ? 'linux' : 'other',
    node: has('node'),
    nodeVersion: runSilent('node -e "console.log(process.versions.node)"') || 'none',
    git: has('git'),
    python: has('python3') || has('python'),
    // Layer 1: Node
    nodeInstalled: fs.existsSync(path.join(WORKSPACE, 'SOUL.md')),
    daemonRunning: false,
    mcInstalled: fs.existsSync(path.join(WORKSPACE, 'projects', 'mission-control', 'package.json'))
      || fs.existsSync(path.join(OPENCLAW_ROOT, 'mission-control', 'package.json')),
    skillCount: 0,
    // Layer 2: Gateway
    gatewayInstalled: has('openclaw'),
    gatewayVersion: runSilent('openclaw --version') || 'none',
    // Layer 3: Mesh
    tailscale: has('tailscale'),
    tailscaleIp: runSilent('tailscale ip -4 2>/dev/null') || null,
    meshInstalled: has('mesh') || fs.existsSync(path.join(os.homedir(), 'openclaw', 'bin', 'mesh')),
    nats: false,
  };

  // Daemon running?
  if (status.os === 'macos') {
    const out = runSilent('launchctl list | grep ai.openclaw.memory-daemon');
    status.daemonRunning = !!out;
  } else if (status.os === 'linux') {
    const out = runSilent('systemctl --user is-active openclaw-memory-daemon 2>/dev/null');
    status.daemonRunning = out === 'active';
  }

  // Skill count
  try {
    const skillsDir = path.join(WORKSPACE, 'skills');
    if (fs.existsSync(skillsDir)) {
      status.skillCount = fs.readdirSync(skillsDir)
        .filter(d => {
          const p = path.join(skillsDir, d);
          return fs.statSync(p).isDirectory() && d !== 'dist' && d !== 'scripts';
        }).length;
    }
  } catch {}

  // NATS — check localhost (Ubuntu) and remote via OPENCLAW_NATS env (macOS)
  if (status.tailscaleIp) {
    const natsCheck = runSilent('curl -s --max-time 2 http://localhost:4222/ 2>/dev/null');
    status.nats = natsCheck !== null && natsCheck.includes('server_name');
    // If not local, try reading OPENCLAW_NATS from env file
    if (!status.nats) {
      try {
        const envFile = path.join(OPENCLAW_ROOT, 'openclaw.env');
        if (fs.existsSync(envFile)) {
          const envContent = fs.readFileSync(envFile, 'utf8');
          const match = envContent.match(/OPENCLAW_NATS=nats:\/\/([^:\s]+):(\d+)/);
          if (match) {
            const remoteCheck = runSilent(`curl -s --max-time 2 http://${match[1]}:${match[2]}/ 2>/dev/null`);
            status.nats = remoteCheck !== null && remoteCheck.includes('server_name');
            if (status.nats) status.natsHost = match[1];
          }
        }
      } catch {}
    }
  }

  return status;
}

function printStatus(s) {
  step('System');
  info(`OS: ${s.os} | Node: ${s.nodeVersion} | Git: ${s.git ? 'yes' : 'no'} | Python: ${s.python ? 'yes' : 'no'}`);

  step('Layer 1: Node (openclaw-node)');
  if (s.nodeInstalled) {
    ok(`Installed — ${s.skillCount} skills, daemon ${s.daemonRunning ? 'running' : 'stopped'}, MC ${s.mcInstalled ? 'installed' : 'missing'}`);
  } else {
    fail('Not installed');
  }

  step('Layer 2: Gateway (openclaw)');
  if (s.gatewayInstalled) {
    ok(`Installed — v${s.gatewayVersion}`);
  } else {
    fail('Not installed');
  }

  step('Layer 3: Mesh (openclaw-mesh)');
  if (!s.tailscale) {
    info('Tailscale not installed — mesh not available');
  } else if (!s.tailscaleIp) {
    warn('Tailscale installed but not connected');
  } else if (s.meshInstalled) {
    ok(`Installed — Tailscale ${s.tailscaleIp}, NATS ${s.nats ? (s.natsHost ? 'remote ' + s.natsHost : 'running') : 'not detected'}`);
  } else {
    info(`Tailscale connected (${s.tailscaleIp}) but mesh not deployed`);
  }
}

// ── Layer Installers ──

async function installNode(flags) {
  step('Layer 1: openclaw-node');
  info('Deploying identity, skills, souls, daemon, Mission Control...');

  // Clone or update the repo
  const repoDir = path.join(os.tmpdir(), 'openclaw-node-install');
  const repoUrl = 'https://github.com/moltyguibros-design/openclaw-node.git';

  try {
    if (fs.existsSync(path.join(repoDir, '.git'))) {
      info('Updating existing clone...');
      run(`git -C "${repoDir}" pull --ff-only`, { canFail: true });
    } else {
      // Clean up any partial clone from a previous failed run
      if (fs.existsSync(repoDir)) {
        fs.rmSync(repoDir, { recursive: true, force: true });
      }
      info('Cloning openclaw-node...');
      run(`git clone --depth 1 "${repoUrl}" "${repoDir}"`);
    }
  } catch (err) {
    fail('Could not clone openclaw-node repository.');
    fail('Check your internet connection and try again.');
    fail(`Details: ${err.message}`);
    process.exit(1);
  }

  // Run install.sh
  const installFlags = ['--skip-mesh'];  // meta-installer handles mesh separately
  if (flags.dryRun) installFlags.push('--dry-run');
  if (flags.update) installFlags.push('--update');

  run(`bash "${path.join(repoDir, 'install.sh')}" ${installFlags.join(' ')}`);
  ok('openclaw-node installed');
}

async function installGateway(flags) {
  step('Layer 2: openclaw (gateway)');

  if (flags.dryRun) {
    info(`[dry-run] Would run: ${process.platform === 'linux' ? 'sudo ' : ''}npm install -g openclaw`);
    return;
  }

  const s = detect();
  if (s.gatewayInstalled && !flags.update) {
    ok(`Already installed (v${s.gatewayVersion})`);
    return;
  }

  info('Installing openclaw gateway globally...');
  // Linux typically needs sudo for npm -g; macOS with Homebrew node doesn't
  const npmGlobal = process.platform === 'linux' ? 'sudo npm install -g openclaw' : 'npm install -g openclaw';
  run(npmGlobal);

  // Check if gateway launchd/systemd service exists
  if (s.os === 'macos') {
    const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', 'ai.openclaw.gateway.plist');
    if (!fs.existsSync(plist)) {
      info('Gateway installed but no launchd service registered.');
      info('Run the gateway manually with: openclaw gateway');
      info('Or create a launchd plist to run it as a service.');
    }
  }

  ok('openclaw gateway installed');
}

async function installMesh(flags) {
  step('Layer 3: openclaw-mesh');

  const s = detect();

  if (!s.tailscale) {
    info('Tailscale not installed — skipping mesh layer');
    info('Install Tailscale (https://tailscale.com) to enable multi-node mesh');
    return;
  }

  if (!s.tailscaleIp) {
    warn('Tailscale installed but not connected — skipping mesh');
    warn('Connect Tailscale and re-run with --update to enable mesh');
    return;
  }

  if (flags.dryRun) {
    info(`[dry-run] Would run: npx openclaw-mesh (Tailscale IP: ${s.tailscaleIp})`);
    return;
  }

  if (s.meshInstalled && !flags.update) {
    ok('Already installed');
    return;
  }

  info(`Tailscale connected: ${s.tailscaleIp}`);
  info('Deploying mesh network (NATS, agent, shared folder, health/repair)...');
  run('npx openclaw-mesh', { canFail: true });
  ok('openclaw-mesh installed');
}

// ── Main ──

async function main() {
  const args = process.argv.slice(2);
  const flags = {
    all: args.includes('--all'),
    nodeOnly: args.includes('--node-only'),
    gatewayOnly: args.includes('--gateway-only'),
    meshOnly: args.includes('--mesh-only'),
    dryRun: args.includes('--dry-run'),
    update: args.includes('--update'),
    status: args.includes('--status'),
    help: args.includes('--help') || args.includes('-h'),
  };

  if (flags.help) {
    log(BANNER);
    log(`Usage: npx create-openclaw-arcane [options]`);
    log('');
    log('Options:');
    log('  --all           Install all layers, no prompts');
    log('  --node-only     Install only the node layer');
    log('  --gateway-only  Install only the gateway');
    log('  --mesh-only     Install only the mesh layer');
    log('  --update        Refresh existing install');
    log('  --dry-run       Show what would happen');
    log('  --status        Check what\'s installed');
    log('  -h, --help      Show this help');
    return;
  }

  log(BANNER);

  // Preflight checks
  if (!has('node')) {
    fail('Node.js not found. Install Node.js 18+ first.');
    process.exit(1);
  }
  const nodeVer = parseInt(process.versions.node.split('.')[0]);
  if (nodeVer < 18) {
    fail(`Node.js 18+ required (found v${process.versions.node})`);
    process.exit(1);
  }
  if (!has('git')) {
    fail('Git not found. Install git first.');
    process.exit(1);
  }

  // Status mode
  if (flags.status) {
    const s = detect();
    printStatus(s);
    return;
  }

  // Detect current state
  const s = detect();
  info(`Detected: ${s.os} | Node ${s.nodeVersion} | ${s.nodeInstalled ? 'existing install' : 'fresh install'}`);

  // Single-layer modes
  if (flags.nodeOnly) {
    await installNode(flags);
    return;
  }
  if (flags.gatewayOnly) {
    await installGateway(flags);
    return;
  }
  if (flags.meshOnly) {
    await installMesh(flags);
    return;
  }

  // Full install — interactive or --all
  let installLayers = { node: true, gateway: true, mesh: true };

  if (!flags.all && process.stdin.isTTY) {
    // Interactive mode — ask what to install
    step('What to install');

    if (s.nodeInstalled && !flags.update) {
      const ans = await ask('openclaw-node already installed. Reinstall/update? (y/N)');
      installLayers.node = ans === 'y' || ans === 'yes';
      if (installLayers.node) flags.update = true;
    }

    if (s.gatewayInstalled && !flags.update) {
      const ans = await ask(`openclaw gateway v${s.gatewayVersion} installed. Update? (y/N)`);
      installLayers.gateway = ans === 'y' || ans === 'yes';
    } else if (!s.gatewayInstalled) {
      const ans = await ask('Install openclaw gateway? (Y/n)');
      installLayers.gateway = ans !== 'n' && ans !== 'no';
    }

    if (!s.tailscale) {
      installLayers.mesh = false;
      info('Tailscale not found — mesh layer skipped');
    } else if (!s.tailscaleIp) {
      installLayers.mesh = false;
      warn('Tailscale not connected — mesh layer skipped');
    } else if (s.meshInstalled && !flags.update) {
      const ans = await ask('openclaw-mesh already installed. Update? (y/N)');
      installLayers.mesh = ans === 'y' || ans === 'yes';
    }
  }

  // Execute
  if (installLayers.node) await installNode(flags);
  if (installLayers.gateway) await installGateway(flags);
  if (installLayers.mesh) await installMesh(flags);

  // Summary
  log('');
  step('Installation Complete');
  const final = detect();
  printStatus(final);

  log('');
  log(`${c.bold}Next steps:${c.reset}`);
  log(`  1. Edit env file:       nano ~/.openclaw/openclaw.env`);
  log(`  2. Start Mission Control: cd ${final.mcInstalled ? WORKSPACE + '/projects/mission-control' : '~/.openclaw/mission-control'} && npm run dev`);
  log(`  3. View dashboard:      http://localhost:3000`);
  if (final.gatewayInstalled) {
    log(`  4. Start gateway:       openclaw gateway`);
  }
  if (final.meshInstalled) {
    log(`  5. Mesh status:         mesh status`);
    log(`  6. Mesh health:         mesh health --all`);
  }
  log('');
}

main().catch((err) => {
  fail(`Fatal: ${err.message}`);
  process.exit(1);
});
