#!/usr/bin/env node
/**
 * Static syntax checker, opaque-box import boundary linter, and test inventory
 * reporter for Cairn CMS E2E test suite (`tests/e2e/`).
 *
 * Exits 0 iff every `.mjs` file passes `node --check` AND has zero opaque-box
 * import violations. Requires zero npm installs and zero running servers.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const E2E_DIR = import.meta.dirname;

const FORBIDDEN_PACKAGES = new Set([
  'drizzle-orm',
  'drizzle-kit',
  'pg',
  'postgres',
  'better-sqlite3',
  'hono',
  'sharp',
  '@cairn-cms/api',
  '@cairn-cms/studio',
  '@cairn-cms/shared',
  '@cairn-cms/sdk',
  '@cairn-cms/cli',
  '@cairn-cms/charity-starter',
]);

const FORBIDDEN_NODE_BUILTINS = new Set(['node:module', 'module']);

const FORBIDDEN_PATH_SEGMENTS = [
  /(?:^|\/)apps\//,
  /(?:^|\/)packages\//,
  /(?:^|\/)examples\//,
  /(?:^|\/)deploy\//,
];

const ALLOW_DYNAMIC_IMPORT_FILES = new Set(['helpers/process-utils.mjs']);

const CONTROL_PAREN_KEYWORDS = new Set(['if', 'while', 'for', 'with']);

const REGEX_BEFORE_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'of',
  'instanceof',
  'typeof',
  'void',
  'delete',
  'new',
  'await',
  'yield',
  'do',
  'else',
  'export',
  'default',
]);

const MULTI_CHAR_PUNCTS = [
  '>>>=',
  '===',
  '!==',
  '>>>',
  '...',
  '**=',
  '<<=',
  '>>=',
  '&&=',
  '||=',
  '??=',
  '=>',
  '?.',
  '++',
  '--',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '<<',
  '>>',
  '**',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
];

/**
 * Recursively collect all `.mjs` files under `dir`, skipping `node_modules` and `.git`.
 * @param {string} dir
 * @returns {string[]}
 */
function collectMjsFiles(dir) {
  const results = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectMjsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.mjs')) {
      results.push(full);
    }
  }
  return results.sort();
}

function isIdentStart(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    code === 95 ||
    code === 36 ||
    code >= 128
  );
}

function isIdentPart(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return isIdentStart(ch) || (code >= 48 && code <= 57);
}

function isDigit(ch) {
  if (!ch) return false;
  const code = ch.charCodeAt(0);
  return code >= 48 && code <= 57;
}

/**
 * Determine whether a `/` character starts a JS RegExp literal rather than division,
 * based on the immediately preceding significant token.
 * @param {object | null} prevToken
 * @returns {boolean}
 */
function canStartRegex(prevToken) {
  if (!prevToken) return true;
  if (prevToken.type === 'template_head' || prevToken.type === 'template_middle') {
    return true;
  }
  if (prevToken.type === 'ident') {
    return !prevToken.isPropName && REGEX_BEFORE_KEYWORDS.has(prevToken.value);
  }
  if (prevToken.type === 'punct') {
    if (prevToken.value === ')') return Boolean(prevToken.isControlClose);
    if (prevToken.value === ']' || prevToken.value === '++' || prevToken.value === '--') {
      return false;
    }
    return true;
  }
  return false;
}

/**
 * Tokenize JavaScript/ESM source accurately across:
 * - shebang (`#!...`), single-line (`//...`), and block (`/*...*\/`) comments
 * - single- and double-quoted string literals (including escaped line continuations)
 * - template literals with arbitrarily nested `${...}` expressions
 * - JS RegExp literals `/pattern/flags` (including character classes `[...]`)
 *
 * @param {string} source
 * @returns {Array<{ type: string, value: string, line: number, start: number, end: number, isPropName?: boolean, isControlClose?: boolean }>}
 */
export function tokenizeJs(source) {
  const tokens = [];
  const len = source.length;
  let i = 0;
  let line = 1;
  /** @type {Array<'code' | 'template-expr'>} */
  const braceStack = [];
  /** @type {boolean[]} */
  const parenStack = [];

  const lastToken = () => (tokens.length > 0 ? tokens[tokens.length - 1] : null);

  // Skip shebang at offset 0
  if (source.startsWith('#!')) {
    while (i < len && source[i] !== '\n') i += 1;
  }

  /**
   * Scan a template literal chunk starting right after opening `` ` `` (isHead=true)
   * or right after closing `}` of `${...}` (isHead=false).
   */
  function scanTemplateChunk(isHead, openStart) {
    const startLine = line;
    let val = '';
    while (i < len) {
      const ch = source[i];
      if (ch === '\\' && i + 1 < len) {
        const next = source[i + 1];
        if (next === '\r' && source[i + 2] === '\n') {
          line += 1;
          i += 3;
        } else if (next === '\n') {
          line += 1;
          i += 2;
        } else {
          val += next;
          i += 2;
        }
        continue;
      }
      if (ch === '\n') {
        line += 1;
        val += ch;
        i += 1;
        continue;
      }
      if (ch === '`') {
        i += 1;
        tokens.push({
          type: isHead ? 'template_no_sub' : 'template_tail',
          value: val,
          line: startLine,
          start: openStart,
          end: i,
        });
        return;
      }
      if (ch === '$' && source[i + 1] === '{') {
        i += 2;
        braceStack.push('template-expr');
        tokens.push({
          type: isHead ? 'template_head' : 'template_middle',
          value: val,
          line: startLine,
          start: openStart,
          end: i,
        });
        return;
      }
      val += ch;
      i += 1;
    }
    tokens.push({
      type: isHead ? 'template_no_sub' : 'template_tail',
      value: val,
      line: startLine,
      start: openStart,
      end: i,
    });
  }

  while (i < len) {
    const ch = source[i];
    const next = i + 1 < len ? source[i + 1] : '';

    // Whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\f' || ch === '\v' || ch === '\ufeff') {
      i += 1;
      continue;
    }
    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }

    // Single-line comment
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < len && source[i] !== '\n') i += 1;
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < len) {
        if (source[i] === '\n') {
          line += 1;
          i += 1;
        } else if (source[i] === '*' && source[i + 1] === '/') {
          i += 2;
          break;
        } else {
          i += 1;
        }
      }
      continue;
    }

    // String literals ('...' or "...")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const start = i;
      const startLine = line;
      let val = '';
      i += 1;
      while (i < len) {
        const c = source[i];
        if (c === '\\' && i + 1 < len) {
          const esc = source[i + 1];
          if (esc === '\r' && source[i + 2] === '\n') {
            line += 1;
            i += 3;
          } else if (esc === '\n') {
            line += 1;
            i += 2;
          } else {
            val += esc;
            i += 2;
          }
          continue;
        }
        if (c === '\n') {
          line += 1;
          i += 1;
          break;
        }
        if (c === quote) {
          i += 1;
          break;
        }
        val += c;
        i += 1;
      }
      tokens.push({ type: 'string', value: val, line: startLine, start, end: i });
      continue;
    }

    // Template literal opening backtick
    if (ch === '`') {
      const start = i;
      i += 1;
      scanTemplateChunk(true, start);
      continue;
    }

    // RegExp literal vs division `/`
    if (ch === '/' && canStartRegex(lastToken())) {
      const start = i;
      const startLine = line;
      let inClass = false;
      i += 1;
      while (i < len) {
        const c = source[i];
        if (c === '\n') {
          break;
        }
        if (c === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (c === '[') {
          inClass = true;
          i += 1;
          continue;
        }
        if (c === ']' && inClass) {
          inClass = false;
          i += 1;
          continue;
        }
        if (c === '/' && !inClass) {
          i += 1;
          break;
        }
        i += 1;
      }
      while (i < len && /[a-zA-Z]/.test(source[i])) {
        i += 1;
      }
      tokens.push({
        type: 'regex',
        value: source.slice(start, i),
        line: startLine,
        start,
        end: i,
      });
      continue;
    }

    // Numbers
    if (isDigit(ch) || (ch === '.' && isDigit(next))) {
      const start = i;
      const startLine = line;
      i += 1;
      while (i < len && /[0-9a-zA-Z_.]/.test(source[i])) {
        if ((source[i] === 'e' || source[i] === 'E') && (source[i + 1] === '+' || source[i + 1] === '-')) {
          i += 2;
          continue;
        }
        i += 1;
      }
      tokens.push({
        type: 'number',
        value: source.slice(start, i),
        line: startLine,
        start,
        end: i,
      });
      continue;
    }

    // Identifiers and keywords
    if (isIdentStart(ch)) {
      const start = i;
      const startLine = line;
      const prev = lastToken();
      const isPropName =
        prev !== null && prev.type === 'punct' && (prev.value === '.' || prev.value === '?.');
      i += 1;
      while (i < len && isIdentPart(source[i])) i += 1;
      tokens.push({
        type: 'ident',
        value: source.slice(start, i),
        line: startLine,
        start,
        end: i,
        isPropName,
      });
      continue;
    }

    // Closing brace may resume an enclosing template literal
    if (ch === '}') {
      if (braceStack.length > 0 && braceStack[braceStack.length - 1] === 'template-expr') {
        braceStack.pop();
        const start = i;
        i += 1;
        scanTemplateChunk(false, start);
        continue;
      }
      if (braceStack.length > 0) braceStack.pop();
      tokens.push({ type: 'punct', value: '}', line, start: i, end: i + 1 });
      i += 1;
      continue;
    }

    if (ch === '{') {
      braceStack.push('code');
      tokens.push({ type: 'punct', value: '{', line, start: i, end: i + 1 });
      i += 1;
      continue;
    }

    if (ch === '(') {
      const prev = lastToken();
      const isControl =
        prev !== null &&
        prev.type === 'ident' &&
        !prev.isPropName &&
        CONTROL_PAREN_KEYWORDS.has(prev.value);
      parenStack.push(isControl);
      tokens.push({ type: 'punct', value: '(', line, start: i, end: i + 1 });
      i += 1;
      continue;
    }

    if (ch === ')') {
      const isControlClose = parenStack.length > 0 ? parenStack.pop() : false;
      tokens.push({ type: 'punct', value: ')', line, start: i, end: i + 1, isControlClose });
      i += 1;
      continue;
    }

    // Multi-character operators/punctuation
    let matchedPunct = null;
    for (const p of MULTI_CHAR_PUNCTS) {
      if (source.startsWith(p, i)) {
        matchedPunct = p;
        break;
      }
    }
    if (matchedPunct) {
      tokens.push({
        type: 'punct',
        value: matchedPunct,
        line,
        start: i,
        end: i + matchedPunct.length,
      });
      i += matchedPunct.length;
      continue;
    }

    // Single-character punctuation
    tokens.push({ type: 'punct', value: ch, line, start: i, end: i + 1 });
    i += 1;
  }

  return tokens;
}

/**
 * Scan balanced parentheses starting at `openParenIdx` (which must be `(`).
 * Returns `{ closeIdx, innerTokens }` or null if unbalanced.
 */
function scanBalancedParens(tokens, openParenIdx) {
  let depth = 0;
  for (let j = openParenIdx; j < tokens.length; j += 1) {
    const t = tokens[j];
    if (t.type === 'punct' && t.value === '(') {
      depth += 1;
    } else if (t.type === 'punct' && t.value === ')') {
      depth -= 1;
      if (depth === 0) {
        return { closeIdx: j, innerTokens: tokens.slice(openParenIdx + 1, j) };
      }
    }
  }
  return null;
}

/**
 * Scan forward from a static `import` or `export` keyword within a single statement
 * (never crossing `;`, `(`, `=`, or another top-level `import`/`export`) looking for
 * `from '<specifier>'`.
 */
function findFromSpecifier(tokens, startIdx) {
  let braceDepth = 0;
  for (let j = startIdx; j < tokens.length; j += 1) {
    const t = tokens[j];
    if (t.type === 'punct') {
      if (t.value === '{') {
        braceDepth += 1;
        continue;
      }
      if (t.value === '}') {
        braceDepth -= 1;
        if (braceDepth < 0) return null;
        continue;
      }
      if (braceDepth === 0 && (t.value === ';' || t.value === '(' || t.value === '=')) {
        return null;
      }
    } else if (braceDepth === 0 && t.type === 'ident' && !t.isPropName) {
      if (t.value === 'import' || t.value === 'export') {
        return null;
      }
      if (t.value === 'from' && tokens[j + 1]?.type === 'string') {
        return { specifier: tokens[j + 1].value, endIdx: j + 1 };
      }
    }
  }
  return null;
}

/**
 * Extract all static import/export specifiers, dynamic import() calls, require() calls,
 * and any createRequire / getBuiltinModule references using the JS token stream.
 * @param {string} source
 */
export function extractImportReferences(source) {
  const tokens = tokenizeJs(source);
  const refs = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.type !== 'ident') continue;

    // Flag any createRequire identifier (bare call, property access, or destructured import)
    if (tok.value === 'createRequire') {
      refs.push({ kind: 'createRequire', specifier: 'createRequire', line: tok.line });
      continue;
    }

    // Flag any getBuiltinModule identifier (Node 22 process.getBuiltinModule bypass defense-in-depth)
    if (tok.value === 'getBuiltinModule') {
      refs.push({ kind: 'getBuiltinModule', specifier: 'getBuiltinModule', line: tok.line });
      continue;
    }

    if (tok.isPropName) continue;

    const prev = i > 0 ? tokens[i - 1] : null;
    const next = i + 1 < tokens.length ? tokens[i + 1] : null;

    // 1. `import` statements and dynamic `import(...)`
    if (tok.value === 'import') {
      if (!next) continue;
      // Skip `import.meta` and object key `{ import: ... }`
      if (next.type === 'punct' && (next.value === '.' || next.value === ':')) continue;

      // Dynamic `import(...)`
      if (next.type === 'punct' && next.value === '(') {
        const balanced = scanBalancedParens(tokens, i + 1);
        if (balanced) {
          const { closeIdx, innerTokens } = balanced;
          if (
            innerTokens.length === 1 &&
            (innerTokens[0].type === 'string' || innerTokens[0].type === 'template_no_sub')
          ) {
            refs.push({
              kind: 'dynamic-literal',
              specifier: innerTokens[0].value,
              line: tok.line,
            });
          } else {
            const rawArg = source.slice(next.end, tokens[closeIdx].start).trim();
            refs.push({ kind: 'dynamic-expr', specifier: rawArg, line: tok.line });
          }
        }
        continue;
      }

      // Side-effect static `import '...'`
      if (next.type === 'string') {
        refs.push({ kind: 'static', specifier: next.value, line: tok.line });
        continue;
      }

      // Static `import ... from '...'`
      const found = findFromSpecifier(tokens, i + 1);
      if (found) {
        refs.push({ kind: 'static', specifier: found.specifier, line: tok.line });
      }
      continue;
    }

    // 2. Re-export `export ... from '...'` (only `*`, `{`, or `type *` / `type {`)
    if (tok.value === 'export') {
      if (!next) continue;
      if (next.type === 'punct' && next.value === ':') continue;

      let scanStart = i + 1;
      let canHaveFrom = false;
      if (next.type === 'punct' && (next.value === '*' || next.value === '{')) {
        canHaveFrom = true;
      } else if (next.type === 'ident' && next.value === 'type') {
        const afterType = tokens[i + 2];
        if (afterType?.type === 'punct' && (afterType.value === '*' || afterType.value === '{')) {
          canHaveFrom = true;
          scanStart = i + 2;
        }
      }

      if (canHaveFrom) {
        const found = findFromSpecifier(tokens, scanStart);
        if (found) {
          refs.push({ kind: 'static', specifier: found.specifier, line: tok.line });
        }
      }
      continue;
    }

    // 3. CommonJS `require(...)`
    if (tok.value === 'require') {
      if (prev?.type === 'ident' && prev.value === 'function') continue;
      if (next?.type === 'punct' && next.value === '(') {
        const balanced = scanBalancedParens(tokens, i + 1);
        if (balanced) {
          const { closeIdx, innerTokens } = balanced;
          const specifier =
            innerTokens.length === 1 &&
            (innerTokens[0].type === 'string' || innerTokens[0].type === 'template_no_sub')
              ? innerTokens[0].value
              : source.slice(next.end, tokens[closeIdx].start).trim();
          refs.push({ kind: 'require', specifier, line: tok.line });
        }
      }
    }
  }

  return refs;
}

/**
 * Validate a single extracted import reference against opaque-box rules.
 * @param {string} absFile
 * @param {string} relFile
 * @param {{ kind: string, specifier: string, line: number }} ref
 * @returns {string | null} violation message or null if allowed
 */
export function checkImportViolation(absFile, relFile, ref) {
  const { kind, specifier, line } = ref;
  const loc = `${relFile}:${line}`;

  if (kind === 'createRequire') {
    return `${loc} — createRequire usage is forbidden in ESM opaque-box suite`;
  }

  if (kind === 'getBuiltinModule') {
    return `${loc} — getBuiltinModule usage is forbidden in ESM opaque-box suite (can bypass import boundaries)`;
  }

  if (kind === 'require') {
    return `${loc} — require('${specifier}') is forbidden in ESM opaque-box suite`;
  }

  if (kind === 'dynamic-expr') {
    if (ALLOW_DYNAMIC_IMPORT_FILES.has(relFile)) {
      return null;
    }
    return `${loc} — dynamic import(${specifier}) is only permitted inside helpers/process-utils.mjs`;
  }

  if (FORBIDDEN_NODE_BUILTINS.has(specifier)) {
    return `${loc} — '${specifier}' is forbidden in ESM opaque-box suite (can bypass import boundaries via createRequire)`;
  }

  // Check forbidden path segments in any specifier
  for (const pat of FORBIDDEN_PATH_SEGMENTS) {
    if (pat.test(specifier)) {
      return `${loc} — forbidden repo-internal path in import '${specifier}'`;
    }
  }

  // Check forbidden packages (exact or subpath)
  for (const pkg of FORBIDDEN_PACKAGES) {
    if (specifier === pkg || specifier.startsWith(`${pkg}/`)) {
      return `${loc} — forbidden package import '${specifier}' (opaque-box violation)`;
    }
  }

  // Allow Node built-ins (except forbidden ones checked above)
  if (specifier.startsWith('node:')) {
    return null;
  }

  // Allow dynamic import('playwright-core') strictly inside helpers/process-utils.mjs
  if (specifier === 'playwright-core') {
    if (kind === 'dynamic-literal' && ALLOW_DYNAMIC_IMPORT_FILES.has(relFile)) {
      return null;
    }
    return `${loc} — 'playwright-core' must only be dynamically imported inside helpers/process-utils.mjs`;
  }

  // Allow relative imports that stay strictly within tests/e2e/
  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const resolved = path.resolve(path.dirname(absFile), specifier);
    const relFromE2e = path.relative(E2E_DIR, resolved);
    if (relFromE2e.startsWith('..') || path.isAbsolute(relFromE2e)) {
      return `${loc} — relative import '${specifier}' escapes tests/e2e/ boundary`;
    }
    return null;
  }

  return `${loc} — disallowed external/bare import '${specifier}' (only node:*, local tests/e2e relative imports, and helpers/process-utils.mjs playwright-core are allowed)`;
}

/**
 * Count `test(` and `it(` calls in a test file using the JS token stream
 * (immune to comments, strings, template literals, and regex literals).
 * @param {string} source
 * @returns {number}
 */
export function countTests(source) {
  const tokens = tokenizeJs(source);
  let count = 0;
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const tok = tokens[i];
    const next = tokens[i + 1];
    if (
      tok.type === 'ident' &&
      !tok.isPropName &&
      (tok.value === 'test' || tok.value === 'it') &&
      next.type === 'punct' &&
      next.value === '('
    ) {
      const prev = i > 0 ? tokens[i - 1] : null;
      if (prev?.type === 'ident' && prev.value === 'function') continue;
      count += 1;
    }
  }
  return count;
}

function main() {
  const files = collectMjsFiles(E2E_DIR);
  const syntaxErrors = [];
  const boundaryViolations = [];
  const tierStats = {
    tier1: { files: [], totalTests: 0 },
    tier2: { files: [], totalTests: 0 },
    tier3: { files: [], totalTests: 0 },
    tier4: { files: [], totalTests: 0 },
  };

  for (const absFile of files) {
    const relFile = path.relative(E2E_DIR, absFile).split(path.sep).join('/');

    // 1. Node syntax check
    const check = spawnSync(process.execPath, ['--check', absFile], { encoding: 'utf8' });
    if (check.status !== 0) {
      syntaxErrors.push({
        file: relFile,
        output: (check.stderr || check.stdout || 'Syntax check failed').trim(),
      });
    }

    // 2. Opaque-box import boundary lint
    const source = fs.readFileSync(absFile, 'utf8');
    const refs = extractImportReferences(source);
    for (const ref of refs) {
      const violation = checkImportViolation(absFile, relFile, ref);
      if (violation) {
        boundaryViolations.push(violation);
      }
    }

    // 3. Test inventory count for tier{1..4}/*.test.mjs
    const tierMatch = /^(tier[1-4])\/.*\.test\.mjs$/.exec(relFile);
    if (tierMatch) {
      const tierKey = tierMatch[1];
      const count = countTests(source);
      tierStats[tierKey].files.push({ file: relFile, count });
      tierStats[tierKey].totalTests += count;
    }
  }

  console.log('=== Cairn CMS E2E Static Verification ===');
  console.log(`Checked ${files.length} .mjs file(s) under tests/e2e/`);
  console.log('');

  let grandTotalFiles = 0;
  let grandTotalTests = 0;
  console.log('Test Inventory by Tier:');
  for (const tierKey of ['tier1', 'tier2', 'tier3', 'tier4']) {
    const { files: tFiles, totalTests } = tierStats[tierKey];
    grandTotalFiles += tFiles.length;
    grandTotalTests += totalTests;
    console.log(`  ${tierKey}: ${tFiles.length} file(s), ${totalTests} test(s)`);
    for (const item of tFiles) {
      console.log(`    - ${item.file}: ${item.count}`);
    }
  }
  console.log(`  TOTAL: ${grandTotalFiles} test file(s), ${grandTotalTests} test(s)`);
  console.log('');

  if (syntaxErrors.length > 0) {
    console.error(`Syntax errors (${syntaxErrors.length}):`);
    for (const err of syntaxErrors) {
      console.error(`  [SYNTAX] ${err.file}\n${err.output}`);
    }
    console.error('');
  }

  if (boundaryViolations.length > 0) {
    console.error(`Opaque-box boundary violations (${boundaryViolations.length}):`);
    for (const v of boundaryViolations) {
      console.error(`  [OPAQUE-BOX] ${v}`);
    }
    console.error('');
  }

  if (syntaxErrors.length === 0 && boundaryViolations.length === 0) {
    console.log('PASS: 0 syntax errors, 0 opaque-box import violations.');
    process.exit(0);
  } else {
    console.error(
      `FAIL: ${syntaxErrors.length} syntax error(s), ${boundaryViolations.length} opaque-box violation(s).`
    );
    process.exit(1);
  }
}

const isDirectRun = (() => {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
  }
})();

if (isDirectRun) {
  main();
}
