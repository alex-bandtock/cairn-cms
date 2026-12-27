#!/usr/bin/env node
/**
 * Progressive E2E tier runner CLI for Cairn CMS (`tests/e2e/`).
 *
 * Usage:
 *   node tests/e2e/run-tier.mjs --tier=1|2|3|4|all [--file=<substr>] [--grep=<regex>]
 *                               [--check-only] [--concurrency=<n>]
 *                               [--reporter=spec|tap|dot|junit] [--timeout=<ms>]
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const E2E_DIR = import.meta.dirname;
const VALID_TIERS = new Set(['1', '2', '3', '4']);
const VALID_REPORTERS = new Set(['spec', 'tap', 'dot', 'junit']);

function printHelp() {
  console.log(`Cairn CMS E2E Progressive Tier Runner

Usage:
  node tests/e2e/run-tier.mjs [options]

Options:
  --tier=1|2|3|4|all          Tier(s) to execute; supports comma-separated lists like --tier=1,2 (default: all)
  --file=<substring>          Filter discovered test files by basename/path substring
  --grep=<regex>              Filter tests by name pattern (--test-name-pattern)
  --check-only                Run verify-static.mjs and exit without contacting live servers
  --concurrency=<n>           Test file concurrency (default: 1)
  --reporter=spec|tap|dot|junit  Node test reporter (default: spec)
  --timeout=<ms>              Per-test timeout in ms (default: 120000; 660000 if tier 4 included)
  --help, -h                  Show this help message
`);
}

/**
 * Parse CLI arguments strictly.
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const opts = {
    tierRaw: 'all',
    file: '',
    grep: '',
    checkOnly: false,
    concurrency: 1,
    reporter: 'spec',
    timeoutMs: null,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.help = true;
      continue;
    }
    if (arg === '--check-only') {
      opts.checkOnly = true;
      continue;
    }

    const eqIdx = arg.indexOf('=');
    let key = arg;
    let val = null;
    if (eqIdx !== -1) {
      key = arg.slice(0, eqIdx);
      val = arg.slice(eqIdx + 1);
    } else if (arg.startsWith('--') && i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      val = argv[i + 1];
      i += 1;
    }

    switch (key) {
      case '--tier':
        if (!val) failArg('--tier requires a value (1, 2, 3, 4, or all)');
        opts.tierRaw = val;
        break;
      case '--file':
        if (val === null) failArg('--file requires a substring value');
        opts.file = val;
        break;
      case '--grep':
        if (val === null) failArg('--grep requires a regex pattern');
        opts.grep = val;
        break;
      case '--concurrency': {
        const n = Number.parseInt(String(val), 10);
        if (!Number.isInteger(n) || n < 1) {
          failArg(`--concurrency must be a positive integer, got '${val}'`);
        }
        opts.concurrency = n;
        break;
      }
      case '--reporter':
        if (!VALID_REPORTERS.has(String(val))) {
          failArg(`--reporter must be one of spec|tap|dot|junit, got '${val}'`);
        }
        opts.reporter = String(val);
        break;
      case '--timeout': {
        const ms = Number.parseInt(String(val), 10);
        if (!Number.isInteger(ms) || ms < 1000) {
          failArg(`--timeout must be an integer >= 1000 ms, got '${val}'`);
        }
        opts.timeoutMs = ms;
        break;
      }
      default:
        failArg(`Unknown option: ${arg}`);
    }
  }

  return opts;
}

function failArg(message) {
  console.error(`Error: ${message}`);
  console.error('Run with --help for usage.');
  process.exit(2);
}

/**
 * Resolve tier specification into sorted array of tier numbers.
 * @param {string} tierRaw
 * @returns {string[]}
 */
function resolveTiers(tierRaw) {
  const normalized = tierRaw.trim().toLowerCase();
  if (normalized === 'all') {
    return ['1', '2', '3', '4'];
  }
  const parts = normalized.split(',').map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) {
    failArg(`Invalid --tier value '${tierRaw}'`);
  }
  const unique = new Set();
  for (const part of parts) {
    if (part === 'all') {
      return ['1', '2', '3', '4'];
    }
    if (!VALID_TIERS.has(part)) {
      failArg(`Invalid tier '${part}' in --tier=${tierRaw}. Expected 1, 2, 3, 4, or all.`);
    }
    unique.add(part);
  }
  return Array.from(unique).sort();
}

/**
 * Discover `tier{N}/*.test.mjs` files sorted lexicographically.
 * @param {string[]} tiers
 * @param {string} fileFilter
 * @returns {string[]}
 */
function discoverTestFiles(tiers, fileFilter) {
  const matched = [];
  const filterLower = fileFilter.toLowerCase();

  for (const tier of tiers) {
    const tierDir = path.join(E2E_DIR, `tier${tier}`);
    if (!fs.existsSync(tierDir)) continue;
    const entries = fs.readdirSync(tierDir, { withFileTypes: true });
    const tierFiles = entries
      .filter((e) => e.isFile() && e.name.endsWith('.test.mjs'))
      .map((e) => path.join(tierDir, e.name))
      .sort();

    for (const fullPath of tierFiles) {
      if (!filterLower) {
        matched.push(fullPath);
      } else {
        const rel = path.relative(E2E_DIR, fullPath).toLowerCase();
        if (rel.includes(filterLower)) {
          matched.push(fullPath);
        }
      }
    }
  }
  return matched;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    process.exit(0);
  }

  if (opts.checkOnly) {
    const verifyScript = path.join(E2E_DIR, 'verify-static.mjs');
    const res = spawnSync(process.execPath, [verifyScript], { stdio: 'inherit' });
    process.exit(res.status ?? 1);
  }

  const tiers = resolveTiers(opts.tierRaw);
  const files = discoverTestFiles(tiers, opts.file);

  if (files.length === 0) {
    console.error(
      `Error: 0 test files matched for --tier=${tiers.join(',')}` +
        (opts.file ? ` --file=${opts.file}` : '') +
        '. Refusing to report a vacuous pass.'
    );
    process.exit(2);
  }

  const effectiveTimeout = opts.timeoutMs ?? (tiers.includes('4') ? 660000 : 120000);
  const logBanner =
    opts.reporter === 'junit' || opts.reporter === 'tap' ? console.error : console.log;

  logBanner('=== Cairn CMS Opaque-Box E2E Runner ===');
  logBanner(`Tiers:         ${tiers.map((t) => `tier${t}`).join(', ')}`);
  logBanner(`Matched files: ${files.length}`);
  logBanner(`Concurrency:   ${opts.concurrency}`);
  logBanner(`Reporter:      ${opts.reporter}`);
  logBanner(`Timeout:       ${effectiveTimeout}ms`);
  logBanner(`Base URL:      ${process.env.CAIRN_BASE_URL || 'http://127.0.0.1:3000'}`);
  if (process.env.CAIRN_MULTI_TENANT_URL) {
    logBanner(`Multi-Tenant:  ${process.env.CAIRN_MULTI_TENANT_URL}`);
  }
  if (process.env.CAIRN_WEBHOOK_TEST_URL || process.env.CAIRN_WEBHOOK_BASE_URL) {
    logBanner(
      `Webhook URL:   ${process.env.CAIRN_WEBHOOK_TEST_URL || process.env.CAIRN_WEBHOOK_BASE_URL}`
    );
  }
  if (tiers.includes('4')) {
    logBanner(`Astro URL:     ${process.env.CAIRN_ASTRO_URL || 'http://127.0.0.1:4321'}`);
  }
  logBanner('=======================================');

  const nodeArgs = [
    '--test',
    `--test-concurrency=${opts.concurrency}`,
    `--test-reporter=${opts.reporter}`,
    `--test-timeout=${effectiveTimeout}`,
  ];

  if (opts.grep) {
    nodeArgs.push(`--test-name-pattern=${opts.grep}`);
  }

  nodeArgs.push(...files);

  const child = spawnSync(process.execPath, nodeArgs, {
    cwd: E2E_DIR,
    stdio: 'inherit',
    env: process.env,
  });

  if (child.error) {
    console.error(`Failed to execute node --test: ${child.error.message}`);
    process.exit(1);
  }

  if (child.signal) {
    console.error(`Test runner terminated by signal ${child.signal}`);
    process.exit(128);
  }

  process.exit(child.status ?? 1);
}

main();
