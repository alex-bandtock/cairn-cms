/**
 * Opaque-box process execution, built SDK/CLI/tsc resolvers, bash/Docker/Compose/HCL
 * validators, and Playwright browser helpers for Cairn CMS E2E tests.
 *
 * This is the ONLY file in `tests/e2e/` permitted to call dynamic `import(...)`
 * for built `packages/sdk/dist` and `playwright-core`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { getConfig } from './config.mjs';

/**
 * Safely execute a subprocess (`shell: false`), capturing stdout/stderr and timing.
 *
 * @param {string} cmd
 * @param {string[]} [args=[]]
 * @param {{
 *   cwd?: string,
 *   env?: NodeJS.ProcessEnv,
 *   timeoutMs?: number,
 *   input?: string | Buffer,
 * }} [opts]
 * @returns {Promise<{ code: number | null, signal: NodeJS.Signals | null, stdout: string, stderr: string, durationMs: number, timedOut: boolean }>}
 */
export function runCommand(cmd, args = [], opts = {}) {
  const cfg = getConfig();
  const cwd = opts.cwd || cfg.repoRoot;
  const env = opts.env ? { ...process.env, ...opts.env } : process.env;
  const timeoutMs = opts.timeoutMs ?? 60000;

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    const child = spawn(cmd, args, {
      cwd,
      env,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const stdoutChunks = [];
    const stderrChunks = [];
    let timedOut = false;
    let killTimer = null;

    child.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
    child.stderr.on('data', (chunk) => stderrChunks.push(chunk));

    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            try {
              child.kill('SIGTERM');
            } catch {
              // ignore
            }
            killTimer = setTimeout(() => {
              try {
                child.kill('SIGKILL');
              } catch {
                // ignore
              }
            }, 2000);
          }, timeoutMs)
        : null;

    child.once('error', (err) => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      reject(err);
    });

    child.once('close', (code, signal) => {
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve({
        code,
        signal,
        stdout: Buffer.concat(stdoutChunks).toString('utf8'),
        stderr: Buffer.concat(stderrChunks).toString('utf8'),
        durationMs: Date.now() - startedAt,
        timedOut,
      });
    });

    if (opts.input !== undefined) {
      child.stdin.write(opts.input);
    }
    child.stdin.end();
  });
}

// ---------------------------------------------------------------------------
// Built SDK, CLI, and TypeScript (`tsc`) runtime resolvers
// ---------------------------------------------------------------------------

/**
 * Dynamically import the built `@cairn-cms/sdk` ESM bundle (`packages/sdk/dist/...`).
 * Throws an explicit, actionable error if the SDK has not been built yet.
 * @param {string} [repoRoot]
 */
export async function loadBuiltSdk(repoRoot) {
  const root = path.resolve(repoRoot || getConfig().repoRoot);
  const sdkDir = path.join(root, 'packages', 'sdk');
  const pkgJsonPath = path.join(sdkDir, 'package.json');

  const candidates = [];
  if (fs.existsSync(pkgJsonPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    const exp = pkg.exports?.['.'];
    if (typeof exp === 'string') {
      candidates.push(path.resolve(sdkDir, exp));
    } else if (exp && typeof exp === 'object') {
      if (typeof exp.import === 'string') candidates.push(path.resolve(sdkDir, exp.import));
      if (typeof exp.import?.default === 'string') {
        candidates.push(path.resolve(sdkDir, exp.import.default));
      }
      if (typeof exp.default === 'string') candidates.push(path.resolve(sdkDir, exp.default));
    }
    if (typeof pkg.module === 'string') candidates.push(path.resolve(sdkDir, pkg.module));
    if (typeof pkg.main === 'string') candidates.push(path.resolve(sdkDir, pkg.main));
  }

  candidates.push(
    path.join(sdkDir, 'dist', 'index.js'),
    path.join(sdkDir, 'dist', 'index.mjs')
  );

  const distEntry = candidates.find((p) => fs.existsSync(p));
  if (!distEntry) {
    throw new Error(
      `Built @cairn-cms/sdk artifact not found under ${sdkDir}/dist. Checked: ${candidates.join(', ')}. Build it first with: pnpm --filter @cairn-cms/sdk build`
    );
  }

  return import(pathToFileURL(distEntry).href);
}

/**
 * Resolve the built `@cairn-cms/cli` entrypoint under `packages/cli/dist/`.
 * @param {string} [repoRoot]
 * @returns {{ cliPath: string, runCli: (args?: string[], opts?: object) => Promise<any> }}
 */
export function resolveBuiltCli(repoRoot) {
  const root = path.resolve(repoRoot || getConfig().repoRoot);
  const cliDir = path.join(root, 'packages', 'cli');
  const pkgJsonPath = path.join(cliDir, 'package.json');

  const candidates = [];
  if (fs.existsSync(pkgJsonPath)) {
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    if (typeof pkg.bin === 'string') {
      candidates.push(path.resolve(cliDir, pkg.bin));
    } else if (pkg.bin && typeof pkg.bin === 'object') {
      if (typeof pkg.bin.cairn === 'string') {
        candidates.push(path.resolve(cliDir, pkg.bin.cairn));
      }
      for (const binRel of Object.values(pkg.bin)) {
        if (typeof binRel === 'string') candidates.push(path.resolve(cliDir, binRel));
      }
    }
    if (typeof pkg.main === 'string') {
      candidates.push(path.resolve(cliDir, pkg.main));
    }
  }

  candidates.push(
    path.join(cliDir, 'dist', 'index.js'),
    path.join(cliDir, 'dist', 'cli.js'),
    path.join(cliDir, 'dist', 'index.mjs')
  );

  const cliPath = candidates.find((p) => fs.existsSync(p));
  if (!cliPath) {
    throw new Error(
      `Built @cairn-cms/cli artifact not found under ${cliDir}/dist. Checked: ${candidates.join(', ')}. Build it first with: pnpm --filter @cairn-cms/cli build`
    );
  }

  return {
    cliPath,
    runCli: (args = [], opts = {}) => runCommand(process.execPath, [cliPath, ...args], opts),
  };
}

/**
 * Resolve the `tsc` binary from `<repoRoot>/node_modules/.bin/tsc` or PATH.
 * @param {string} [repoRoot]
 * @returns {Promise<string>}
 */
export async function resolveTscBin(repoRoot) {
  const root = path.resolve(repoRoot || getConfig().repoRoot);
  const candidates = [
    path.join(root, 'node_modules', '.bin', 'tsc'),
    path.join(root, 'packages', 'sdk', 'node_modules', '.bin', 'tsc'),
    path.join(root, 'packages', 'cli', 'node_modules', '.bin', 'tsc'),
    path.join(root, 'apps', 'api', 'node_modules', '.bin', 'tsc'),
  ];

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }

  const which = await runCommand('which', ['tsc'], { cwd: root, timeoutMs: 5000 }).catch(
    () => null
  );
  if (which && which.code === 0 && which.stdout.trim()) {
    return which.stdout.trim().split('\n')[0];
  }

  throw new Error(
    `Could not locate 'tsc' binary in ${root}/node_modules/.bin/tsc or PATH. Run pnpm install at repo root first.`
  );
}

/**
 * Write TypeScript files into a temporary directory, execute `tsc --noEmit --strict`,
 * and clean up the temporary directory automatically.
 *
 * @param {Record<string, string>} filesMap Relative file path -> file content
 * @param {{ repoRoot?: string, compilerOptions?: Record<string, unknown> }} [opts]
 */
export async function compileTypeScriptInTempDir(filesMap, opts = {}) {
  const tscBin = await resolveTscBin(opts.repoRoot);
  const repoRoot = path.resolve(opts.repoRoot || getConfig().repoRoot);
  const sdkDistTypes = path.join(repoRoot, 'packages', 'sdk', 'dist', 'index.d.ts');
  const defaultPaths = fs.existsSync(sdkDistTypes)
    ? { '@cairn-cms/sdk': [sdkDistTypes] }
    : {};
  const userCompilerOptions = opts.compilerOptions || {};
  const userPaths =
    userCompilerOptions.paths && typeof userCompilerOptions.paths === 'object'
      ? userCompilerOptions.paths
      : {};
  const mergedPaths = { ...defaultPaths, ...userPaths };
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-e2e-tsc-'));
  try {
    const tsconfig = {
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'bundler',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        ...userCompilerOptions,
        ...(Object.keys(mergedPaths).length > 0 ? { paths: mergedPaths } : {}),
      },
      include: ['./**/*.ts'],
    };
    fs.writeFileSync(path.join(tmpDir, 'tsconfig.json'), JSON.stringify(tsconfig, null, 2));

    for (const [relPath, content] of Object.entries(filesMap)) {
      const target = path.join(tmpDir, relPath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
    }

    const res = await runCommand(tscBin, ['-p', path.join(tmpDir, 'tsconfig.json')], {
      cwd: tmpDir,
      timeoutMs: 60000,
    });
    return {
      ok: res.code === 0,
      ...res,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Shell, Docker Compose & Terraform HCL Validation Helpers
// ---------------------------------------------------------------------------

/**
 * Run `bash -n <scriptPath>` to verify syntax without executing the script.
 * @param {string} scriptPath
 */
export async function bashSyntaxCheck(scriptPath) {
  const absPath = path.resolve(scriptPath);
  const res = await runCommand('bash', ['-n', absPath], { timeoutMs: 15000 });
  return {
    ok: res.code === 0 && res.stderr.trim() === '',
    scriptPath: absPath,
    ...res,
  };
}

/**
 * Run `docker compose -f <composeFile> config --quiet` with optional dummy env vars.
 * @param {string} composeFile
 * @param {Record<string, string>} [env]
 */
export async function dockerComposeConfigCheck(composeFile, env = {}) {
  const absPath = path.resolve(composeFile);
  const res = await runCommand('docker', ['compose', '-f', absPath, 'config', '--quiet'], {
    cwd: path.dirname(absPath),
    env,
    timeoutMs: 30000,
  });
  return {
    ok: res.code === 0,
    composeFile: absPath,
    ...res,
  };
}

/**
 * Comment-, string-, interpolation-, and heredoc-aware HCL delimiter balancer (`{}`, `[]`, `()`).
 * Properly handles nested `{ ... }` expressions (e.g. `jsonencode({ ... })`) and nested quoted
 * strings inside `${...}` / `%{...}` HCL template interpolations.
 * @param {string} content
 * @param {string} filename
 * @returns {string[]} list of balance errors (empty if balanced)
 */
function checkHclBalance(content, filename) {
  const errors = [];
  const pairs = { '{': '}', '[': ']', '(': ')' };
  const closers = new Set(['}', ']', ')']);
  const len = content.length;
  let i = 0;
  let line = 1;

  function scanQuotedString() {
    const startLine = line;
    i += 1; // skip opening "
    while (i < len) {
      const c = content[i];
      if (c === '\n') {
        line += 1;
        i += 1;
        continue;
      }
      if (c === '\\' && i + 1 < len) {
        if (content[i + 1] === '\n') line += 1;
        i += 2;
        continue;
      }
      // Escaped template markers $${ and %%{ produce literal text
      if ((c === '$' && content[i + 1] === '$' && content[i + 2] === '{') ||
          (c === '%' && content[i + 1] === '%' && content[i + 2] === '{')) {
        i += 3;
        continue;
      }
      // Template interpolation ${...} or directive %{...}
      if ((c === '$' || c === '%') && content[i + 1] === '{') {
        const interpLine = line;
        i += 2;
        const closedInterp = scanCode(true);
        if (!closedInterp) {
          errors.push(`${filename}:${interpLine} unclosed template interpolation`);
          return;
        }
        continue;
      }
      if (c === '"') {
        i += 1;
        return;
      }
      i += 1;
    }
    errors.push(`${filename}:${startLine} unclosed string literal`);
  }

  /**
   * Scan HCL expressions/blocks. If `stopAtInterpClose` is true, returns `true` when
   * encountering the closing `}` of an enclosing `${...}` / `%{...}` at local depth 0.
   * @param {boolean} stopAtInterpClose
   * @returns {boolean}
   */
  function scanCode(stopAtInterpClose) {
    const stack = [];
    while (i < len) {
      const ch = content[i];
      const next = i + 1 < len ? content[i + 1] : '';

      if (ch === '\n') {
        line += 1;
        i += 1;
        continue;
      }

      // Line comments: # or //
      if (ch === '#' || (ch === '/' && next === '/')) {
        while (i < len && content[i] !== '\n') i += 1;
        continue;
      }

      // Block comments: /* ... */
      if (ch === '/' && next === '*') {
        const startLine = line;
        i += 2;
        let closed = false;
        while (i < len) {
          if (content[i] === '\n') line += 1;
          if (content[i] === '*' && content[i + 1] === '/') {
            i += 2;
            closed = true;
            break;
          }
          i += 1;
        }
        if (!closed) errors.push(`${filename}:${startLine} unclosed /* block comment`);
        continue;
      }

      // Quoted strings (recursively handles ${...} interpolations & nested objects/strings)
      if (ch === '"') {
        scanQuotedString();
        continue;
      }

      // Heredocs: <<EOF or <<-EOF
      if (ch === '<' && next === '<') {
        const rest = content.slice(i);
        const hdMatch = /^<<-?([A-Za-z_][A-Za-z0-9_]*)[ \t]*\r?\n/.exec(rest);
        if (hdMatch) {
          const startLine = line;
          const marker = hdMatch[1];
          i += hdMatch[0].length;
          line += 1;
          let foundEnd = false;
          while (i < len) {
            const nlIdx = content.indexOf('\n', i);
            const lineEnd = nlIdx === -1 ? len : nlIdx;
            const curLine = content.slice(i, lineEnd).trim();
            i = nlIdx === -1 ? len : nlIdx + 1;
            line += 1;
            if (curLine === marker) {
              foundEnd = true;
              break;
            }
          }
          if (!foundEnd) errors.push(`${filename}:${startLine} unclosed heredoc <<${marker}`);
          continue;
        }
      }

      if (stopAtInterpClose && ch === '}' && stack.length === 0) {
        i += 1;
        return true;
      }

      if (pairs[ch]) {
        stack.push({ open: ch, expect: pairs[ch], line });
      } else if (closers.has(ch)) {
        if (stack.length === 0) {
          errors.push(`${filename}:${line} unexpected closing '${ch}'`);
        } else {
          const top = stack.pop();
          if (top.expect !== ch) {
            errors.push(
              `${filename}:${line} mismatched '${ch}', expected '${top.expect}' to close '${top.open}' from line ${top.line}`
            );
          }
        }
      }

      i += 1;
    }

    for (const unclosed of stack) {
      errors.push(`${filename}:${unclosed.line} unclosed '${unclosed.open}'`);
    }
    return false;
  }

  scanCode(false);
  return errors;
}

/**
 * Validate a GCP Terraform directory structurally (required files, HCL brace/bracket
 * balance, required Cairn GCP resources/variables) plus opportunistic `terraform validate`
 * if `terraform` is installed on PATH.
 *
 * @param {string} tfDir
 */
export async function validateTerraformDir(tfDir) {
  const absDir = path.resolve(tfDir);
  const requiredTfFiles = ['versions.tf', 'variables.tf', 'main.tf', 'outputs.tf'];

  const missingFiles = [];
  const fileContents = {};

  for (const name of requiredTfFiles) {
    const p = path.join(absDir, name);
    if (!fs.existsSync(p) || fs.statSync(p).size === 0) {
      missingFiles.push(name);
    } else {
      fileContents[name] = fs.readFileSync(p, 'utf8');
    }
  }

  // Accept terraform.tfvars.example either inside tfDir or as a sibling in its parent dir
  const tfvarsCandidates = [
    path.join(absDir, 'terraform.tfvars.example'),
    path.join(absDir, '..', 'terraform.tfvars.example'),
  ];
  const tfvarsExamplePath =
    tfvarsCandidates.find((p) => fs.existsSync(p) && fs.statSync(p).size > 0) || null;
  if (!tfvarsExamplePath) {
    missingFiles.push('terraform.tfvars.example');
  } else {
    fileContents['terraform.tfvars.example'] = fs.readFileSync(tfvarsExamplePath, 'utf8');
  }

  const tfFiles = fs.existsSync(absDir)
    ? fs
        .readdirSync(absDir)
        .filter((f) => f.endsWith('.tf'))
        .sort()
    : [];

  const balanceErrors = [];
  for (const tfFile of tfFiles) {
    const text = fileContents[tfFile] ?? fs.readFileSync(path.join(absDir, tfFile), 'utf8');
    fileContents[tfFile] = text;
    balanceErrors.push(...checkHclBalance(text, tfFile));
  }

  const allTfText = tfFiles.map((f) => fileContents[f] || '').join('\n');
  const varsText = fileContents['variables.tf'] || allTfText;
  const mainText = fileContents['main.tf'] || allTfText;
  const outputsText = fileContents['outputs.tf'] || allTfText;

  const checks = [
    { label: 'region default europe-west2', ok: /europe-west2/.test(varsText) },
    { label: 'cairn_mode default single-tenant', ok: /single-tenant/.test(varsText) },
    {
      label: 'external DB variable (external_database_url / external_db)',
      ok: /variable\s+"[^"]*external[^"]*db[^"]*"|variable\s+"external_database_url"/i.test(varsText),
    },
    { label: 'google_cloud_run_v2_service resource', ok: /resource\s+"google_cloud_run_v2_service"/.test(mainText) },
    {
      label: 'google_sql_database_instance resource with POSTGRES_16',
      ok:
        /resource\s+"google_sql_database_instance"/.test(mainText) &&
        /POSTGRES_16/.test(mainText),
    },
    {
      label: 'conditional count for Cloud SQL',
      ok: /\bcount\s*=/.test(mainText),
    },
    { label: 'google_storage_bucket resource', ok: /resource\s+"google_storage_bucket"/.test(mainText) },
    {
      label: 'google_secret_manager_secret resource',
      ok: /resource\s+"google_secret_manager_secret"/.test(mainText),
    },
    {
      label: 'google_cloud_scheduler_job resource',
      ok: /resource\s+"google_cloud_scheduler_job"/.test(mainText),
    },
    {
      label: 'dynamic volumes block',
      ok: /dynamic\s+"(?:volumes?|volume_mounts?)"/.test(mainText),
    },
    {
      label: '/cloudsql mount path',
      ok: /\/cloudsql/.test(mainText),
    },
    { label: 'at least one output block', ok: /output\s+"[^"]+"/.test(outputsText) },
  ];

  const missingChecks = checks.filter((c) => !c.ok).map((c) => c.label);

  // Opportunistic terraform CLI check if installed
  let terraformCliAvailable = false;
  let terraformCliResult = null;
  const whichTf = await runCommand('which', ['terraform'], { timeoutMs: 5000 }).catch(() => null);
  if (whichTf && whichTf.code === 0 && whichTf.stdout.trim()) {
    terraformCliAvailable = true;
    const fmtCheck = await runCommand('terraform', ['fmt', '-check', '-recursive'], {
      cwd: absDir,
      timeoutMs: 30000,
    });
    terraformCliResult = {
      fmtOk: fmtCheck.code === 0,
      fmtStdout: fmtCheck.stdout,
      fmtStderr: fmtCheck.stderr,
    };
  }

  return {
    ok: missingFiles.length === 0 && balanceErrors.length === 0 && missingChecks.length === 0,
    tfDir: absDir,
    tfvarsExamplePath,
    filesChecked: tfFiles,
    missingFiles,
    balanceErrors,
    missingChecks,
    terraformCliAvailable,
    terraformCliResult,
  };
}

// ---------------------------------------------------------------------------
// Docker Build & Container Lifecycle Helpers (Tier 4 Production Smoke)
// ---------------------------------------------------------------------------

/**
 * Build a Docker image from `contextDir`.
 * @param {string} tag
 * @param {string} [contextDir]
 * @param {{ dockerfile?: string, timeoutMs?: number }} [opts]
 */
export async function dockerBuildImage(tag, contextDir, opts = {}) {
  const cfg = getConfig();
  const ctx = path.resolve(contextDir || cfg.repoRoot);
  const args = ['build', '-t', tag];
  if (opts.dockerfile) {
    args.push('-f', opts.dockerfile);
  }
  args.push(ctx);
  const res = await runCommand('docker', args, {
    cwd: ctx,
    timeoutMs: opts.timeoutMs ?? 600000,
  });
  return {
    ok: res.code === 0,
    tag,
    ...res,
  };
}

/**
 * Inspect a built Docker image for size, non-root `Config.User`, and `Healthcheck`.
 * @param {string} tag
 */
export async function dockerInspectImage(tag) {
  const res = await runCommand('docker', ['image', 'inspect', tag], { timeoutMs: 15000 });
  if (res.code !== 0) {
    throw new Error(`docker image inspect ${tag} failed: ${res.stderr}`);
  }
  const parsed = JSON.parse(res.stdout);
  const info = Array.isArray(parsed) ? parsed[0] : parsed;
  const sizeBytes = Number(info?.Size || 0);
  const sizeMB = Number((sizeBytes / (1024 * 1024)).toFixed(2));
  return {
    sizeBytes,
    sizeMB,
    user: info?.Config?.User || '',
    healthcheck: info?.Config?.Healthcheck || null,
    exposedPorts: info?.Config?.ExposedPorts || {},
    env: info?.Config?.Env || [],
    raw: info,
  };
}

/**
 * Create an isolated Docker bridge network.
 * @param {string} name
 */
export async function dockerCreateNetwork(name) {
  const res = await runCommand('docker', ['network', 'create', name], { timeoutMs: 15000 });
  if (res.code !== 0) {
    throw new Error(`docker network create ${name} failed: ${res.stderr}`);
  }
  return name;
}

/**
 * Start a `postgres:16-alpine` container on `network` and wait until `pg_isready` succeeds.
 */
export async function dockerStartPostgres({
  name,
  network,
  user = 'cairn',
  password = 'cairn_e2e_pw',
  db = 'cairn_e2e',
  image = 'postgres:16-alpine',
  readyTimeoutMs = 30000,
}) {
  const runRes = await runCommand(
    'docker',
    [
      'run',
      '-d',
      '--name',
      name,
      '--network',
      network,
      '-e',
      `POSTGRES_USER=${user}`,
      '-e',
      `POSTGRES_PASSWORD=${password}`,
      '-e',
      `POSTGRES_DB=${db}`,
      image,
    ],
    { timeoutMs: 60000 }
  );
  if (runRes.code !== 0) {
    throw new Error(`Failed to start PostgreSQL container ${name}: ${runRes.stderr}`);
  }

  const deadline = Date.now() + readyTimeoutMs;
  while (Date.now() < deadline) {
    // Explicitly probe TCP 127.0.0.1:5432 so we do not match initdb's temporary Unix-socket server
    const probe = await runCommand(
      'docker',
      ['exec', name, 'pg_isready', '-h', '127.0.0.1', '-p', '5432', '-U', user, '-d', db],
      { timeoutMs: 5000 }
    );
    if (probe.code === 0) {
      return {
        name,
        databaseUrl: `postgres://${encodeURIComponent(user)}:${encodeURIComponent(password)}@${name}:5432/${db}`,
      };
    }
    await new Promise((r) => setTimeout(r, 400));
  }

  const logs = await runCommand('docker', ['logs', '--tail', '100', name], { timeoutMs: 5000 });
  throw new Error(
    `PostgreSQL container ${name} did not become ready within ${readyTimeoutMs}ms. Logs:\n${logs.stdout}\n${logs.stderr}`
  );
}

/**
 * Start a Cairn container mapped to an ephemeral (or explicit) host port.
 */
export async function dockerStartCairn({
  name,
  image,
  network,
  env = {},
  containerPort = 8080,
  hostPort = 0,
}) {
  const args = [
    'run',
    '-d',
    '--name',
    name,
    '--network',
    network,
    '-p',
    `127.0.0.1:${hostPort}:${containerPort}`,
  ];

  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || v === null) continue;
    args.push('-e', `${k}=${v}`);
  }
  args.push(image);

  const runRes = await runCommand('docker', args, { timeoutMs: 30000 });
  if (runRes.code !== 0) {
    throw new Error(`Failed to start Cairn container ${name}: ${runRes.stderr}`);
  }

  const portRes = await runCommand('docker', ['port', name, `${containerPort}/tcp`], {
    timeoutMs: 10000,
  });
  if (portRes.code !== 0) {
    throw new Error(`Failed to resolve mapped host port for ${name}: ${portRes.stderr}`);
  }

  const firstLine = portRes.stdout.trim().split('\n')[0] || '';
  const portMatch = /:(\d+)\s*$/.exec(firstLine);
  if (!portMatch) {
    throw new Error(`Unexpected docker port output for ${name}: '${portRes.stdout}'`);
  }

  const mappedPort = Number.parseInt(portMatch[1], 10);
  return {
    name,
    hostPort: mappedPort,
    baseUrl: `http://127.0.0.1:${mappedPort}`,
  };
}

/**
 * Send graceful `SIGTERM` via `docker stop -t <timeoutSeconds>`, measuring duration and
 * inspecting exit code & tail logs.
 * @param {string} name
 * @param {number} [timeoutSeconds=10]
 */
export async function dockerStopAndInspect(name, timeoutSeconds = 10) {
  const startedAt = Date.now();
  const stopResult = await runCommand(
    'docker',
    ['stop', '-t', String(timeoutSeconds), name],
    { timeoutMs: (timeoutSeconds + 15) * 1000 }
  );
  const durationMs = Date.now() - startedAt;

  const inspectRes = await runCommand(
    'docker',
    ['inspect', '--format', '{{.State.ExitCode}}', name],
    { timeoutMs: 10000 }
  );
  const exitCode = Number.parseInt(inspectRes.stdout.trim(), 10);

  const logsRes = await runCommand('docker', ['logs', '--tail', '200', name], {
    timeoutMs: 10000,
  });

  return {
    exitCode: Number.isNaN(exitCode) ? null : exitCode,
    durationMs,
    logs: `${logsRes.stdout}\n${logsRes.stderr}`.trim(),
    stopResult,
  };
}

/**
 * Fetch tail logs from a Docker container for failure diagnostics.
 * @param {string} containerName
 * @param {number} [tail=80]
 * @returns {Promise<string>}
 */
export async function dockerGetLogs(containerName, tail = 80) {
  const res = await runCommand(
    'docker',
    ['logs', '--tail', String(tail), containerName],
    { timeoutMs: 10000 }
  ).catch((err) => ({ code: -1, stdout: '', stderr: err?.message || String(err) }));
  return `${res.stdout || ''}${res.stderr ? `\n${res.stderr}` : ''}`.trim();
}

/**
 * Check whether a Docker container is currently in the `running` state.
 * @param {string} containerName
 * @returns {Promise<boolean>}
 */
export async function dockerIsRunning(containerName) {
  const res = await runCommand(
    'docker',
    ['inspect', '--format', '{{.State.Running}}', containerName],
    { timeoutMs: 10000 }
  ).catch(() => null);
  return Boolean(res && res.code === 0 && res.stdout.trim() === 'true');
}

/**
 * Best-effort cleanup of Docker containers and networks created during E2E runs.
 * @param {{ containers?: string[], networks?: string[] }} [resources]
 */
export async function dockerCleanup({ containers = [], networks = [] } = {}) {
  if (containers.length > 0) {
    await runCommand('docker', ['rm', '-f', ...containers], { timeoutMs: 30000 }).catch(() => null);
  }
  for (const net of networks) {
    await runCommand('docker', ['network', 'rm', net], { timeoutMs: 15000 }).catch(() => null);
  }
}

// ---------------------------------------------------------------------------
// Playwright Chromium Resolution, Launch & Error Collector Helpers
// ---------------------------------------------------------------------------

/**
 * Resolve a preinstalled Chromium / Google Chrome executable path without network downloads.
 * @returns {string | null}
 */
export function resolveChromiumExecutable() {
  const cfg = getConfig();
  if (cfg.chromeExecutable && fs.existsSync(cfg.chromeExecutable)) {
    return cfg.chromeExecutable;
  }

  const browsersDir = process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/ms-playwright';
  if (fs.existsSync(browsersDir)) {
    try {
      const entries = fs.readdirSync(browsersDir).sort().reverse();
      for (const dir of entries) {
        if (dir.startsWith('chromium-')) {
          const candidates = [
            path.join(browsersDir, dir, 'chrome-linux64', 'chrome'),
            path.join(browsersDir, dir, 'chrome-linux', 'chrome'),
          ];
          for (const c of candidates) {
            if (fs.existsSync(c)) return c;
          }
        }
      }
      for (const dir of entries) {
        if (dir.startsWith('chromium_headless_shell-')) {
          const candidates = [
            path.join(browsersDir, dir, 'chrome-headless-shell-linux64', 'chrome-headless-shell'),
            path.join(browsersDir, dir, 'chrome-linux', 'headless_shell'),
          ];
          for (const c of candidates) {
            if (fs.existsSync(c)) return c;
          }
        }
      }
    } catch {
      // fall through to system paths
    }
  }

  for (const sysPath of [
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ]) {
    if (fs.existsSync(sysPath)) return sysPath;
  }

  return null;
}

/**
 * Dynamically load `playwright-core` and launch headless Chromium using preinstalled binaries.
 * @param {{ headless?: boolean, executablePath?: string, args?: string[] }} [opts]
 */
export async function launchPlaywrightBrowser(opts = {}) {
  let pw;
  try {
    pw = await import('playwright-core');
  } catch (err) {
    throw new Error(
      `Failed to import 'playwright-core' (${err.message}). Install it inside tests/e2e with: pnpm --dir tests/e2e install`
    );
  }

  const executablePath = opts.executablePath || resolveChromiumExecutable() || undefined;
  const browser = await pw.chromium.launch({
    headless: opts.headless ?? true,
    executablePath,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      ...(opts.args || []),
    ],
  });

  return { browser, executablePath: executablePath || null };
}

/**
 * Attach strict console error, uncaught `pageerror`, and HTTP 5xx collectors to a Playwright Page.
 * @param {any} page
 */
export function attachPageErrorCollectors(page) {
  const consoleErrors = [];
  const pageErrors = [];
  const serverErrors5xx = [];

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });

  page.on('pageerror', (err) => {
    pageErrors.push(err instanceof Error ? err.stack || err.message : String(err));
  });

  page.on('response', (res) => {
    if (res.status() >= 500) {
      serverErrors5xx.push(`${res.status()} ${res.url()}`);
    }
  });

  return {
    consoleErrors,
    pageErrors,
    serverErrors5xx,
    clear() {
      consoleErrors.length = 0;
      pageErrors.length = 0;
      serverErrors5xx.length = 0;
    },
    assertNoErrors(label = 'Playwright page') {
      assert.equal(
        consoleErrors.length,
        0,
        `${label} emitted ${consoleErrors.length} console error(s): ${consoleErrors.join(' | ')}`
      );
      assert.equal(
        pageErrors.length,
        0,
        `${label} threw ${pageErrors.length} uncaught pageerror(s): ${pageErrors.join(' | ')}`
      );
      assert.equal(
        serverErrors5xx.length,
        0,
        `${label} received ${serverErrors5xx.length} HTTP 5xx response(s): ${serverErrors5xx.join(' | ')}`
      );
    },
  };
}
