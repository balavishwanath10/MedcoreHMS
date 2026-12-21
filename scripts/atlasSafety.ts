import type mongoose from 'mongoose';

export const REQUIRED_VERIFY_DB_NAME = 'medcorehms_verify';

export interface UriValidationResult {
  valid: boolean;
  dbName?: string;
  protocol?: 'mongodb+srv:' | 'mongodb:';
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
  existingCount: number;
  missingIndexes: IndexIssue[];
  mismatchedIndexes: IndexIssue[];
  unexpectedIndexes: Array<{ name?: string; key: Record<string, unknown> }>;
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

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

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

function extractDbNameFromMongoUri(uri: string): string | undefined {
  const withoutScheme = uri.replace(/^mongodb(\+srv)?:\/\//i, '');
  const withoutCreds = withoutScheme.includes('@')
    ? withoutScheme.slice(withoutScheme.lastIndexOf('@') + 1)
    : withoutScheme;
  const slashIdx = withoutCreds.indexOf('/');
  if (slashIdx === -1) return undefined;
  const pathPart = withoutCreds.slice(slashIdx + 1).split('?')[0]?.trim();
  if (!pathPart) return undefined;
  return decodeURIComponent(pathPart);
}

/**
 * Validates that MONGODB_URI is explicitly configured for strict Atlas verification:
 * - Must be present and non-placeholder
 * - Must use mongodb+srv:// or mongodb://
 * - Must NOT point to localhost / loopback / docker-local hosts
 * - Must target the exact permitted verification database name: medcorehms_verify
 *
 * Never includes credentials or raw URI strings in error reasons.
 */
export function validateAtlasVerifyUri(uri: string | undefined): UriValidationResult {
  if (!uri || !uri.trim()) {
    return {
      valid: false,
      reason: 'MONGODB_URI is missing or empty. Strict Atlas verification requires an explicit URI.',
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
      reason: 'MONGODB_URI must use the mongodb+srv:// or mongodb:// scheme.',
    };
  }

  const hosts = extractHostsFromMongoUri(trimmed);
  if (hosts.length === 0) {
    return {
      valid: false,
      reason: 'MONGODB_URI does not contain a valid host.',
    };
  }

  for (const host of hosts) {
    if (
      LOOPBACK_HOSTS.has(host) ||
      host.startsWith('127.') ||
      host.endsWith('.local') ||
      host === 'host.docker.internal'
    ) {
      return {
        valid: false,
        reason: `MONGODB_URI targets a forbidden local/loopback host (${host}). Strict Atlas verification rejects local endpoints.`,
      };
    }
  }

  const dbName = extractDbNameFromMongoUri(trimmed);
  if (!dbName) {
    return {
      valid: false,
      reason: `MONGODB_URI must explicitly specify the verification database name '${REQUIRED_VERIFY_DB_NAME}'.`,
    };
  }

  if (dbName !== REQUIRED_VERIFY_DB_NAME) {
    return {
      valid: false,
      reason: `MONGODB_URI targets database '${dbName}', which is rejected. Only '${REQUIRED_VERIFY_DB_NAME}' is permitted for this closeout.`,
    };
  }

  return {
    valid: true,
    dbName,
    protocol,
  };
}

export function assertConnectedVerifyDbName(dbName: string | undefined): void {
  if (dbName !== REQUIRED_VERIFY_DB_NAME) {
    throw new Error(
      `CONNECTED_DB_REJECTED: Connected database '${dbName || '(none)'}' does not match required verification database '${REQUIRED_VERIFY_DB_NAME}'.`,
    );
  }
}

function stableStringify(obj: unknown): string {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(stableStringify).join(',')}]`;
  const rec = obj as Record<string, unknown>;
  const keys = Object.keys(rec).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(rec[k])}`).join(',')}}`;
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

  // Also include path-level unique indexes (e.g. schema path `{ unique: true }`)
  for (const [pathName, schemaType] of Object.entries(model.schema.paths)) {
    const opts = (schemaType as any).options || {};
    if (opts.unique === true) {
      const alreadyPresent = results.some(
        (r) => Object.keys(r.key).length === 1 && r.key[pathName] === 1,
      );
      if (!alreadyPresent) {
        results.push({
          key: { [pathName]: 1 },
          options: {
            unique: true,
            ...(opts.sparse ? { sparse: true } : {}),
            ...(opts.partialFilterExpression
              ? { partialFilterExpression: opts.partialFilterExpression }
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
    const expectedKeyStr = stableStringify(expected.key);
    const matchingActual = actualIndexes.find(
      (actual) => stableStringify(actual.key) === expectedKeyStr,
    );

    if (!matchingActual) {
      missingIndexes.push({
        modelName,
        collectionName,
        expectedKey: expected.key,
        expectedOptions: expected.options,
        reason: `Required index missing on collection '${collectionName}' (${expectedKeyStr})`,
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
    if (expected.options.sparse !== undefined && Boolean(expected.options.sparse) !== Boolean(matchingActual.sparse)) {
      mismatches.push(
        `sparse mismatch (expected=${Boolean(expected.options.sparse)}, actual=${Boolean(matchingActual.sparse)})`,
      );
    }
    if (expected.options.partialFilterExpression !== undefined) {
      const expFilter = stableStringify(expected.options.partialFilterExpression);
      const actFilter = stableStringify(matchingActual.partialFilterExpression);
      if (expFilter !== actFilter) {
        mismatches.push(`partialFilterExpression mismatch (expected=${expFilter}, actual=${actFilter})`);
      }
    }
    if (
      expected.options.expireAfterSeconds !== undefined &&
      expected.options.expireAfterSeconds !== matchingActual.expireAfterSeconds
    ) {
      mismatches.push(
        `expireAfterSeconds mismatch (expected=${expected.options.expireAfterSeconds}, actual=${matchingActual.expireAfterSeconds})`,
      );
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
      if (stableStringify(idx.key) === '{"_id":1}') return false;
      return true;
    })
    .map((idx) => ({ name: idx.name, key: idx.key }));

  return {
    modelName,
    collectionName,
    status: missingIndexes.length === 0 && mismatchedIndexes.length === 0 ? 'PASS' : 'FAIL',
    existingCount: actualIndexes.length,
    missingIndexes,
    mismatchedIndexes,
    unexpectedIndexes,
  };
}

export function assertIndexReportsValid(reports: CollectionIndexReport[]): void {
  const failing = reports.filter((r) => r.status === 'FAIL');
  if (failing.length === 0) return;

  const details = failing
    .map((r) => {
      const missing = r.missingIndexes.map((m) => `MISSING ${JSON.stringify(m.expectedKey)}`).join(', ');
      const mismatched = r.mismatchedIndexes
        .map((m) => `MISMATCH ${JSON.stringify(m.expectedKey)} (${m.reason})`)
        .join(', ');
      return `${r.modelName}[${r.collectionName}]: ${[missing, mismatched].filter(Boolean).join(' | ')}`;
    })
    .join('\n  ');

  throw new Error(
    `INDEX_INSPECTION_FAILED: Read-only index inspection found missing or mismatched indexes (requires separate approval and remediation):\n  ${details}`,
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

  // Only delete the parent synthetic Hospital AFTER every dependent collection is verified clean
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
