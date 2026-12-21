import type mongoose from 'mongoose';

export const REQUIRED_VERIFY_DB_NAME = 'medcorehms_verify';

/**
 * Explicit unexpected-index policy for this Atlas safety closeout:
 * - Unexpected indexes cause collection report status = 'FAIL'
 * - assertIndexReportsValid() throws with exact unexpected index names and key specs
 * - No index is ever created, altered, or dropped automatically
 */
export const UNEXPECTED_INDEX_POLICY = 'FAIL' as const;

export type EndpointClassification =
  | 'ATLAS_HOST_CANDIDATE'
  | 'REMOTE_MONGODB_NON_ATLAS_HOST'
  | 'INVALID';

export interface UriValidationResult {
  valid: boolean;
  dbName?: string;
  protocol?: 'mongodb+srv:' | 'mongodb:';
  endpointClassification: EndpointClassification;
  validationScope: 'REMOTE_ENDPOINT_SYNTAX_ONLY';
  warnings: string[];
  reason?: string;
}

export interface IndexIssue {
  modelName: string;
  collectionName: string;
  expectedKey: Record<string, unknown>;
  expectedOptions?: Record<string, unknown>;
  actualIndex?: Record<string, unknown>;
  reason: string;
}

export interface CollectionIndexReport {
  modelName: string;
  collectionName: string;
  status: 'PASS' | 'FAIL';
  unexpectedIndexPolicy: typeof UNEXPECTED_INDEX_POLICY;
  existingCount: number;
  missingIndexes: IndexIssue[];
  mismatchedIndexes: IndexIssue[];
  unexpectedIndexes: Array<{ name?: string; key: Record<string, unknown> }>;
  comparedOptions: readonly string[];
  uninspectedOptions?: readonly string[];
}

export interface CleanupTarget {
  name: string;
  deleteMany: () => Promise<unknown>;
  countRemaining: () => Promise<number>;
}

export interface CleanupResult {
  ok: boolean;
  remainingByCollection: Record<string, number>;
  errors: string[];
}

export const COMPARED_INDEX_OPTIONS = [
  'unique',
  'sparse',
  'partialFilterExpression',
  'expireAfterSeconds',
] as const;

/**
 * MongoDB index options intentionally NOT compared by this verifier because
 * they are not declared by the project's Mongoose schemas.
 */
export const UNINSPECTED_INDEX_OPTIONS = [
  'collation',
  'hidden',
  'wildcardProjection',
  'default_language',
] as const;

const LOOPBACK_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]',
  '0:0:0:0:0:0:0:1',
  '[0:0:0:0:0:0:0:1]',
  '0.0.0.0',
]);

function extractHostsFromMongoUri(uri: string): string[] {
  const withoutScheme = uri.replace(/^mongodb(\+srv)?:\/\//i, '');
  const withoutCreds = withoutScheme.includes('@')
    ? withoutScheme.slice(withoutScheme.lastIndexOf('@') + 1)
    : withoutScheme;
  const hostSection = withoutCreds.split('/')[0]?.split('?')[0] || '';
  if (!hostSection) return [];
  return hostSection
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean)
    .map((entry) => {
      if (entry.startsWith('[')) {
        const endBracket = entry.indexOf(']');
        return endBracket >= 0 ? entry.slice(0, endBracket + 1).toLowerCase() : entry.toLowerCase();
      }
      return entry.split(':')[0].toLowerCase();
    });
}

function extractDbNameFromMongoUri(
  uri: string,
): { ok: true; dbName?: string } | { ok: false; reason: string } {
  const withoutScheme = uri.replace(/^mongodb(\+srv)?:\/\//i, '');
  const withoutCreds = withoutScheme.includes('@')
    ? withoutScheme.slice(withoutScheme.lastIndexOf('@') + 1)
    : withoutScheme;
  const slashIdx = withoutCreds.indexOf('/');
  if (slashIdx === -1) return { ok: true, dbName: undefined };
  const pathPart = withoutCreds.slice(slashIdx + 1).split('?')[0]?.trim();
  if (!pathPart) return { ok: true, dbName: undefined };
  try {
    return { ok: true, dbName: decodeURIComponent(pathPart) };
  } catch {
    return { ok: false, reason: 'MONGODB_URI contains malformed percent-encoding in database path.' };
  }
}

function isAtlasHostDomain(host: string): boolean {
  return host.endsWith('.mongodb.net');
}

/**
 * Performs remote MongoDB endpoint syntax validation (NOT Atlas provider authentication).
 *
 * Enforces:
 * - Non-empty, non-placeholder URI
 * - mongodb+srv:// or mongodb:// scheme
 * - Rejection of localhost, loopback, 0.0.0.0, .local, and host.docker.internal
 * - Exact verification database name: medcorehms_verify
 *
 * Note: Passing this check does NOT prove the remote host is cryptographically authenticated
 * as MongoDB Atlas; it only validates endpoint syntax and classifies *.mongodb.net hosts as
 * ATLAS_HOST_CANDIDATE vs REMOTE_MONGODB_NON_ATLAS_HOST.
 * Never includes credentials or raw URI strings in error reasons or warnings.
 */
export function validateAtlasVerifyUri(uri: string | undefined): UriValidationResult {
  if (!uri || !uri.trim()) {
    return {
      valid: false,
      endpointClassification: 'INVALID',
      validationScope: 'REMOTE_ENDPOINT_SYNTAX_ONLY',
      warnings: [],
      reason: 'MONGODB_URI is missing or empty. Strict live verification requires an explicit URI.',
    };
  }

  const trimmed = uri.trim();
  const lower = trimmed.toLowerCase();

  if (
    lower.includes('placeholder') ||
    lower.includes('<password>') ||
    lower.includes('<username>') ||
    lower.includes('<cluster>')
  ) {
    return {
      valid: false,
      endpointClassification: 'INVALID',
      validationScope: 'REMOTE_ENDPOINT_SYNTAX_ONLY',
      warnings: [],
      reason: 'MONGODB_URI contains placeholder values and cannot be used for live verification.',
    };
  }

  let protocol: 'mongodb+srv:' | 'mongodb:';
  if (lower.startsWith('mongodb+srv://')) {
    protocol = 'mongodb+srv:';
  } else if (lower.startsWith('mongodb://')) {
    protocol = 'mongodb:';
  } else {
    return {
      valid: false,
      endpointClassification: 'INVALID',
      validationScope: 'REMOTE_ENDPOINT_SYNTAX_ONLY',
      warnings: [],
      reason: 'MONGODB_URI must use the mongodb+srv:// or mongodb:// scheme.',
    };
  }

  const hosts = extractHostsFromMongoUri(trimmed);
  if (hosts.length === 0) {
    return {
      valid: false,
      endpointClassification: 'INVALID',
      validationScope: 'REMOTE_ENDPOINT_SYNTAX_ONLY',
      warnings: [],
      reason: 'MONGODB_URI does not contain a valid host.',
    };
  }

  for (const host of hosts) {
    const normalizedHost = host.replace(/\.+$/, '');
    if (
      LOOPBACK_HOSTS.has(normalizedHost) ||
      normalizedHost.startsWith('127.') ||
      normalizedHost.endsWith('.local') ||
      normalizedHost === 'host.docker.internal'
    ) {
      return {
        valid: false,
        endpointClassification: 'INVALID',
        validationScope: 'REMOTE_ENDPOINT_SYNTAX_ONLY',
        warnings: [],
        reason: `MONGODB_URI targets a forbidden local/loopback host (${host}). Strict remote endpoint validation rejects local endpoints.`,
      };
    }
  }

  const dbExtract = extractDbNameFromMongoUri(trimmed);
  if (!dbExtract.ok) {
    return {
      valid: false,
      endpointClassification: 'INVALID',
      validationScope: 'REMOTE_ENDPOINT_SYNTAX_ONLY',
      warnings: [],
      reason: dbExtract.reason,
    };
  }
  const dbName = dbExtract.dbName;
  if (!dbName) {
    return {
      valid: false,
      endpointClassification: 'INVALID',
      validationScope: 'REMOTE_ENDPOINT_SYNTAX_ONLY',
      warnings: [],
      reason: `MONGODB_URI must explicitly specify the verification database name '${REQUIRED_VERIFY_DB_NAME}'.`,
    };
  }

  if (dbName !== REQUIRED_VERIFY_DB_NAME) {
    return {
      valid: false,
      endpointClassification: 'INVALID',
      validationScope: 'REMOTE_ENDPOINT_SYNTAX_ONLY',
      warnings: [],
      reason: `MONGODB_URI targets database '${dbName}', which is rejected. Only '${REQUIRED_VERIFY_DB_NAME}' is permitted for this closeout.`,
    };
  }

  const allAtlasHosts = hosts.every(isAtlasHostDomain);
  const warnings: string[] = [];
  if (!allAtlasHosts) {
    warnings.push(
      'Remote MongoDB endpoint does not use a *.mongodb.net hostname; endpoint validation does NOT confirm MongoDB Atlas provider identity.',
    );
  } else if (protocol !== 'mongodb+srv:') {
    warnings.push(
      'Endpoint uses *.mongodb.net with mongodb:// instead of mongodb+srv://; confirm TLS and replica-set parameters.',
    );
  }

  return {
    valid: true,
    dbName,
    protocol,
    endpointClassification: allAtlasHosts
      ? 'ATLAS_HOST_CANDIDATE'
      : 'REMOTE_MONGODB_NON_ATLAS_HOST',
    validationScope: 'REMOTE_ENDPOINT_SYNTAX_ONLY',
    warnings,
  };
}

export function assertConnectedVerifyDbName(dbName: string | undefined): void {
  if (dbName !== REQUIRED_VERIFY_DB_NAME) {
    throw new Error(
      `CONNECTED_DB_REJECTED: Connected database '${dbName || '(none)'}' does not match required verification database '${REQUIRED_VERIFY_DB_NAME}'.`,
    );
  }
}

export interface ReplicaConnectionDeps {
  connect: (uri: string, opts: { serverSelectionTimeoutMS: number }) => Promise<unknown>;
  getReadyState: () => number;
  getDbName: () => string | undefined;
  checkReplicaSet: () => Promise<boolean>;
}

/**
 * Pure, dependency-injectable live replica-set connection gate.
 * - If isLiveRequested is false: skips immediately with ZERO connection attempts.
 * - If isLiveRequested is true: strictly validates URI, connects, verifies DB name,
 *   and verifies replica-set topology before returning ready=true.
 */
export async function prepareReplicaTestConnection(
  params: {
    isLiveRequested: boolean;
    uri: string | undefined;
  },
  deps: ReplicaConnectionDeps,
): Promise<{
  status: 'SKIPPED' | 'READY';
  uriValidation?: UriValidationResult;
}> {
  if (!params.isLiveRequested) {
    return { status: 'SKIPPED' };
  }

  const uriValidation = validateAtlasVerifyUri(params.uri);
  if (!uriValidation.valid) {
    throw new Error(`FAIL: Strict live replica URI validation failed: ${uriValidation.reason}`);
  }

  await deps.connect(params.uri!, { serverSelectionTimeoutMS: 5000 });

  if (deps.getReadyState() !== 1) {
    throw new Error(
      `FAIL: MongoDB connection did not reach readyState 1 (got ${deps.getReadyState()}).`,
    );
  }

  assertConnectedVerifyDbName(deps.getDbName());

  const isReplicaSet = await deps.checkReplicaSet();
  if (!isReplicaSet) {
    throw new Error(
      'FAIL: Connected MongoDB instance is not a replica set with transaction support.',
    );
  }

  return { status: 'READY', uriValidation };
}

function stableStringify(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(stableStringify).join(',')}]`;
  const rec = obj as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`).join(',')}}`;
}

/**
 * Serializes a MongoDB index key specification while preserving field order.
 * Compound index key order is significant in MongoDB: { a: 1, b: 1 } !== { b: 1, a: 1 }.
 */
function serializeOrderedKey(keyObj: Record<string, unknown>): string {
  return JSON.stringify(Object.entries(keyObj));
}

function normalizeExpectedSchemaIndexes(
  model: mongoose.Model<any>,
): Array<{ key: Record<string, unknown>; options: Record<string, unknown> }> {
  const results: Array<{ key: Record<string, unknown>; options: Record<string, unknown> }> = [];
  const schemaIndexes = model.schema.indexes();

  for (const [keyObj, optObj] of schemaIndexes) {
    results.push({
      key: keyObj as Record<string, unknown>,
      options: (optObj || {}) as Record<string, unknown>,
    });
  }

  // Include path-level index declarations (unique, index, sparse, partialFilterExpression, expireAfterSeconds)
  const paths = model.schema.paths || {};
  for (const [pathName, schemaType] of Object.entries(paths)) {
    const opts = (schemaType as any).options || {};
    const hasPathIndex =
      opts.unique === true ||
      opts.index === true ||
      opts.sparse === true ||
      opts.partialFilterExpression !== undefined ||
      opts.expireAfterSeconds !== undefined;

    if (hasPathIndex) {
      const alreadyPresent = results.some(
        (r) => Object.keys(r.key).length === 1 && r.key[pathName] === 1,
      );
      if (!alreadyPresent) {
        results.push({
          key: { [pathName]: 1 },
          options: {
            ...(opts.unique === true ? { unique: true } : {}),
            ...(opts.sparse === true ? { sparse: true } : {}),
            ...(opts.partialFilterExpression !== undefined
              ? { partialFilterExpression: opts.partialFilterExpression }
              : {}),
            ...(opts.expireAfterSeconds !== undefined
              ? { expireAfterSeconds: opts.expireAfterSeconds }
              : {}),
          },
        });
      }
    }
  }

  return results;
}

/**
 * Strictly read-only index inspection against live MongoDB collection index metadata.
 * Compares all options declared by project Mongoose schemas:
 *   unique, sparse, partialFilterExpression, expireAfterSeconds
 *
 * Unexpected-index policy (FAIL): Any unexpected index marks status as 'FAIL' and causes
 * assertIndexReportsValid() to throw.
 *
 * NEVER calls syncIndexes(), createIndexes(), dropIndexes(), dropIndex(), or Model.init().
 */
export async function inspectCollectionIndexesReadOnly(
  modelName: string,
  model: mongoose.Model<any>,
): Promise<CollectionIndexReport> {
  const collectionName = model.collection?.name || modelName.toLowerCase();
  const actualIndexes = (await model.collection.indexes()) as Array<{
    name?: string;
    key: Record<string, unknown>;
    unique?: boolean;
    sparse?: boolean;
    partialFilterExpression?: Record<string, unknown>;
    expireAfterSeconds?: number;
  }>;

  const expectedIndexes = normalizeExpectedSchemaIndexes(model);
  const missingIndexes: IndexIssue[] = [];
  const mismatchedIndexes: IndexIssue[] = [];
  const matchedActualNames = new Set<string>(['_id_']);

  for (const expected of expectedIndexes) {
    const expectedKeyStr = serializeOrderedKey(expected.key);
    const matchingActual = actualIndexes.find(
      (actual) => serializeOrderedKey(actual.key) === expectedKeyStr,
    );

    if (!matchingActual) {
      missingIndexes.push({
        modelName,
        collectionName,
        expectedKey: expected.key,
        expectedOptions: expected.options,
        reason: `Required index missing on collection '${collectionName}' (${JSON.stringify(expected.key)})`,
      });
      continue;
    }

    if (matchingActual.name) matchedActualNames.add(matchingActual.name);

    const mismatches: string[] = [];
    if (Boolean(expected.options.unique) !== Boolean(matchingActual.unique)) {
      mismatches.push(
        `unique mismatch (expected=${Boolean(expected.options.unique)}, actual=${Boolean(matchingActual.unique)})`,
      );
    }
    if (Boolean(expected.options.sparse) !== Boolean(matchingActual.sparse)) {
      mismatches.push(
        `sparse mismatch (expected=${Boolean(expected.options.sparse)}, actual=${Boolean(matchingActual.sparse)})`,
      );
    }
    if (
      expected.options.partialFilterExpression !== undefined ||
      matchingActual.partialFilterExpression !== undefined
    ) {
      const expFilter = stableStringify(expected.options.partialFilterExpression);
      const actFilter = stableStringify(matchingActual.partialFilterExpression);
      if (expFilter !== actFilter) {
        mismatches.push(
          `partialFilterExpression mismatch (expected=${expFilter}, actual=${actFilter})`,
        );
      }
    }
    if (
      expected.options.expireAfterSeconds !== undefined ||
      matchingActual.expireAfterSeconds !== undefined
    ) {
      if (expected.options.expireAfterSeconds !== matchingActual.expireAfterSeconds) {
        mismatches.push(
          `expireAfterSeconds mismatch (expected=${expected.options.expireAfterSeconds}, actual=${matchingActual.expireAfterSeconds})`,
        );
      }
    }

    if (mismatches.length > 0) {
      mismatchedIndexes.push({
        modelName,
        collectionName,
        expectedKey: expected.key,
        expectedOptions: expected.options,
        actualIndex: matchingActual,
        reason: mismatches.join('; '),
      });
    }
  }

  const unexpectedIndexes = actualIndexes
    .filter((idx) => {
      if (idx.name && matchedActualNames.has(idx.name)) return false;
      if (serializeOrderedKey(idx.key) === '[["_id",1]]') return false;
      return true;
    })
    .map((idx) => ({ name: idx.name, key: idx.key }));

  const hasFailure =
    missingIndexes.length > 0 ||
    mismatchedIndexes.length > 0 ||
    (UNEXPECTED_INDEX_POLICY === 'FAIL' && unexpectedIndexes.length > 0);

  return {
    modelName,
    collectionName,
    status: hasFailure ? 'FAIL' : 'PASS',
    unexpectedIndexPolicy: UNEXPECTED_INDEX_POLICY,
    existingCount: actualIndexes.length,
    missingIndexes,
    mismatchedIndexes,
    unexpectedIndexes,
    comparedOptions: COMPARED_INDEX_OPTIONS,
    uninspectedOptions: UNINSPECTED_INDEX_OPTIONS,
  };
}

export function assertIndexReportsValid(reports: CollectionIndexReport[]): void {
  const failing = reports.filter((r) => r.status === 'FAIL');
  if (failing.length === 0) return;

  const details = failing
    .map((r) => {
      const missing = r.missingIndexes
        .map((m) => `MISSING ${JSON.stringify(m.expectedKey)}`)
        .join(', ');
      const mismatched = r.mismatchedIndexes
        .map((m) => `MISMATCH ${JSON.stringify(m.expectedKey)} (${m.reason})`)
        .join(', ');
      const unexpected =
        UNEXPECTED_INDEX_POLICY === 'FAIL'
          ? r.unexpectedIndexes
              .map((u) => `UNEXPECTED ${u.name || '(unnamed)'} ${JSON.stringify(u.key)}`)
              .join(', ')
          : '';
      return `${r.modelName}[${r.collectionName}]: ${[missing, mismatched, unexpected].filter(Boolean).join(' | ')}`;
    })
    .join('\n  ');

  throw new Error(
    `INDEX_INSPECTION_FAILED (policy: unexpected=${UNEXPECTED_INDEX_POLICY}): Read-only index inspection failed (requires separate approval and remediation):\n  ${details}`,
  );
}

/**
 * Cleans up dependent synthetic collections first, verifies zero remaining documents in each,
 * and only then deletes the parent synthetic Hospital document.
 */
export async function runVerifiedSyntheticCleanup(
  dependentTargets: CleanupTarget[],
  parentTarget?: CleanupTarget,
): Promise<CleanupResult> {
  const remainingByCollection: Record<string, number> = {};
  const errors: string[] = [];

  for (const target of dependentTargets) {
    try {
      await target.deleteMany();
    } catch (err: any) {
      errors.push(`DELETE_FAILED(${target.name}): ${err.message}`);
    }
  }

  for (const target of dependentTargets) {
    try {
      const remaining = await target.countRemaining();
      remainingByCollection[target.name] = remaining;
      if (remaining !== 0) {
        errors.push(`CLEANUP_INCOMPLETE(${target.name}): ${remaining} synthetic document(s) remain`);
      }
    } catch (err: any) {
      remainingByCollection[target.name] = -1;
      errors.push(`COUNT_FAILED(${target.name}): ${err.message}`);
    }
  }

  if (parentTarget) {
    const dependentsClean = errors.length === 0;
    if (!dependentsClean) {
      errors.push(
        `PARENT_DELETE_DEFERRED(${parentTarget.name}): Skipped deleting parent hospital because dependent cleanup did not succeed cleanly.`,
      );
    } else {
      try {
        await parentTarget.deleteMany();
        const remainingParent = await parentTarget.countRemaining();
        remainingByCollection[parentTarget.name] = remainingParent;
        if (remainingParent !== 0) {
          errors.push(
            `CLEANUP_INCOMPLETE(${parentTarget.name}): ${remainingParent} synthetic parent document(s) remain`,
          );
        }
      } catch (err: any) {
        remainingByCollection[parentTarget.name] = -1;
        errors.push(`DELETE_OR_COUNT_FAILED(${parentTarget.name}): ${err.message}`);
      }
    }
  }

  return {
    ok: errors.length === 0,
    remainingByCollection,
    errors,
  };
}
