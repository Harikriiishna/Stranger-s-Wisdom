import { getTableColumns, getTableName, SQL } from 'drizzle-orm';
import * as schema from './schema.ts';

type Row = Record<string, unknown>;

const UNIQUE_KEY_MAP: Record<string, string[][]> = {
  profiles: [['id'], ['email']],
  password_resets: [['id']],
  questions: [['id']],
  answers: [['id']],
  reactions: [['id'], ['userId', 'answerId', 'reactionType']],
  saved_questions: [['id'], ['userId', 'questionId']],
  saved_answers: [['id'], ['userId', 'answerId']],
  answer_collections: [['id']],
  collection_answers: [['id'], ['collectionId', 'answerId']],
  notifications: [['id']],
  reports: [['id']],
  moderation_actions: [['id']],
  question_drafts: [['id']],
  one_voice_deliveries: [['id'], ['questionId']],
};

const tablesStore = new Map<string, Row[]>();
const serialCounters = new Map<string, number>();

function getTableRows(tableName: string): Row[] {
  let rows = tablesStore.get(tableName);
  if (!rows) {
    rows = [];
    tablesStore.set(tableName, rows);
  }
  return rows;
}

function nextSerial(tableName: string, colKey: string): number {
  const key = `${tableName}.${colKey}`;
  const next = (serialCounters.get(key) ?? 0) + 1;
  serialCounters.set(key, next);
  return next;
}

interface ColumnMeta {
  jsKey: string;
  sqlName: string;
  tableName: string;
  col: any;
}

const tableMetaCache = new Map<
  string,
  { bySqlName: Map<string, ColumnMeta>; byJsKey: Map<string, ColumnMeta> }
>();

function getTableMeta(table: any) {
  const tableName = getTableName(table);
  let cached = tableMetaCache.get(tableName);
  if (cached) return cached;

  const cols = getTableColumns(table);
  const bySqlName = new Map<string, ColumnMeta>();
  const byJsKey = new Map<string, ColumnMeta>();

  for (const [jsKey, col] of Object.entries(cols)) {
    const meta: ColumnMeta = {
      jsKey,
      sqlName: (col as any).name,
      tableName,
      col,
    };
    bySqlName.set(meta.sqlName, meta);
    byJsKey.set(jsKey, meta);
  }

  cached = { bySqlName, byJsKey };
  tableMetaCache.set(tableName, cached);
  return cached;
}

function getColumnMeta(col: any): ColumnMeta | null {
  if (!col || typeof col !== 'object' || !col.table || !col.name) return null;
  const meta = getTableMeta(col.table);
  return meta.bySqlName.get(col.name) ?? null;
}

function readColValue(
  context: Record<string, Row>,
  col: any
): unknown {
  const meta = getColumnMeta(col);
  if (!meta) return undefined;
  const row = context[meta.tableName];
  return row ? row[meta.jsKey] : undefined;
}

function ilikeMatch(value: unknown, pattern: string): boolean {
  const text =
    value === null || value === undefined
      ? ''
      : typeof value === 'string'
        ? value
        : JSON.stringify(value);
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/%/g, '.*')
    .replace(/_/g, '.');
  const regex = new RegExp(`^${escaped}$`, 'is');
  return regex.test(text);
}

function unwrapParam(val: unknown): unknown {
  if (val && typeof val === 'object' && 'value' in val && val.constructor?.name === 'Param') {
    return (val as { value: unknown }).value;
  }
  return val;
}

function evaluateSqlCondition(
  cond: unknown,
  context: Record<string, Row>
): boolean {
  if (!cond) return true;
  if (!(cond instanceof SQL) && !(cond as any)?.queryChunks) return true;

  const chunks: any[] = (cond as any).queryChunks;
  if (!Array.isArray(chunks) || chunks.length === 0) return true;

  // Unwrap parenthesized single SQL chunk: ['(', SQL, ')']
  if (
    chunks.length === 3 &&
    chunks[0]?.value?.[0] === '(' &&
    chunks[2]?.value?.[0] === ')'
  ) {
    return evaluateSqlCondition(chunks[1], context);
  }

  // Compound AND / OR list: [SQL, StringChunk(' and '|' or '), SQL, ...]
  const hasLogicalJoin = chunks.some(
    (c) =>
      c?.constructor?.name === 'StringChunk' &&
      (c?.value?.[0] === ' and ' || c?.value?.[0] === ' or ')
  );
  if (hasLogicalJoin) {
    const isOr = chunks.some(
      (c) =>
        c?.constructor?.name === 'StringChunk' && c?.value?.[0] === ' or '
    );
    const subExprs = chunks.filter(
      (c) => c instanceof SQL || Array.isArray(c?.queryChunks)
    );
    if (isOr) {
      return subExprs.some((sub) => evaluateSqlCondition(sub, context));
    }
    return subExprs.every((sub) => evaluateSqlCondition(sub, context));
  }

  // Constant false (e.g., inArray with empty array)
  if (
    chunks.length === 1 &&
    chunks[0]?.constructor?.name === 'StringChunk' &&
    String(chunks[0]?.value?.[0]).trim().toLowerCase() === 'false'
  ) {
    return false;
  }

  // Extract operator text, columns, params
  const stringText = chunks
    .filter((c) => c?.constructor?.name === 'StringChunk')
    .map((c) => (Array.isArray(c.value) ? c.value.join('') : String(c.value ?? '')))
    .join('')
    .trim();

  const colChunks = chunks.filter((c) => c?.table && c?.name);
  const nonColValues = chunks.filter(
    (c) =>
      c?.constructor?.name !== 'StringChunk' &&
      !(c?.table && c?.name)
  );

  if (colChunks.length >= 1) {
    const lhsVal = readColValue(context, colChunks[0]);

    if (stringText.toLowerCase() === 'is null') {
      return lhsVal === null || lhsVal === undefined;
    }

    if (stringText.toLowerCase() === 'is not null') {
      return lhsVal !== null && lhsVal !== undefined;
    }

    if (stringText === '=' && colChunks.length === 2) {
      const rhsVal = readColValue(context, colChunks[1]);
      return lhsVal === rhsVal;
    }

    if (stringText === '<>' && colChunks.length === 2) {
      const rhsVal = readColValue(context, colChunks[1]);
      return lhsVal !== rhsVal;
    }

    if (stringText === '=' && nonColValues.length >= 1) {
      const rhsVal = unwrapParam(nonColValues[0]);
      return lhsVal === rhsVal;
    }

    if ((stringText === '<>' || stringText === '!=') && nonColValues.length >= 1) {
      const rhsVal = unwrapParam(nonColValues[0]);
      return lhsVal !== rhsVal;
    }

    if (stringText.toLowerCase() === 'in' && nonColValues.length >= 1) {
      const arr = nonColValues[0];
      if (!Array.isArray(arr) || arr.length === 0) return false;
      const values = arr.map(unwrapParam);
      return values.includes(lhsVal);
    }

    if (
      (stringText.toLowerCase() === 'ilike' ||
        stringText.toLowerCase().includes('::text ilike')) &&
      nonColValues.length >= 1
    ) {
      const pattern = String(unwrapParam(nonColValues[0]) ?? '');
      return ilikeMatch(lhsVal, pattern);
    }
  }

  return true;
}

function compareValues(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() - b.getTime();
  }
  if (typeof a === 'number' && typeof b === 'number') {
    return a - b;
  }
  return String(a).localeCompare(String(b));
}

function applyOrderBy(
  contexts: Record<string, Row>[],
  orderExprs: any[]
): Record<string, Row>[] {
  if (orderExprs.length === 0) return contexts;
  return [...contexts].sort((ctxA, ctxB) => {
    for (const expr of orderExprs) {
      let col: any = expr;
      let direction: 'asc' | 'desc' = 'asc';

      if (expr && Array.isArray(expr.queryChunks)) {
        const colChunk = expr.queryChunks.find((c: any) => c?.table && c?.name);
        const str = expr.queryChunks
          .filter((c: any) => c?.constructor?.name === 'StringChunk')
          .map((c: any) => c.value?.join('') ?? '')
          .join('')
          .toLowerCase();
        if (colChunk) col = colChunk;
        if (str.includes('desc')) direction = 'desc';
      }

      const valA = readColValue(ctxA, col);
      const valB = readColValue(ctxB, col);
      const cmp = compareValues(valA, valB);
      if (cmp !== 0) {
        return direction === 'desc' ? -cmp : cmp;
      }
    }
    return 0;
  });
}

function isCountExpr(expr: unknown): boolean {
  if (!expr || typeof expr !== 'object') return false;
  const chunks = (expr as any).queryChunks;
  if (!Array.isArray(chunks)) return false;
  const text = chunks
    .filter((c: any) => c?.constructor?.name === 'StringChunk')
    .map((c: any) => c.value?.join('') ?? '')
    .join('')
    .toLowerCase();
  return text.includes('count(');
}

function cloneRow<T>(val: T): T {
  if (val === null || val === undefined) return val;
  if (val instanceof Date) return new Date(val.getTime()) as unknown as T;
  if (Array.isArray(val)) return val.map(cloneRow) as unknown as T;
  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      out[k] = cloneRow(v);
    }
    return out as T;
  }
  return val;
}

function populateDefaults(table: any, input: Row): Row {
  const tableName = getTableName(table);
  const meta = getTableMeta(table);
  const row: Row = {};
  const now = new Date();

  for (const [jsKey, colMeta] of meta.byJsKey.entries()) {
    const col = colMeta.col;
    if (input[jsKey] !== undefined) {
      row[jsKey] = cloneRow(input[jsKey]);
    } else if (col.columnType === 'PgSerial') {
      row[jsKey] = nextSerial(tableName, jsKey);
    } else if (typeof col.defaultFn === 'function') {
      row[jsKey] = col.defaultFn();
    } else if (col.hasDefault && col.default !== undefined) {
      row[jsKey] = cloneRow(col.default);
    } else if (col.columnType === 'PgTimestamp' && col.hasDefault) {
      row[jsKey] = new Date(now.getTime());
    } else {
      row[jsKey] = null;
    }
  }

  return row;
}

function findConflictingIndex(
  tableName: string,
  rows: Row[],
  candidate: Row
): number {
  const uniqueGroups = UNIQUE_KEY_MAP[tableName] ?? [['id']];
  for (let i = 0; i < rows.length; i++) {
    const existing = rows[i];
    for (const keyGroup of uniqueGroups) {
      const allDefined = keyGroup.every(
        (k) =>
          candidate[k] !== null &&
          candidate[k] !== undefined &&
          existing[k] !== null &&
          existing[k] !== undefined
      );
      if (allDefined && keyGroup.every((k) => existing[k] === candidate[k])) {
        return i;
      }
    }
  }
  return -1;
}

function cascadeDelete(tableName: string, deletedIds: unknown[]) {
  if (deletedIds.length === 0) return;
  const idSet = new Set(deletedIds);

  if (tableName === 'profiles') {
    const userQIds = getTableRows('questions')
      .filter((r) => idSet.has(r.authorId))
      .map((r) => r.id);
    const userAIds = getTableRows('answers')
      .filter((r) => idSet.has(r.authorId))
      .map((r) => r.id);
    const userColIds = getTableRows('answer_collections')
      .filter((r) => idSet.has(r.userId))
      .map((r) => r.id);

    tablesStore.set(
      'password_resets',
      getTableRows('password_resets').filter((r) => !idSet.has(r.userId))
    );
    tablesStore.set(
      'notifications',
      getTableRows('notifications').filter((r) => !idSet.has(r.userId))
    );
    tablesStore.set(
      'question_drafts',
      getTableRows('question_drafts').filter((r) => !idSet.has(r.userId))
    );
    tablesStore.set(
      'saved_questions',
      getTableRows('saved_questions').filter((r) => !idSet.has(r.userId))
    );
    tablesStore.set(
      'saved_answers',
      getTableRows('saved_answers').filter((r) => !idSet.has(r.userId))
    );
    tablesStore.set(
      'reactions',
      getTableRows('reactions').filter((r) => !idSet.has(r.userId))
    );
    tablesStore.set(
      'reports',
      getTableRows('reports').filter((r) => !idSet.has(r.reporterId))
    );
    tablesStore.set(
      'answer_collections',
      getTableRows('answer_collections').filter((r) => !idSet.has(r.userId))
    );
    cascadeDelete('answer_collections', userColIds);
    tablesStore.set(
      'answers',
      getTableRows('answers').filter((r) => !idSet.has(r.authorId))
    );
    cascadeDelete('answers', userAIds);
    tablesStore.set(
      'questions',
      getTableRows('questions').filter((r) => !idSet.has(r.authorId))
    );
    cascadeDelete('questions', userQIds);
  } else if (tableName === 'questions') {
    const aIds = getTableRows('answers')
      .filter((r) => idSet.has(r.questionId))
      .map((r) => r.id);
    tablesStore.set(
      'answers',
      getTableRows('answers').filter((r) => !idSet.has(r.questionId))
    );
    cascadeDelete('answers', aIds);
    tablesStore.set(
      'saved_questions',
      getTableRows('saved_questions').filter((r) => !idSet.has(r.questionId))
    );
    tablesStore.set(
      'one_voice_deliveries',
      getTableRows('one_voice_deliveries').filter((r) => !idSet.has(r.questionId))
    );
  } else if (tableName === 'answers') {
    tablesStore.set(
      'reactions',
      getTableRows('reactions').filter((r) => !idSet.has(r.answerId))
    );
    tablesStore.set(
      'saved_answers',
      getTableRows('saved_answers').filter((r) => !idSet.has(r.answerId))
    );
    tablesStore.set(
      'collection_answers',
      getTableRows('collection_answers').filter((r) => !idSet.has(r.answerId))
    );
  } else if (tableName === 'answer_collections') {
    tablesStore.set(
      'collection_answers',
      getTableRows('collection_answers').filter((r) => !idSet.has(r.collectionId))
    );
  }
}

function createSelectBuilder(projection?: Record<string, any>) {
  let baseTable: any = null;
  const joins: Array<{ table: any; on: unknown }> = [];
  let whereCond: unknown = null;
  let orderExprs: any[] = [];
  let limitCount: number | null = null;

  const execute = async (): Promise<any[]> => {
    if (!baseTable) return [];
    const baseName = getTableName(baseTable);
    let contexts: Record<string, Row>[] = getTableRows(baseName).map((r) => ({
      [baseName]: r,
    }));

    for (const j of joins) {
      const joinName = getTableName(j.table);
      const joinRows = getTableRows(joinName);
      const nextContexts: Record<string, Row>[] = [];
      for (const ctx of contexts) {
        for (const jr of joinRows) {
          const merged = { ...ctx, [joinName]: jr };
          if (evaluateSqlCondition(j.on, merged)) {
            nextContexts.push(merged);
          }
        }
      }
      contexts = nextContexts;
    }

    if (whereCond) {
      contexts = contexts.filter((ctx) => evaluateSqlCondition(whereCond, ctx));
    }

    if (projection) {
      const entries = Object.entries(projection);
      const hasCount = entries.some(([, expr]) => isCountExpr(expr));
      if (hasCount) {
        const resultRow: Row = {};
        for (const [key, expr] of entries) {
          if (isCountExpr(expr)) {
            resultRow[key] = contexts.length;
          } else {
            resultRow[key] = contexts[0] ? cloneRow(readColValue(contexts[0], expr)) : null;
          }
        }
        return [resultRow];
      }
    }

    if (orderExprs.length > 0) {
      contexts = applyOrderBy(contexts, orderExprs);
    }

    if (limitCount !== null) {
      contexts = contexts.slice(0, limitCount);
    }

    if (!projection) {
      return contexts.map((ctx) => cloneRow(ctx[baseName]));
    }

    return contexts.map((ctx) => {
      const out: Row = {};
      for (const [key, expr] of Object.entries(projection)) {
        out[key] = cloneRow(readColValue(ctx, expr));
      }
      return out;
    });
  };

  const builder: any = {
    from(table: any) {
      baseTable = table;
      return builder;
    },
    innerJoin(table: any, on: unknown) {
      joins.push({ table, on });
      return builder;
    },
    where(cond: unknown) {
      whereCond = cond;
      return builder;
    },
    orderBy(...exprs: any[]) {
      orderExprs = exprs;
      return builder;
    },
    limit(n: number) {
      limitCount = n;
      return builder;
    },
    then(onFulfilled: any, onRejected: any) {
      return execute().then(onFulfilled, onRejected);
    },
  };

  return builder;
}

function createInsertBuilder(table: any) {
  let valuesToInsert: Row[] = [];
  let conflictMode: 'error' | 'nothing' | 'update' = 'error';
  let conflictSet: Row | null = null;
  let wantsReturning = false;

  const execute = async (): Promise<Row[]> => {
    const tableName = getTableName(table);
    const rows = getTableRows(tableName);
    const out: Row[] = [];

    for (const rawInput of valuesToInsert) {
      const candidate = populateDefaults(table, rawInput);
      const conflictIdx = findConflictingIndex(tableName, rows, candidate);

      if (conflictIdx !== -1) {
        if (conflictMode === 'nothing') {
          continue;
        }
        if (conflictMode === 'update' && conflictSet) {
          const existing = rows[conflictIdx];
          for (const [k, v] of Object.entries(conflictSet)) {
            if (v !== undefined) {
              existing[k] = cloneRow(v);
            }
          }
          out.push(cloneRow(existing));
          continue;
        }
        const err = new Error('duplicate key value violates unique constraint') as Error & {
          code: string;
        };
        err.code = '23505';
        throw err;
      }

      rows.push(candidate);
      out.push(cloneRow(candidate));
    }

    return wantsReturning ? out : out;
  };

  const builder: any = {
    values(vals: Row | Row[]) {
      valuesToInsert = Array.isArray(vals) ? vals : [vals];
      return builder;
    },
    onConflictDoNothing() {
      conflictMode = 'nothing';
      return builder;
    },
    onConflictDoUpdate(cfg: { target?: unknown; set: Row }) {
      conflictMode = 'update';
      conflictSet = cfg.set;
      return builder;
    },
    returning() {
      wantsReturning = true;
      return builder;
    },
    then(onFulfilled: any, onRejected: any) {
      return execute().then(onFulfilled, onRejected);
    },
  };

  return builder;
}

function createUpdateBuilder(table: any) {
  let setValues: Row = {};
  let whereCond: unknown = null;

  const execute = async (): Promise<Row[]> => {
    const tableName = getTableName(table);
    const rows = getTableRows(tableName);
    const updated: Row[] = [];

    for (const row of rows) {
      if (!whereCond || evaluateSqlCondition(whereCond, { [tableName]: row })) {
        for (const [k, v] of Object.entries(setValues)) {
          if (v !== undefined) {
            row[k] = cloneRow(v);
          }
        }
        updated.push(cloneRow(row));
      }
    }

    return updated;
  };

  const builder: any = {
    set(vals: Row) {
      setValues = vals;
      return builder;
    },
    where(cond: unknown) {
      whereCond = cond;
      return builder;
    },
    returning() {
      return builder;
    },
    then(onFulfilled: any, onRejected: any) {
      return execute().then(onFulfilled, onRejected);
    },
  };

  return builder;
}

function createDeleteBuilder(table: any) {
  let whereCond: unknown = null;

  const execute = async (): Promise<Row[]> => {
    const tableName = getTableName(table);
    const rows = getTableRows(tableName);
    const kept: Row[] = [];
    const deleted: Row[] = [];

    for (const row of rows) {
      if (!whereCond || evaluateSqlCondition(whereCond, { [tableName]: row })) {
        deleted.push(cloneRow(row));
      } else {
        kept.push(row);
      }
    }

    tablesStore.set(tableName, kept);
    if (deleted.length > 0) {
      cascadeDelete(
        tableName,
        deleted.map((r) => r.id)
      );
    }

    return deleted;
  };

  const builder: any = {
    where(cond: unknown) {
      whereCond = cond;
      return builder;
    },
    returning() {
      return builder;
    },
    then(onFulfilled: any, onRejected: any) {
      return execute().then(onFulfilled, onRejected);
    },
  };

  return builder;
}

export function createMemoryDb() {
  // Ensure every table in schema is initialized
  for (const val of Object.values(schema)) {
    if (val && typeof val === 'object' && Symbol.for('drizzle:Name') in val) {
      getTableRows(getTableName(val as any));
    }
  }

  const memDb: any = {
    select(projection?: Record<string, any>) {
      return createSelectBuilder(projection);
    },
    insert(table: any) {
      return createInsertBuilder(table);
    },
    update(table: any) {
      return createUpdateBuilder(table);
    },
    delete(table: any) {
      return createDeleteBuilder(table);
    },
    async execute(_query: unknown) {
      return { rows: [] };
    },
    async transaction<T>(fn: (tx: any) => Promise<T>): Promise<T> {
      return fn(memDb);
    },
  };

  return memDb;
}
