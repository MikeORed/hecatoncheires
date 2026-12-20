import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { extractProfileEntityId, type ProfileIdResult } from './profile-entity-id.js';

const NUM_RUNS = 200;

/** Most strings that one run of the classification property checks. */
const MAX_CANDIDATES_PER_RUN = 32;

// --- The documented grammar ---

/**
 * The partitions of the Bedrock API reference pattern for inference profile ARNs. Property 5 states
 * the `aws` form, which every spike record has; `extractProfileEntityId` documents all five.
 */
const PARTITIONS = ['aws', 'aws-cn', 'aws-us-gov', 'aws-iso', 'aws-iso-b'] as const;
const PARTITION_SET: ReadonlySet<string> = new Set(PARTITIONS);
const SERVICE = 'bedrock';
const RESOURCE_TYPE = 'application-inference-profile';
const REGION_MAX_LENGTH = 20;
const ACCOUNT_LENGTH = 12;
const ID_MAX_LENGTH = 64;

/** The variable parts of an application inference profile ARN. */
interface ProfileArn {
  partition: string;
  region: string;
  account: string;
  id: string;
}

/** Every part of `{prefix}:{partition}:{service}:{region}:{account}:{resourceType}/{id}`. */
interface ArnParts extends ProfileArn {
  prefix: string;
  service: string;
  resourceType: string;
}

/** The ARN with the parts of `arn`, except the parts given in `replace`. */
function render(arn: ProfileArn, replace: Partial<ArnParts> = {}): string {
  const { prefix, partition, service, region, account, resourceType, id }: ArnParts = {
    prefix: 'arn',
    service: SERVICE,
    resourceType: RESOURCE_TYPE,
    ...arn,
    ...replace,
  };
  return `${prefix}:${partition}:${service}:${region}:${account}:${resourceType}/${id}`;
}

// --- Oracle ---

/** The rules of the grammar, in the order that the oracle checks them. */
const RULES = [
  'fields', // six fields separated by `:`
  'prefix', // the first field is `arn`
  'partition', // the second is one of PARTITIONS
  'service', // the third is `bedrock`
  'region', // the fourth has 1 to 20 lowercase letters, digits, and hyphens
  'account', // the fifth has 12 digits
  'path', // the sixth has two segments separated by `/`
  'resource-type', // the first segment is `application-inference-profile`
  'id', // the second segment has 1 to 64 letters, digits, periods, and hyphens
] as const;

type Rule = (typeof RULES)[number];

/** The id of an application inference profile ARN, or the first rule that a string breaks. */
type Verdict = { status: 'ok'; profileEntityId: string } | { status: 'malformed'; rule: Rule };

const isLowerCase = (char: string): boolean => char >= 'a' && char <= 'z';
const isUpperCase = (char: string): boolean => char >= 'A' && char <= 'Z';
const isLetter = (char: string): boolean => isLowerCase(char) || isUpperCase(char);
const isDigit = (char: string): boolean => char >= '0' && char <= '9';
const isRegionChar = (char: string): boolean => isLowerCase(char) || isDigit(char) || char === '-';
const isIdChar = (char: string): boolean =>
  isLetter(char) || isDigit(char) || char === '.' || char === '-';

/**
 * True when `text` has `min` to `max` UTF-16 code units and `allowed` accepts each of them. Every
 * allowed character is one code unit, so any other character, astral or not, fails the check.
 */
function isRunOf(
  text: string,
  min: number,
  max: number,
  allowed: (char: string) => boolean,
): boolean {
  if (text.length < min || text.length > max) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (!allowed(text[index])) return false;
  }
  return true;
}

/**
 * Test oracle for the documented grammar, written without a regular expression: it splits the
 * string at every `:`, splits the last field at every `/`, and checks each part on its own with a
 * loop over its characters. It trims nothing, and case matters.
 */
function classify(candidate: string): Verdict {
  const malformed = (rule: Rule): Verdict => ({ status: 'malformed', rule });
  const fields = candidate.split(':');
  if (fields.length !== 6) return malformed('fields');
  const [prefix, partition, service, region, account, path] = fields;
  if (prefix !== 'arn') return malformed('prefix');
  if (!PARTITION_SET.has(partition)) return malformed('partition');
  if (service !== SERVICE) return malformed('service');
  if (!isRunOf(region, 1, REGION_MAX_LENGTH, isRegionChar)) return malformed('region');
  if (!isRunOf(account, ACCOUNT_LENGTH, ACCOUNT_LENGTH, isDigit)) return malformed('account');
  const segments = path.split('/');
  if (segments.length !== 2) return malformed('path');
  const [resourceType, id] = segments;
  if (resourceType !== RESOURCE_TYPE) return malformed('resource-type');
  if (!isRunOf(id, 1, ID_MAX_LENGTH, isIdChar)) return malformed('id');
  return { status: 'ok', profileEntityId: id };
}

/** The `extractProfileEntityId` result that `verdict` stands for. */
function resultFor(verdict: Verdict): ProfileIdResult {
  return verdict.status === 'ok' ? verdict : { status: 'malformed' };
}

/** Adds one to the count of `key`. */
function tally<K>(counts: Map<K, number>, key: K): void {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

// --- Generators: valid ARNs ---

const LOWER_CASE = 'abcdefghijklmnopqrstuvwxyz';
const UPPER_CASE = LOWER_CASE.toUpperCase();
const DIGITS = '0123456789';
const REGION_ALPHABET = `${LOWER_CASE}${DIGITS}-`;
const ID_ALPHABET = `${UPPER_CASE}${LOWER_CASE}${DIGITS}.-`;

/** One character of `alphabet`, each as likely as the others. */
const charOf = (alphabet: string): fc.Arbitrary<string> => fc.constantFrom(...alphabet.split(''));

/** Strings of `minLength` to `maxLength` units of `unit`, spread over that whole range. */
const stringOf = (
  unit: fc.Arbitrary<string>,
  minLength: number,
  maxLength: number,
): fc.Arbitrary<string> => fc.string({ unit, minLength, maxLength, size: 'max' });

const arbDigit = charOf(DIGITS);
const arbRegionChar = charOf(REGION_ALPHABET);

/** An id character, with `.` and `-` drawn more often than their share of the alphabet. */
const arbIdChar = fc.oneof(
  { weight: 5, arbitrary: charOf(ID_ALPHABET) },
  { weight: 1, arbitrary: fc.constantFrom('.', '-') },
);

/**
 * Valid regions: real region names of the five partitions, and strings of the region alphabet of 1
 * character, of the maximum 20, and of any length between.
 */
const arbRegion = fc.oneof(
  fc.constantFrom(
    'us-east-1',
    'eu-central-2',
    'ap-southeast-4',
    'cn-north-1',
    'us-gov-west-1',
    'us-iso-east-1',
    'us-isob-east-1',
  ),
  stringOf(arbRegionChar, 1, 1),
  stringOf(arbRegionChar, REGION_MAX_LENGTH, REGION_MAX_LENGTH),
  stringOf(arbRegionChar, 1, REGION_MAX_LENGTH),
);

const arbAccount = stringOf(arbDigit, ACCOUNT_LENGTH, ACCOUNT_LENGTH);

/**
 * Valid ids: the form that Bedrock generated in the spike, 12 lowercase letters and digits, and
 * strings of the id alphabet of 1 character, of the maximum 64, and of any length between.
 */
const arbId = fc.oneof(
  stringOf(charOf(`${LOWER_CASE}${DIGITS}`), 12, 12),
  stringOf(arbIdChar, 1, 1),
  stringOf(arbIdChar, ID_MAX_LENGTH, ID_MAX_LENGTH),
  stringOf(arbIdChar, 1, ID_MAX_LENGTH),
);

/** The parts of a valid ARN, in any of the five partitions. */
const arbProfileArn: fc.Arbitrary<ProfileArn> = fc.record({
  partition: fc.constantFrom(...PARTITIONS),
  region: arbRegion,
  account: arbAccount,
  id: arbId,
});

// --- Generators: near misses ---

/** `text` with the character at `index` replaced by `char`. */
const replaceAt = (text: string, index: number, char: string): string =>
  text.slice(0, index) + char + text.slice(index + 1);

/** `text` with `char` inserted at `index`, from 0 (before the first character) to `text.length`. */
const insertAt = (text: string, index: number, char: string): string =>
  text.slice(0, index) + char + text.slice(index);

/** `text` without the character at `index`. */
const removeAt = (text: string, index: number): string =>
  text.slice(0, index) + text.slice(index + 1);

const flipCase = (char: string): string =>
  isUpperCase(char) ? char.toLowerCase() : char.toUpperCase();

/** The indices of the characters of `text` that pass `test`. */
function indicesWhere(text: string, test: (char: string) => boolean): number[] {
  const indices: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    if (test(text[index])) indices.push(index);
  }
  return indices;
}

/** `text` with one or more of its lowercase letters in upper case. */
function arbUpperCased(text: string): fc.Arbitrary<string> {
  const lower = indicesWhere(text, isLowerCase);
  return fc.tuple(fc.constantFrom(...lower), fc.subarray(lower)).map(([first, others]) => {
    const raised = new Set([first, ...others]);
    return text
      .split('')
      .map((char, index) => (raised.has(index) ? char.toUpperCase() : char))
      .join('');
  });
}

/**
 * One to three characters that `String.prototype.trim` removes: space, tab, line feed, carriage
 * return, vertical tab, form feed, no-break space, line and paragraph separators, byte order mark,
 * and ideographic space.
 */
const arbWhitespace = fc.string({
  unit: fc.constantFrom(
    ' ',
    '\t',
    '\n',
    '\r',
    '\v',
    '\f',
    '\u00a0',
    '\u2028',
    '\u2029',
    '\ufeff',
    '\u3000',
  ),
  minLength: 1,
  maxLength: 3,
});

/**
 * Partitions outside the grammar: AWS partitions that the Bedrock pattern does not list
 * (`aws-iso-e`, `aws-iso-f`, `aws-eusc`), near spellings of the five, the empty string, and `aws-`
 * with any other lowercase suffix.
 */
const arbUnknownPartition = fc
  .oneof(
    fc.constantFrom(
      'aws-foo',
      'aws-iso-e',
      'aws-iso-f',
      'aws-eusc',
      'aws-us',
      'aws-isob',
      'aws-iso-',
      'aws-',
      'awss',
      'aw',
      '-aws',
      'aws_cn',
      '',
    ),
    stringOf(charOf(`${LOWER_CASE}-`), 1, 8).map((suffix) => `aws-${suffix}`),
  )
  .filter((partition) => !PARTITION_SET.has(partition));

/** Services other than `bedrock`: other Bedrock and AWS services, near spellings, and any name. */
const arbOtherService = fc
  .oneof(
    fc.constantFrom(
      'bedrock-runtime',
      'bedrock-agent',
      'bedrock-agent-runtime',
      'bedrock-agentcore',
      'bedrocks',
      'bedroc',
      'sagemaker',
      's3',
      '',
    ),
    stringOf(charOf(`${LOWER_CASE}-`), 1, 12),
  )
  .filter((service) => service !== SERVICE);

/**
 * Characters that are not ASCII digits: letters, punctuation, a space, and the digit three of other
 * scripts (Arabic-Indic, fullwidth, and mathematical bold, which takes two UTF-16 code units).
 */
const arbNonDigit = fc.oneof(
  charOf(`${LOWER_CASE}${UPPER_CASE}-. `),
  fc.constantFrom('\u0663', '\uff13', '\u{1d7d1}'),
);

/**
 * A character of ARN-ish text: mostly id characters, often a separator, and sometimes a character
 * that no part of the grammar allows, among them the Kelvin sign, which a case-insensitive Unicode
 * pattern matches as `k`.
 */
const arbArnishChar = fc.oneof(
  { weight: 6, arbitrary: charOf(ID_ALPHABET) },
  { weight: 2, arbitrary: fc.constantFrom(':', '/') },
  { weight: 1, arbitrary: fc.constantFrom(' ', '\n', '_', '*', '\u00e9', '\u212a') },
);

/**
 * One kind of near miss: strings that differ from a valid ARN in one way, and the rule that each
 * of them breaks first, or null when the change can keep the ARN valid and the oracle decides.
 */
interface NearMissKind {
  name: string;
  breaks: Rule | null;
  of: (arn: ProfileArn) => fc.Arbitrary<string>;
}

/** `arn` with a character of `char` inserted into its id at any position, both ends included. */
const withInId = (arn: ProfileArn, char: fc.Arbitrary<string>): fc.Arbitrary<string> =>
  fc
    .tuple(fc.nat({ max: arn.id.length }), char)
    .map(([index, inserted]) => render(arn, { id: insertAt(arn.id, index, inserted) }));

const NEAR_MISS_KINDS: readonly NearMissKind[] = [
  {
    name: 'no-arn-prefix',
    breaks: 'fields',
    of: (arn) => fc.constant(render(arn).slice('arn:'.length)),
  },
  {
    name: 'leading-whitespace',
    breaks: 'prefix',
    of: (arn) => arbWhitespace.map((space) => space + render(arn)),
  },
  {
    name: 'upper-case-arn',
    breaks: 'prefix',
    of: (arn) => arbUpperCased('arn').map((prefix) => render(arn, { prefix })),
  },
  {
    name: 'unknown-partition',
    breaks: 'partition',
    of: (arn) => arbUnknownPartition.map((partition) => render(arn, { partition })),
  },
  {
    name: 'upper-case-partition',
    breaks: 'partition',
    of: (arn) => arbUpperCased(arn.partition).map((partition) => render(arn, { partition })),
  },
  {
    name: 'other-service',
    breaks: 'service',
    of: (arn) => arbOtherService.map((service) => render(arn, { service })),
  },
  {
    name: 'upper-case-service',
    breaks: 'service',
    of: (arn) => arbUpperCased(SERVICE).map((service) => render(arn, { service })),
  },
  {
    name: 'empty-region',
    breaks: 'region',
    of: (arn) => fc.constant(render(arn, { region: '' })),
  },
  {
    name: 'long-region',
    breaks: 'region',
    of: (arn) =>
      fc
        .oneof(
          stringOf(arbRegionChar, REGION_MAX_LENGTH + 1, REGION_MAX_LENGTH + 1),
          stringOf(arbRegionChar, REGION_MAX_LENGTH + 2, 2 * REGION_MAX_LENGTH),
        )
        .map((region) => render(arn, { region })),
  },
  {
    name: 'upper-case-region',
    breaks: 'region',
    of: (arn) =>
      fc
        .tuple(fc.nat({ max: arn.region.length - 1 }), charOf(UPPER_CASE))
        .map(([index, char]) => render(arn, { region: replaceAt(arn.region, index, char) })),
  },
  {
    name: 'account-length',
    breaks: 'account',
    of: (arn) =>
      fc
        .oneof(
          fc.constantFrom(ACCOUNT_LENGTH - 1, ACCOUNT_LENGTH + 1),
          fc.nat({ max: 2 * ACCOUNT_LENGTH }).filter((length) => length !== ACCOUNT_LENGTH),
        )
        .chain((length) => stringOf(arbDigit, length, length))
        .map((account) => render(arn, { account })),
  },
  {
    name: 'non-digit-account',
    breaks: 'account',
    of: (arn) =>
      fc
        .tuple(fc.nat({ max: ACCOUNT_LENGTH - 1 }), arbNonDigit)
        .map(([index, char]) => render(arn, { account: replaceAt(arn.account, index, char) })),
  },
  {
    name: 'inference-profile',
    breaks: 'resource-type',
    of: (arn) => fc.constant(render(arn, { resourceType: 'inference-profile' })),
  },
  {
    name: 'foundation-model',
    breaks: 'resource-type',
    of: (arn) => fc.constant(render(arn, { resourceType: 'foundation-model' })),
  },
  {
    name: 'upper-case-resource-type',
    breaks: 'resource-type',
    of: (arn) => arbUpperCased(RESOURCE_TYPE).map((resourceType) => render(arn, { resourceType })),
  },
  {
    name: 'empty-id',
    breaks: 'id',
    of: (arn) => fc.constant(render(arn, { id: '' })),
  },
  {
    name: 'long-id',
    breaks: 'id',
    of: (arn) =>
      fc
        .oneof(
          stringOf(arbIdChar, ID_MAX_LENGTH + 1, ID_MAX_LENGTH + 1),
          stringOf(arbIdChar, ID_MAX_LENGTH + 2, 2 * ID_MAX_LENGTH),
        )
        .map((id) => render(arn, { id })),
  },
  {
    name: 'slash-in-id',
    breaks: 'path',
    of: (arn) => withInId(arn, fc.constant('/')),
  },
  {
    name: 'colon-in-id',
    breaks: 'fields',
    of: (arn) => withInId(arn, fc.constant(':')),
  },
  {
    name: 'space-in-id',
    breaks: 'id',
    of: (arn) => withInId(arn, fc.constant(' ')),
  },
  {
    name: 'newline-in-id',
    breaks: 'id',
    of: (arn) => withInId(arn, fc.constantFrom('\n', '\r', '\r\n')),
  },
  {
    name: 'extra-segment',
    breaks: 'path',
    of: (arn) => stringOf(arbIdChar, 1, 12).map((segment) => `${render(arn)}/${segment}`),
  },
  {
    name: 'trailing-slash',
    breaks: 'path',
    of: (arn) => fc.constant(`${render(arn)}/`),
  },
  {
    name: 'trailing-whitespace',
    breaks: 'id',
    of: (arn) => arbWhitespace.map((space) => render(arn) + space),
  },
  // Character edits. An edit inside the region or the id often keeps the ARN valid, so the oracle
  // decides.
  {
    name: 'flip-case',
    breaks: null,
    of: (arn) => {
      const text = render(arn);
      return fc
        .constantFrom(...indicesWhere(text, isLetter))
        .map((index) => replaceAt(text, index, flipCase(text[index])));
    },
  },
  {
    name: 'replace-char',
    breaks: null,
    of: (arn) => {
      const text = render(arn);
      return fc
        .tuple(fc.nat({ max: text.length - 1 }), arbArnishChar)
        .map(([index, char]) => replaceAt(text, index, char));
    },
  },
  {
    name: 'insert-char',
    breaks: null,
    of: (arn) => {
      const text = render(arn);
      return fc
        .tuple(fc.nat({ max: text.length }), arbArnishChar)
        .map(([index, char]) => insertAt(text, index, char));
    },
  },
  {
    name: 'delete-char',
    breaks: null,
    of: (arn) => {
      const text = render(arn);
      return fc.nat({ max: text.length - 1 }).map((index) => removeAt(text, index));
    },
  },
];

const NEAR_MISS_NAMES: ReadonlySet<string> = new Set(NEAR_MISS_KINDS.map(({ name }) => name));

// --- Generators: candidates ---

/** A string to classify, where it came from, and the rule that it was built to break, if any. */
interface Candidate {
  source: string;
  breaks: Rule | null;
  value: string;
}

/** A near miss of a valid ARN, of any kind. */
const arbNearMiss: fc.Arbitrary<Candidate> = fc
  .tuple(arbProfileArn, fc.constantFrom(...NEAR_MISS_KINDS))
  .chain(([arn, { name, breaks, of }]) =>
    of(arn).map((value): Candidate => ({ source: name, breaks, value })),
  );

/** Any string of code points from all of Unicode. */
const arbUnicodeString = fc.string({ unit: 'binary', maxLength: 80, size: 'max' });

/** Strings of ARN-ish characters, long enough to hold several fields. */
const arbArnishString = stringOf(arbArnishChar, 0, 120);

/** The sources of the candidates that are not near misses. */
const ARBITRARY_SOURCES = ['unicode', 'arn-ish'] as const;

/** Arbitrary Unicode strings, ARN-ish strings, and near misses, which are three in four. */
const arbCandidate: fc.Arbitrary<Candidate> = fc.oneof(
  {
    weight: 1,
    arbitrary: arbUnicodeString.map((value): Candidate => ({
      source: 'unicode',
      breaks: null,
      value,
    })),
  },
  {
    weight: 1,
    arbitrary: arbArnishString.map((value): Candidate => ({
      source: 'arn-ish',
      breaks: null,
      value,
    })),
  },
  { weight: 6, arbitrary: arbNearMiss },
);

/** Any UTF-16 code unit, lone surrogates included. */
const arbCodeUnit = fc.integer({ min: 0, max: 0xffff }).map((code) => String.fromCharCode(code));

/**
 * Strings of every kind: any code points, any UTF-16 code units, ASCII control characters, ARN-ish
 * strings, valid ARNs, near misses, and valid ARNs whose id runs on for up to 50,000 more
 * characters and ends in any ARN-ish character, which a backtracking pattern would take too long
 * to reject.
 */
const arbAnyString = fc.oneof(
  fc.string({ unit: 'binary', maxLength: 200, size: 'max' }),
  fc.string({ unit: arbCodeUnit, maxLength: 200, size: 'max' }),
  fc.string({ unit: 'binary-ascii', maxLength: 200, size: 'max' }),
  arbArnishString,
  arbProfileArn.map((arn) => render(arn)),
  arbNearMiss.map(({ value }) => value),
  fc
    .tuple(arbProfileArn, fc.integer({ min: ID_MAX_LENGTH, max: 50_000 }), arbArnishChar)
    .map(([arn, length, last]) => render(arn, { id: arn.id + 'a'.repeat(length) + last })),
);

// Feature: phase-2-telemetry-pipeline, Property 5: Profile entity ID extraction
describe('extractProfileEntityId (property)', () => {
  /**
   * **Validates: Requirements 11.1**
   *
   * For any application inference profile ARN
   * `arn:{partition}:bedrock:{region}:{account}:application-inference-profile/{id}`, with any of
   * the five partitions, a region of 1 to 20 lowercase letters, digits, and hyphens, an account of
   * 12 digits, and an id of 1 to 64 letters, digits, periods, and hyphens, `extractProfileEntityId`
   * returns `{ status: 'ok', profileEntityId: id }`.
   */
  it('Feature: phase-2-telemetry-pipeline, Property 5: Profile entity ID extraction', () => {
    const runsIn = new Map<string, number>();
    const runsWith = {
      regionOf1: 0,
      regionOf20: 0,
      idOf1: 0,
      idOf64: 0,
      idWithPeriod: 0,
      idWithHyphen: 0,
    };
    const seen = { region: new Set<string>(), account: new Set<string>(), id: new Set<string>() };

    fc.assert(
      fc.property(arbProfileArn, (arn) => {
        expect(extractProfileEntityId(render(arn))).toStrictEqual({
          status: 'ok',
          profileEntityId: arn.id,
        });

        tally(runsIn, arn.partition);
        if (arn.region.length === 1) runsWith.regionOf1 += 1;
        if (arn.region.length === REGION_MAX_LENGTH) runsWith.regionOf20 += 1;
        if (arn.id.length === 1) runsWith.idOf1 += 1;
        if (arn.id.length === ID_MAX_LENGTH) runsWith.idOf64 += 1;
        if (arn.id.includes('.')) runsWith.idWithPeriod += 1;
        if (arn.id.includes('-')) runsWith.idWithHyphen += 1;
        for (const char of arn.region) seen.region.add(char);
        for (const char of arn.account) seen.account.add(char);
        for (const char of arn.id) seen.id.add(char);
      }),
      { numRuns: NUM_RUNS },
    );

    // Every partition appeared in many runs.
    for (const partition of PARTITIONS) {
      expect(runsIn.get(partition) ?? 0, partition).toBeGreaterThanOrEqual(NUM_RUNS / 20);
    }
    // So did both length bounds of the region and of the id, and ids with '.' and with '-'.
    for (const [name, count] of Object.entries(runsWith)) {
      expect(count, name).toBeGreaterThanOrEqual(NUM_RUNS / 20);
    }
    // Regions, accounts, and ids used every character of their alphabets, and no other.
    const sorted = (chars: Iterable<string>): string[] => [...chars].sort();
    expect(sorted(seen.region)).toEqual(sorted(REGION_ALPHABET));
    expect(sorted(seen.account)).toEqual(sorted(DIGITS));
    expect(sorted(seen.id)).toEqual(sorted(ID_ALPHABET));
  });

  /**
   * **Validates: Requirements 11.1**
   *
   * For any string, `extractProfileEntityId` returns what an independent classifier of the grammar
   * returns: the id for an application inference profile ARN, and `malformed` for any other
   * string. The strings are arbitrary Unicode, ARN-ish text, and near misses of valid ARNs, each
   * changed in one way: an unknown partition, service, or resource type, a region, account, or id
   * of the wrong length or with a character it may not hold, upper case in a fixed part, an extra
   * or empty path segment, whitespace at either end, no `arn:` prefix, or a single character
   * flipped, replaced, inserted, or deleted. Each run checks a batch of strings, so that every kind
   * of near miss appears many times in NUM_RUNS runs.
   */
  it('Feature: phase-2-telemetry-pipeline, Property 5: a string that is not such an ARN is malformed', () => {
    const candidatesFrom = new Map<string, number>();
    const firstBroken = new Map<Rule, number>();
    const nearMissOutcomes = { ok: 0, malformed: 0 };
    let candidateCount = 0;

    fc.assert(
      fc.property(
        fc.array(arbCandidate, { minLength: 1, maxLength: MAX_CANDIDATES_PER_RUN, size: 'max' }),
        (candidates) => {
          for (const { source, breaks, value } of candidates) {
            const label = `${source}: ${JSON.stringify(value)}`;
            const verdict = classify(value);
            // A near miss built to break a rule breaks that rule before any other.
            if (breaks !== null) {
              expect(verdict, label).toStrictEqual({ status: 'malformed', rule: breaks });
            }
            expect(extractProfileEntityId(value), label).toStrictEqual(resultFor(verdict));

            candidateCount += 1;
            tally(candidatesFrom, source);
            if (verdict.status === 'malformed') tally(firstBroken, verdict.rule);
            if (NEAR_MISS_NAMES.has(source)) nearMissOutcomes[verdict.status] += 1;
          }
        },
      ),
      { numRuns: NUM_RUNS },
    );

    const nearMissCount = nearMissOutcomes.ok + nearMissOutcomes.malformed;
    // Most strings were near misses, which reach the rules after the split into fields.
    expect(nearMissCount / candidateCount, 'near-miss share').toBeGreaterThanOrEqual(0.5);
    // Every kind of near miss, and both kinds of arbitrary string, appeared many times.
    for (const { name } of NEAR_MISS_KINDS) {
      expect(candidatesFrom.get(name) ?? 0, name).toBeGreaterThanOrEqual(NUM_RUNS / 20);
    }
    for (const source of ARBITRARY_SOURCES) {
      expect(candidatesFrom.get(source) ?? 0, source).toBeGreaterThanOrEqual(NUM_RUNS / 4);
    }
    // The near misses hit both outcomes: character edits inside the region or the id keep many
    // of them valid.
    expect(nearMissOutcomes.ok, 'valid near misses').toBeGreaterThanOrEqual(NUM_RUNS / 20);
    expect(nearMissOutcomes.malformed, 'malformed near misses').toBeGreaterThanOrEqual(NUM_RUNS);
    // Every rule of the grammar was the first rule broken by many strings.
    for (const rule of RULES) {
      expect(firstBroken.get(rule) ?? 0, rule).toBeGreaterThanOrEqual(NUM_RUNS / 20);
    }
  });

  /**
   * **Validates: Requirements 11.1**
   *
   * For any string, including lone surrogates, control characters, and strings of tens of
   * thousands of characters, `extractProfileEntityId` returns without throwing, and its result is
   * either `{ status: 'malformed' }` or `ok` with a non-empty id that is the last path segment of
   * the string.
   */
  it('Feature: phase-2-telemetry-pipeline, Property 5: extraction is total and never throws', () => {
    fc.assert(
      fc.property(arbAnyString, (value) => {
        // A throw fails the run, and fast-check reports the string.
        const result = extractProfileEntityId(value);
        if (result.status === 'ok') {
          expect(Object.keys(result).sort()).toEqual(['profileEntityId', 'status']);
          expect(result.profileEntityId).not.toBe('');
          expect(value.endsWith(`/${result.profileEntityId}`)).toBe(true);
        } else {
          expect(result).toStrictEqual({ status: 'malformed' });
        }
      }),
      { numRuns: NUM_RUNS },
    );
  });
});
