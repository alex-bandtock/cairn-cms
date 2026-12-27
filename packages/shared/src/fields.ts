import { z } from 'zod';

export const FIELD_TYPES = [
  'short_text',
  'long_text',
  'rich_text',
  'number',
  'boolean',
  'datetime',
  'media',
  'reference',
  'select',
  'slug',
  'url_email',
  'json',
] as const;

export type FieldType = (typeof FIELD_TYPES)[number];
export const fieldTypeSchema = z.enum(FIELD_TYPES);

export const RESERVED_FIELD_IDS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
]);

export const fieldIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(
    /^[a-zA-Z][a-zA-Z0-9_]*$/,
    'Field ID must start with a letter and contain only letters, numbers, and underscores',
  )
  .refine(
    (id) => !RESERVED_FIELD_IDS.has(id),
    'Field ID cannot use a reserved JavaScript Object property name',
  );

export const MAX_FIELD_PATTERN_LENGTH = 256;

type CharDomain =
  | { kind: 'any' }
  | { kind: 'set'; chars: Set<number>; negated: boolean };

function charDomainOverlaps(a: CharDomain, b: CharDomain): boolean {
  if (a.kind === 'any' || b.kind === 'any') return true;
  if (a.negated && b.negated) return true;
  if (a.negated) {
    // a matches everything not in a.chars; overlaps b unless all of b.chars is in a.chars
    for (const ch of b.chars) {
      if (!a.chars.has(ch)) return true;
    }
    return false;
  }
  if (b.negated) {
    for (const ch of a.chars) {
      if (!b.chars.has(ch)) return true;
    }
    return false;
  }
  for (const ch of a.chars) {
    if (b.chars.has(ch)) return true;
  }
  return false;
}

function addAsciiRange(target: Set<number>, start: number, end: number): void {
  const lo = Math.max(0, start);
  const hi = Math.min(127, end);
  for (let c = lo; c <= hi; c += 1) {
    target.add(c);
  }
}

const ECMA_WHITESPACE_CODES = [
  0x0009, 0x000a, 0x000b, 0x000c, 0x000d, 0x0020,
  0x00a0, 0x1680,
  0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff,
];

function shorthandDomain(code: string): CharDomain {
  const set = new Set<number>();
  switch (code) {
    case 'd':
      addAsciiRange(set, 48, 57);
      return { kind: 'set', chars: set, negated: false };
    case 'D':
      addAsciiRange(set, 48, 57);
      return { kind: 'set', chars: set, negated: true };
    case 'w':
      addAsciiRange(set, 48, 57);
      addAsciiRange(set, 65, 90);
      addAsciiRange(set, 97, 122);
      set.add(95);
      return { kind: 'set', chars: set, negated: false };
    case 'W':
      addAsciiRange(set, 48, 57);
      addAsciiRange(set, 65, 90);
      addAsciiRange(set, 97, 122);
      set.add(95);
      return { kind: 'set', chars: set, negated: true };
    case 's':
      for (const c of ECMA_WHITESPACE_CODES) set.add(c);
      return { kind: 'set', chars: set, negated: false };
    case 'S':
      for (const c of ECMA_WHITESPACE_CODES) set.add(c);
      return { kind: 'set', chars: set, negated: true };
    default:
      return { kind: 'any' };
  }
}

function mergeDomains(domains: CharDomain[]): CharDomain {
  if (domains.length === 0) {
    return { kind: 'set', chars: new Set<number>(), negated: false };
  }
  const merged = new Set<number>();
  for (const d of domains) {
    if (d.kind === 'any' || d.negated) {
      return { kind: 'any' };
    }
    for (const c of d.chars) merged.add(c);
  }
  return { kind: 'set', chars: merged, negated: false };
}

const MAX_VARIABLE_QUANTIFIERS = 8;
const MAX_OVERLAPPING_ALTERNATION_BRANCHES = 6;

interface RegexAnalysis {
  hasRepeatingQuantifier: boolean;
  hasVariableQuantifier: boolean;
  hasOverlappingAlternation: boolean;
  canMatchEmpty: boolean;
  firstDomain: CharDomain;
  startsWithVariable: boolean;
  startsWithStartAnchor: boolean;
  hasOverlappingChain: boolean;
  trailingVariableDomain: CharDomain | null;
  trailingRepeatingVariableDomain: CharDomain | null;
  overlappingChainCount: number;
}

const REGEX_IDENTITY_ESCAPE_CHARS = new Set([
  '\\',
  '/',
  '.',
  '-',
  '+',
  '*',
  '?',
  '^',
  '$',
  '(',
  ')',
  '[',
  ']',
  '{',
  '}',
  '|',
  ':',
  ';',
  ',',
  '_',
  "'",
  '"',
  '`',
  '!',
  '@',
  '#',
  '%',
  '&',
  '=',
  '<',
  '>',
  '~',
  ' ',
]);

export type SafeRegexResult =
  | { safe: true }
  | { safe: false; reason: string };

/**
 * Static validator that rejects regular expressions susceptible to catastrophic
 * backtracking (ReDoS):
 *  - Length > 256 characters
 *  - Backreferences (\1..\9, \k<...>)
 *  - Lookarounds ((?=...), (?!...), (?<=...), (?<!...)) and unsupported inline modifiers
 *  - Nested variable quantifiers (e.g. (a+)+, (a*)*, (.+)+, (a?a)+, (a?a?a)+, (a+){2,})
 *  - Quantified overlapping or empty-matching alternations at any nesting depth
 *    (e.g. (a|a)+, ((a|a))+, (?:x(?:a|a))+, (a|ab)+, (\x61|a)+, ([a-\d]|0)+)
 *  - Unrolled exponential overlapping alternation chains
 *  - Overlapping variable quantifiers — bounded or unbounded, adjacent or separated by
 *    nullable tokens (e.g. .*.*, a+b?a+, a{0,20}a{0,20}, a?a?)
 *  - Polynomial multi-ambiguous variable-quantifier chains (e.g. ^.*a.*a.*a.*b$)
 */
export function validateSafeRegexPattern(pattern: string): SafeRegexResult {
  if (typeof pattern !== 'string') {
    return { safe: false, reason: 'Validation pattern must be a string' };
  }
  if (pattern.length > MAX_FIELD_PATTERN_LENGTH) {
    return {
      safe: false,
      reason: `Validation pattern must be at most ${MAX_FIELD_PATTERN_LENGTH} characters`,
    };
  }
  if (pattern.includes('\u0000')) {
    return { safe: false, reason: 'Validation pattern must not contain NUL bytes' };
  }

  try {
    new RegExp(pattern);
  } catch {
    return {
      safe: false,
      reason: 'Validation pattern must be a valid regular expression',
    };
  }

  let pos = 0;
  const len = pattern.length;
  let failureReason: string | null = null;
  let totalVariableQuantifiers = 0;
  let totalOverlappingAlternationBranches = 0;

  function fail(reason: string): void {
    if (!failureReason) {
      failureReason = reason;
    }
  }

  function decodeEscape(inCharClass: boolean): {
    code?: number;
    domain?: CharDomain;
    isAnchor?: boolean;
  } {
    if (pos >= len) {
      return { domain: { kind: 'any' } };
    }
    const esc = pattern[pos]!;
    pos += 1;

    if (!inCharClass && esc >= '1' && esc <= '9') {
      fail('Backreferences are not allowed in validation patterns');
      return { domain: { kind: 'any' } };
    }
    if (!inCharClass && esc === 'k' && pos < len && pattern[pos] === '<') {
      fail('Named backreferences are not allowed in validation patterns');
      return { domain: { kind: 'any' } };
    }
    if (!inCharClass && (esc === 'b' || esc === 'B')) {
      return { isAnchor: true };
    }
    if (inCharClass && esc === 'b') {
      return { code: 8 };
    }
    if (
      esc === 'd' ||
      esc === 'D' ||
      esc === 'w' ||
      esc === 'W' ||
      esc === 's' ||
      esc === 'S'
    ) {
      return { domain: shorthandDomain(esc) };
    }
    if (esc === 'p' || esc === 'P') {
      // Only consume `{...}` when the interior is a valid Unicode property identifier
      // (starts with letter/underscore, no regex metacharacters or digits-comma quantifier syntax).
      // In non-Unicode RegExp mode, `\p{(a+)+}` or `\p{1,20}` must NOT swallow the following group/quantifier!
      if (pos < len && pattern[pos] === '{') {
        const closeIdx = pattern.indexOf('}', pos + 1);
        if (closeIdx !== -1) {
          const prop = pattern.slice(pos + 1, closeIdx);
          if (/^[A-Za-z_][A-Za-z0-9_=]*$/.test(prop)) {
            pos = closeIdx + 1;
          }
        }
      }
      return { domain: { kind: 'any' } };
    }
    if (esc === 'n') return { code: 10 };
    if (esc === 'r') return { code: 13 };
    if (esc === 't') return { code: 9 };
    if (esc === 'f') return { code: 12 };
    if (esc === 'v') return { code: 11 };
    if (esc === '0') {
      if (pos < len && pattern[pos]! >= '0' && pattern[pos]! <= '7') {
        // Legacy octal escape: consume remaining octal digits and classify conservatively
        while (pos < len && pattern[pos]! >= '0' && pattern[pos]! <= '7') {
          pos += 1;
        }
        return { domain: { kind: 'any' } };
      }
      return { code: 0 };
    }
    if (esc === 'x') {
      if (pos + 2 <= len && /^[0-9a-fA-F]{2}$/.test(pattern.slice(pos, pos + 2))) {
        const code = Number.parseInt(pattern.slice(pos, pos + 2), 16);
        pos += 2;
        return { code };
      }
      return { domain: { kind: 'any' } };
    }
    if (esc === 'u') {
      // Only consume `{...}` when the interior is pure hex digits (so `\u{(a+)+}` or `\u{1,20}`
      // in non-Unicode mode cannot hide a group or variable quantifier).
      if (pos < len && pattern[pos] === '{') {
        const closeIdx = pattern.indexOf('}', pos + 1);
        if (closeIdx !== -1) {
          const hex = pattern.slice(pos + 1, closeIdx);
          if (/^[0-9a-fA-F]+$/.test(hex)) {
            pos = closeIdx + 1;
            // Classify conservatively as wildcard so it overlaps both the Unicode code point
            // and literal 'u' in non-Unicode mode.
            return { domain: { kind: 'any' } };
          }
        }
      }
      if (pos + 4 <= len && /^[0-9a-fA-F]{4}$/.test(pattern.slice(pos, pos + 4))) {
        const code = Number.parseInt(pattern.slice(pos, pos + 4), 16);
        pos += 4;
        return { code };
      }
      return { domain: { kind: 'any' } };
    }
    if (esc === 'c') {
      if (pos < len && /[a-zA-Z]/.test(pattern[pos]!)) {
        const ctrl = pattern[pos]!;
        pos += 1;
        return { code: ctrl.toUpperCase().charCodeAt(0) % 32 };
      }
      return { domain: { kind: 'any' } };
    }
    if (REGEX_IDENTITY_ESCAPE_CHARS.has(esc)) {
      return { code: esc.charCodeAt(0) };
    }
    // Conservatively classify any unrecognized escape as wildcard so it can never bypass overlap checks
    return { domain: { kind: 'any' } };
  }

  function parseCharClass(): CharDomain {
    // Assumes pattern[pos] === '['
    pos += 1;
    let negated = false;
    if (pos < len && pattern[pos] === '^') {
      negated = true;
      pos += 1;
    }
    const chars = new Set<number>();
    let hasWildcardMember = false;

    const readClassAtom = (): { code?: number; domain?: CharDomain } => {
      const ch = pattern[pos]!;
      pos += 1;
      if (ch === '\\' && pos < len) {
        const decoded = decodeEscape(true);
        return { code: decoded.code, domain: decoded.domain };
      }
      return { code: ch.charCodeAt(0) };
    };

    const addClassAtom = (atom: { code?: number; domain?: CharDomain }): void => {
      if (atom.code !== undefined) {
        chars.add(atom.code);
      } else if (atom.domain) {
        if (atom.domain.kind === 'any' || atom.domain.negated) {
          hasWildcardMember = true;
        } else {
          for (const c of atom.domain.chars) chars.add(c);
        }
      }
    };

    // Match exact ECMAScript RegExp semantics: `[]` and `[^]` close immediately on the first `]`.
    while (pos < len) {
      if (pattern[pos] === ']') {
        pos += 1;
        break;
      }
      const startAtom = readClassAtom();
      if (
        startAtom.code !== undefined &&
        pos + 1 < len &&
        pattern[pos] === '-' &&
        pattern[pos + 1] !== ']'
      ) {
        pos += 1; // consume '-'
        const endAtom = readClassAtom();
        if (endAtom.code !== undefined && endAtom.code >= startAtom.code) {
          if (endAtom.code - startAtom.code <= 256) {
            for (let c = startAtom.code; c <= endAtom.code; c += 1) {
              chars.add(c);
            }
          } else {
            hasWildcardMember = true;
          }
          continue;
        }
        // Annex B fallback (e.g. [a-\d], [a-\w], [a-\s], [a-\D]): preserve startAtom, literal '-', AND endAtom
        addClassAtom(startAtom);
        chars.add(45); // '-'
        addClassAtom(endAtom);
        continue;
      }
      addClassAtom(startAtom);
    }

    if (hasWildcardMember) return { kind: 'any' };
    if (negated && chars.size === 0) return { kind: 'any' };
    return { kind: 'set', chars, negated };
  }

  function parseQuantifier(): { min: number; max: number } | null {
    if (pos >= len) return null;
    const ch = pattern[pos]!;
    if (ch === '*') {
      pos += 1;
      if (pos < len && pattern[pos] === '?') pos += 1;
      return { min: 0, max: Number.POSITIVE_INFINITY };
    }
    if (ch === '+') {
      pos += 1;
      if (pos < len && pattern[pos] === '?') pos += 1;
      return { min: 1, max: Number.POSITIVE_INFINITY };
    }
    if (ch === '?') {
      pos += 1;
      if (pos < len && pattern[pos] === '?') pos += 1;
      return { min: 0, max: 1 };
    }
    if (ch === '{') {
      const m = /^\{(\d+)(?:,(\d*))?\}/.exec(pattern.slice(pos));
      if (m) {
        pos += m[0].length;
        if (pos < len && pattern[pos] === '?') pos += 1;
        const min = Number(m[1]);
        const max =
          m[2] === undefined
            ? min
            : m[2] === ''
              ? Number.POSITIVE_INFINITY
              : Number(m[2]);
        return { min, max };
      }
    }
    return null;
  }

  function parseAlternation(stopAtParen: boolean): {
    analysis: RegexAnalysis;
    branches: RegexAnalysis[];
  } {
    const branches: RegexAnalysis[] = [];

    while (!failureReason) {
      const seq = parseSequence(stopAtParen);
      branches.push(seq);
      if (pos < len && pattern[pos] === '|') {
        pos += 1;
        continue;
      }
      break;
    }

    let localOverlappingBranches = 0;
    if (branches.length >= 2) {
      const hasEmptyBranch = branches.some((b) => b.canMatchEmpty);
      if (hasEmptyBranch) {
        localOverlappingBranches = branches.length - 1;
      } else {
        for (let i = 1; i < branches.length; i += 1) {
          for (let j = 0; j < i; j += 1) {
            if (charDomainOverlaps(branches[i]!.firstDomain, branches[j]!.firstDomain)) {
              localOverlappingBranches += 1;
              break;
            }
          }
        }
      }
    }

    if (localOverlappingBranches > 0) {
      totalOverlappingAlternationBranches += localOverlappingBranches;
      if (totalOverlappingAlternationBranches > MAX_OVERLAPPING_ALTERNATION_BRANCHES) {
        fail(
          'Excessive overlapping alternations are not allowed in validation patterns (ReDoS risk)',
        );
      }
    }

    const hasRepeatingQuantifier = branches.some((b) => b.hasRepeatingQuantifier);
    const hasVariableQuantifier = branches.some((b) => b.hasVariableQuantifier);
    const hasOverlappingAlternation =
      localOverlappingBranches > 0 || branches.some((b) => b.hasOverlappingAlternation);
    const canMatchEmpty = branches.some((b) => b.canMatchEmpty);
    const firstDomain = mergeDomains(branches.map((b) => b.firstDomain));
    const startsWithVariable = branches.some((b) => b.startsWithVariable);
    const startsWithStartAnchor =
      branches.length > 0 && branches.every((b) => b.startsWithStartAnchor);

    const trailingVarDomains = branches
      .map((b) => b.trailingVariableDomain)
      .filter((d): d is CharDomain => d !== null);
    const trailingVariableDomain =
      trailingVarDomains.length > 0 ? mergeDomains(trailingVarDomains) : null;

    const trailingRepDomains = branches
      .map((b) => b.trailingRepeatingVariableDomain)
      .filter((d): d is CharDomain => d !== null);
    const trailingRepeatingVariableDomain =
      trailingRepDomains.length > 0 ? mergeDomains(trailingRepDomains) : null;

    const overlappingChainCount = branches.reduce(
      (max, b) => Math.max(max, b.overlappingChainCount),
      0,
    );
    const hasOverlappingChain =
      overlappingChainCount >= 1 || branches.some((b) => b.hasOverlappingChain);

    return {
      analysis: {
        hasRepeatingQuantifier,
        hasVariableQuantifier,
        hasOverlappingAlternation,
        canMatchEmpty,
        firstDomain,
        startsWithVariable,
        startsWithStartAnchor,
        hasOverlappingChain,
        trailingVariableDomain,
        trailingRepeatingVariableDomain,
        overlappingChainCount,
      },
      branches,
    };
  }

  function makeAtomicAnalysis(
    domain: CharDomain,
    canMatchEmpty = false,
    startsWithStartAnchor = false,
  ): RegexAnalysis {
    return {
      hasRepeatingQuantifier: false,
      hasVariableQuantifier: false,
      hasOverlappingAlternation: false,
      canMatchEmpty,
      firstDomain: domain,
      startsWithVariable: false,
      startsWithStartAnchor,
      hasOverlappingChain: false,
      trailingVariableDomain: null,
      trailingRepeatingVariableDomain: null,
      overlappingChainCount: 0,
    };
  }

  function parseSequence(stopAtParen: boolean): RegexAnalysis {
    let hasRepeatingQuantifier = false;
    let hasVariableQuantifier = false;
    let hasOverlappingAlternation = false;
    let canMatchEmpty = true;
    const leadingDomains: CharDomain[] = [];
    let startsWithVariable = false;
    let isFirstAtom = true;
    let startsWithStartAnchor = false;
    let hasOverlappingChain = false;
    let prevVariableDomain: CharDomain | null = null;
    let pendingRepeatingVariableDomain: CharDomain | null = null;
    let overlappingChainCount = 0;

    while (pos < len && !failureReason) {
      const ch = pattern[pos]!;
      if (ch === '|' || (stopAtParen && ch === ')')) {
        break;
      }

      let atomAnalysis: RegexAnalysis;
      let isAnchor = false;

      if (ch === '(') {
        pos += 1;
        if (pos < len && pattern[pos] === '?') {
          const next = pattern[pos + 1];
          const next2 = pattern[pos + 2];
          if (
            next === '=' ||
            next === '!' ||
            (next === '<' && (next2 === '=' || next2 === '!'))
          ) {
            fail('Lookahead and lookbehind assertions are not allowed in validation patterns');
            break;
          }
          if (next === ':') {
            pos += 2;
          } else if (next === '<') {
            const closeIdx = pattern.indexOf('>', pos + 2);
            if (closeIdx !== -1) {
              pos = closeIdx + 1;
            } else {
              fail('Unsupported group syntax in validation patterns');
              break;
            }
          } else {
            fail('Unsupported group modifier syntax in validation patterns');
            break;
          }
        }
        const inner = parseAlternation(true);
        if (pos < len && pattern[pos] === ')') {
          pos += 1;
        }
        atomAnalysis = inner.analysis;
      } else if (ch === '[') {
        atomAnalysis = makeAtomicAnalysis(parseCharClass());
      } else if (ch === '.') {
        pos += 1;
        atomAnalysis = makeAtomicAnalysis({ kind: 'any' });
      } else if (ch === '^' || ch === '$') {
        pos += 1;
        isAnchor = true;
        atomAnalysis = makeAtomicAnalysis(
          { kind: 'set', chars: new Set<number>(), negated: false },
          true,
          ch === '^',
        );
      } else if (ch === '\\') {
        pos += 1;
        if (pos >= len) break;
        const decoded = decodeEscape(false);
        if (failureReason) break;
        if (decoded.isAnchor) {
          isAnchor = true;
          atomAnalysis = makeAtomicAnalysis(
            { kind: 'set', chars: new Set<number>(), negated: false },
            true,
          );
        } else if (decoded.domain) {
          atomAnalysis = makeAtomicAnalysis(decoded.domain);
        } else {
          atomAnalysis = makeAtomicAnalysis({
            kind: 'set',
            chars: new Set([decoded.code ?? 0]),
            negated: false,
          });
        }
      } else {
        pos += 1;
        atomAnalysis = makeAtomicAnalysis({
          kind: 'set',
          chars: new Set([ch.charCodeAt(0)]),
          negated: false,
        });
      }

      if (failureReason) break;

      const quant = parseQuantifier();
      const isRepeating = quant !== null && quant.max > 1;
      const isVariable = quant !== null && quant.min !== quant.max;
      const isRepeatingVariable = isRepeating && isVariable;

      if (isFirstAtom) {
        isFirstAtom = false;
        if (atomAnalysis.startsWithStartAnchor && (quant === null || quant.min >= 1)) {
          startsWithStartAnchor = true;
        }
      }

      if (isVariable) {
        totalVariableQuantifiers += 1;
        if (totalVariableQuantifiers > MAX_VARIABLE_QUANTIFIERS) {
          fail(
            'Excessive variable quantifiers are not allowed in validation patterns (ReDoS risk)',
          );
          break;
        }
      }

      if (isRepeating) {
        if (atomAnalysis.hasVariableQuantifier) {
          fail(
            'Nested variable quantifiers are not allowed in validation patterns (ReDoS risk)',
          );
          break;
        }
        if (atomAnalysis.canMatchEmpty) {
          fail(
            'Quantified empty-matching subpatterns are not allowed in validation patterns (ReDoS risk)',
          );
          break;
        }
        if (atomAnalysis.hasOverlappingAlternation) {
          fail(
            'Quantified overlapping alternations are not allowed in validation patterns (ReDoS risk)',
          );
          break;
        }
      }

      const itemStartsVariable = isVariable || atomAnalysis.startsWithVariable;

      if (itemStartsVariable && prevVariableDomain !== null) {
        if (charDomainOverlaps(prevVariableDomain, atomAnalysis.firstDomain)) {
          fail(
            'Adjacent overlapping variable quantifiers are not allowed in validation patterns (ReDoS risk)',
          );
          break;
        }
      }

      if (isRepeating || atomAnalysis.hasRepeatingQuantifier) {
        hasRepeatingQuantifier = true;
      }
      if (isVariable || atomAnalysis.hasVariableQuantifier) {
        hasVariableQuantifier = true;
      }
      if (atomAnalysis.hasOverlappingAlternation) {
        hasOverlappingAlternation = true;
      }

      const itemCanMatchEmpty =
        (quant !== null && quant.min === 0) || atomAnalysis.canMatchEmpty;

      if (!isAnchor) {
        // Check whether a prior repeating variable quantifier (max > 1) overlaps this atom
        if (pendingRepeatingVariableDomain !== null) {
          if (charDomainOverlaps(pendingRepeatingVariableDomain, atomAnalysis.firstDomain)) {
            overlappingChainCount += 1;
            hasOverlappingChain = true;
            if (overlappingChainCount >= 2) {
              fail(
                'Multiple ambiguous variable quantifiers are not allowed in validation patterns (ReDoS risk)',
              );
              break;
            }
            if (!itemCanMatchEmpty) {
              pendingRepeatingVariableDomain = null;
            }
          } else if (!itemCanMatchEmpty) {
            // Mandatory disjoint atom cleanly terminates backtracking for the prior quantifier
            pendingRepeatingVariableDomain = null;
          }
        }

        if (atomAnalysis.hasOverlappingChain || atomAnalysis.overlappingChainCount >= 1) {
          hasOverlappingChain = true;
        }
        overlappingChainCount += atomAnalysis.overlappingChainCount;
        if (overlappingChainCount >= 2) {
          fail(
            'Multiple ambiguous variable quantifiers are not allowed in validation patterns (ReDoS risk)',
          );
          break;
        }
      }

      if (canMatchEmpty && !isAnchor) {
        leadingDomains.push(atomAnalysis.firstDomain);
        if (itemStartsVariable) {
          startsWithVariable = true;
        }
      }
      if (!itemCanMatchEmpty) {
        canMatchEmpty = false;
      }

      if (!isAnchor) {
        const currentTrailingVar = isVariable
          ? atomAnalysis.firstDomain
          : atomAnalysis.trailingVariableDomain;
        const currentTrailingRepVar = isRepeatingVariable
          ? atomAnalysis.firstDomain
          : atomAnalysis.trailingRepeatingVariableDomain;

        if (currentTrailingVar !== null) {
          if (itemCanMatchEmpty && prevVariableDomain !== null) {
            prevVariableDomain = mergeDomains([prevVariableDomain, currentTrailingVar]);
          } else {
            prevVariableDomain = currentTrailingVar;
          }
        } else if (!itemCanMatchEmpty) {
          prevVariableDomain = null;
        }

        if (currentTrailingRepVar !== null) {
          if (itemCanMatchEmpty && pendingRepeatingVariableDomain !== null) {
            pendingRepeatingVariableDomain = mergeDomains([
              pendingRepeatingVariableDomain,
              currentTrailingRepVar,
            ]);
          } else {
            pendingRepeatingVariableDomain = currentTrailingRepVar;
          }
        }
        // When itemCanMatchEmpty is true and currentTrailing* is null (nullable separator like `b?` or `b{0}`),
        // preserve prevVariableDomain and pendingRepeatingVariableDomain so `a+b?a+` is caught!
      }
    }

    return {
      hasRepeatingQuantifier,
      hasVariableQuantifier,
      hasOverlappingAlternation,
      canMatchEmpty,
      firstDomain: mergeDomains(leadingDomains),
      startsWithVariable,
      startsWithStartAnchor,
      hasOverlappingChain: hasOverlappingChain || overlappingChainCount >= 1,
      trailingVariableDomain: prevVariableDomain,
      trailingRepeatingVariableDomain: pendingRepeatingVariableDomain,
      overlappingChainCount,
    };
  }

  const root = parseAlternation(false);

  if (!failureReason) {
    for (const branch of root.branches) {
      if (!branch.startsWithStartAnchor && (branch.hasOverlappingChain || branch.overlappingChainCount >= 1)) {
        fail(
          'Unanchored patterns with ambiguous overlapping variable quantifiers are not allowed (ReDoS risk)',
        );
        break;
      }
    }
  }

  if (failureReason) {
    return { safe: false, reason: failureReason };
  }
  return { safe: true };
}

export const contentTypeApiIdSchema = z
  .string()
  .min(2)
  .max(64)
  .regex(
    /^[a-z][a-z0-9_]{1,63}$/,
    'Content type API ID must be snake_case starting with a lowercase letter',
  );

function containsNulByte(root: unknown): boolean {
  if (typeof root === 'string') return root.includes('\u0000');
  if (root === null || root === undefined || typeof root !== 'object') {
    return false;
  }
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === 'string') {
      if (current.includes('\u0000')) return true;
    } else if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i += 1) {
        stack.push(current[i]);
      }
    } else if (current !== null && typeof current === 'object') {
      for (const [k, v] of Object.entries(current as Record<string, unknown>)) {
        if (k.includes('\u0000')) return true;
        stack.push(v);
      }
    }
  }
  return false;
}

const NO_NUL_MSG = 'Must not contain NUL bytes';
const noNul = (val: string) => !val.includes('\u0000');

export const selectOptionSchema = z.object({
  value: z.string().min(1).max(100).refine(noNul, NO_NUL_MSG),
  label: z.string().min(1).max(150).refine(noNul, NO_NUL_MSG),
});
export type SelectOption = z.infer<typeof selectOptionSchema>;

export const fieldValidationsSchema = z
  .object({
    minLength: z.number().int().min(0).optional(),
    maxLength: z.number().int().min(1).optional(),
    pattern: z.string().max(MAX_FIELD_PATTERN_LENGTH).refine(noNul, NO_NUL_MSG).optional(),
    min: z.number().optional(),
    max: z.number().optional(),
    integerOnly: z.boolean().optional(),
    dateOnly: z.boolean().optional(),
    minDate: z.string().refine(noNul, NO_NUL_MSG).optional(),
    maxDate: z.string().refine(noNul, NO_NUL_MSG).optional(),
    multiple: z.boolean().optional(),
    allowedMimeTypes: z
      .array(z.string().min(1).refine(noNul, NO_NUL_MSG))
      .optional(),
    maxSizeBytes: z.number().int().positive().optional(),
    requireAltText: z.boolean().optional(),
    allowedContentTypes: z.array(contentTypeApiIdSchema).optional(),
    maxItems: z.number().int().min(1).optional(),
    options: z.array(selectOptionSchema).optional(),
    sourceField: fieldIdSchema.optional(),
    kind: z.enum(['url', 'email', 'either']).optional(),
    maxBytes: z.number().int().positive().optional(),
    schemaHint: z.string().max(500).refine(noNul, NO_NUL_MSG).optional(),
    placeholder: z.string().max(200).refine(noNul, NO_NUL_MSG).optional(),
    allowedNodes: z.array(z.string().refine(noNul, NO_NUL_MSG)).optional(),
  })
  .strict();

export type FieldValidations = z.infer<typeof fieldValidationsSchema>;

export const fieldDefinitionSchema = z
  .object({
    id: fieldIdSchema,
    name: z.string().min(1).max(100).refine(noNul, NO_NUL_MSG),
    type: fieldTypeSchema,
    required: z.boolean().default(false),
    localized: z.boolean().default(false),
    unique: z.boolean().default(false),
    helpText: z.string().max(500).refine(noNul, NO_NUL_MSG).optional(),
    defaultValue: z.unknown().optional(),
    validations: fieldValidationsSchema.optional(),
  })
  .superRefine((field, ctx) => {
    if (field.defaultValue !== undefined && containsNulByte(field.defaultValue)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['defaultValue'],
        message: NO_NUL_MSG,
      });
    }
    if (field.type === 'slug' && field.localized) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['localized'],
        message: 'Slug fields cannot be localized',
      });
    }
    if (
      field.type === 'select' &&
      (!field.validations?.options || field.validations.options.length === 0)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['validations', 'options'],
        message: 'Select fields require at least one option',
      });
    }
    if (field.type === 'select' && field.validations?.options) {
      const seenValues = new Set<string>();
      field.validations.options.forEach((opt, idx) => {
        if (seenValues.has(opt.value)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['validations', 'options', idx, 'value'],
            message: `Duplicate select option value "${opt.value}"`,
          });
        }
        seenValues.add(opt.value);
      });
    }
    if (field.validations?.pattern !== undefined) {
      const check = validateSafeRegexPattern(field.validations.pattern);
      if (!check.safe) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['validations', 'pattern'],
          message: check.reason,
        });
      }
    }
    if (
      field.validations?.minLength !== undefined &&
      field.validations?.maxLength !== undefined &&
      field.validations.minLength > field.validations.maxLength
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['validations', 'maxLength'],
        message: 'maxLength must be greater than or equal to minLength',
      });
    }
    if (
      field.validations?.min !== undefined &&
      field.validations?.max !== undefined &&
      field.validations.min > field.validations.max
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['validations', 'max'],
        message: 'max must be greater than or equal to min',
      });
    }
  });

export type FieldDefinition = z.infer<typeof fieldDefinitionSchema>;

export interface RichTextMark {
  type: string;
  attrs?: Record<string, unknown>;
}

export interface RichTextNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: RichTextNode[];
  marks?: RichTextMark[];
  text?: string;
}

export interface RichTextDocument {
  type: 'doc';
  content?: RichTextNode[];
}

export const richTextMarkSchema: z.ZodType<RichTextMark> = z.object({
  type: z.string().min(1).max(64),
  attrs: z.record(z.unknown()).optional(),
});

export const richTextNodeSchema: z.ZodType<RichTextNode> = z.lazy(() =>
  z.object({
    type: z.string().min(1).max(64),
    attrs: z.record(z.unknown()).optional(),
    content: z.array(richTextNodeSchema).optional(),
    marks: z.array(richTextMarkSchema).optional(),
    text: z.string().optional(),
  }),
);

export const richTextDocumentSchema: z.ZodType<RichTextDocument> = z.object({
  type: z.literal('doc'),
  content: z.array(richTextNodeSchema).optional(),
});

export const contentTypeInputSchema = z
  .object({
    apiId: contentTypeApiIdSchema,
    name: z.string().trim().min(1).max(120).refine(noNul, NO_NUL_MSG),
    description: z.string().max(1000).refine(noNul, NO_NUL_MSG).optional(),
    icon: z.string().max(64).refine(noNul, NO_NUL_MSG).optional(),
    isSingleton: z.boolean().default(false),
    displayField: fieldIdSchema.optional(),
    fields: z.array(fieldDefinitionSchema).max(100),
  })
  .superRefine((ct, ctx) => {
    if (containsNulByte(ct)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: NO_NUL_MSG,
      });
    }

    const seen = new Set<string>();
    const fieldById = new Map<string, FieldDefinition>();
    let slugCount = 0;

    ct.fields.forEach((field, idx) => {
      if (seen.has(field.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['fields', idx, 'id'],
          message: `Duplicate field ID "${field.id}"`,
        });
      }
      seen.add(field.id);
      fieldById.set(field.id, field);
      if (field.type === 'slug') {
        slugCount += 1;
        if (slugCount > 1) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['fields', idx, 'type'],
            message: 'A content type can have at most one slug field',
          });
        }
      }
    });

    ct.fields.forEach((field, idx) => {
      const sourceField = field.validations?.sourceField;
      if (field.type === 'slug' && sourceField !== undefined) {
        if (sourceField === field.id) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['fields', idx, 'validations', 'sourceField'],
            message: 'Slug sourceField cannot reference itself',
          });
        } else if (!fieldById.has(sourceField)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['fields', idx, 'validations', 'sourceField'],
            message: `Slug sourceField "${sourceField}" must match an existing field ID`,
          });
        }
      }
    });

    if (ct.displayField && !seen.has(ct.displayField)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['displayField'],
        message: `displayField "${ct.displayField}" must match an existing field ID`,
      });
    }
  });

export type ContentTypeInput = z.infer<typeof contentTypeInputSchema>;

export const contentTypeUpdateSchema = z
  .object({
    apiId: contentTypeApiIdSchema.optional(),
    name: z.string().trim().min(1).max(120).refine(noNul, NO_NUL_MSG).optional(),
    description: z
      .string()
      .max(1000)
      .refine(noNul, NO_NUL_MSG)
      .nullable()
      .optional(),
    icon: z.string().max(64).refine(noNul, NO_NUL_MSG).nullable().optional(),
    isSingleton: z.boolean().optional(),
    displayField: fieldIdSchema.nullable().optional(),
    fields: z.array(fieldDefinitionSchema).max(100).optional(),
  })
  .strict()
  .superRefine((patch, ctx) => {
    if (containsNulByte(patch)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: NO_NUL_MSG,
      });
    }
  });

export type ContentTypeUpdate = z.infer<typeof contentTypeUpdateSchema>;

export const ENTRY_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function slugifyEntrySlug(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 120)
    .replace(/-+$/g, '');
}
