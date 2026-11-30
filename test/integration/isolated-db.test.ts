import { afterAll, beforeAll, expect, test } from "bun:test";
import { resolve } from "node:path";
import { is } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { Pool } from "pg";
import { applySqlMigrations } from "../../src/persistence/postgres";
import * as schema from "../../src/persistence/schema";
import { dbDescribe, testDatabaseUrl } from "../helpers/db-gate";

interface ColumnRow {
  table_name: string;
  column_name: string;
  sql_type: string;
  not_null: boolean;
}

interface ForeignKeyRow {
  table_name: string;
  column_name: string;
  referenced_table: string;
  referenced_column: string;
  delete_action: string;
}

// Compare the independently applied migrations with the canonical application
// schema, including new tables and columns without a second handwritten schema.
const tableConfigs = Object.values(schema).flatMap((value) =>
  is(value, PgTable) ? [getTableConfig(value)] : [],
);
const tableNames = tableConfigs.map((table) => table.name);
let pool: Pool | undefined;

function getPool(): Pool {
  if (!pool) {
    throw new Error("The isolated database pool was not initialized");
  }
  return pool;
}

dbDescribe("isolated PostgreSQL schema", () => {
  beforeAll(async () => {
    if (!testDatabaseUrl) return;

    pool = new Pool({
      connectionString: testDatabaseUrl,
      max: 4,
      connectionTimeoutMillis: 5_000,
      idleTimeoutMillis: 30_000,
    });
    await applySqlMigrations(pool, resolve(import.meta.dir, "../../drizzle/migrations"));
  });

  afterAll(async () => {
    if (!pool) return;
    const currentPool = pool;
    pool = undefined;
    await currentPool.end();
  });

  test("applies every table column with the declared PostgreSQL type", async () => {
    const result = await getPool().query<ColumnRow>(
      `
        SELECT relation.relname AS table_name, attribute.attname AS column_name,
          format_type(attribute.atttypid, attribute.atttypmod) AS sql_type,
          attribute.attnotnull AS not_null
        FROM pg_attribute AS attribute
        JOIN pg_class AS relation ON relation.oid = attribute.attrelid
        JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
        WHERE namespace.nspname = 'public' AND relation.relname = ANY($1::text[])
          AND attribute.attnum > 0 AND NOT attribute.attisdropped
        ORDER BY relation.relname, attribute.attnum
      `,
      [tableNames],
    );
    const expectedColumnCount = tableConfigs.reduce(
      (count, table) => count + table.columns.length,
      0,
    );

    expect(result.rows).toHaveLength(expectedColumnCount);
    const actual = new Map(result.rows.map((row) => [`${row.table_name}.${row.column_name}`, row]));

    for (const table of tableConfigs) {
      for (const expected of table.columns) {
        const actualColumn = actual.get(`${table.name}.${expected.name}`);
        if (!actualColumn) {
          throw new Error(`Missing column ${table.name}.${expected.name}`);
        }
        expect(actualColumn.sql_type.replaceAll(/\s/g, "")).toBe(
          expected.getSQLType().replaceAll(/\s/g, ""),
        );
        expect(actualColumn.not_null).toBe(expected.notNull);
      }
    }
  });

  test("preserves every declared foreign key and cascades tenant/provider/account teardown", async () => {
    const result = await getPool().query<ForeignKeyRow>(
      `
        SELECT
          child.relname AS table_name,
          child_column.attname AS column_name,
          parent.relname AS referenced_table,
          parent_column.attname AS referenced_column,
          CASE fk.confdeltype
            WHEN 'a' THEN 'no action'
            WHEN 'c' THEN 'cascade'
            WHEN 'd' THEN 'set default'
            WHEN 'n' THEN 'set null'
            WHEN 'r' THEN 'restrict'
            ELSE fk.confdeltype::text
          END AS delete_action
        FROM pg_constraint AS fk
        JOIN pg_class AS child ON child.oid = fk.conrelid
        JOIN pg_namespace AS child_schema ON child_schema.oid = child.relnamespace
        JOIN LATERAL unnest(fk.conkey) WITH ORDINALITY AS child_key(attnum, position)
          ON true
        JOIN pg_attribute AS child_column
          ON child_column.attrelid = child.oid AND child_column.attnum = child_key.attnum
        JOIN pg_class AS parent ON parent.oid = fk.confrelid
        JOIN LATERAL unnest(fk.confkey) WITH ORDINALITY AS parent_key(attnum, position)
          ON parent_key.position = child_key.position
        JOIN pg_attribute AS parent_column
          ON parent_column.attrelid = parent.oid AND parent_column.attnum = parent_key.attnum
        WHERE fk.contype = 'f' AND child_schema.nspname = 'public'
          AND child.relname = ANY($1::text[])
        ORDER BY table_name, column_name, referenced_table, referenced_column
      `,
      [tableNames],
    );
    const actual = new Set(
      result.rows.map((row) => {
        return `${row.table_name}.${row.column_name}->${row.referenced_table}.${row.referenced_column}:${row.delete_action}`;
      }),
    );
    const expected = tableConfigs.flatMap((table) =>
      table.foreignKeys.flatMap((foreignKey) => {
        const reference = foreignKey.reference();
        const parent = getTableConfig(reference.foreignTable);
        return reference.columns.map((column, index) =>
          `${table.name}.${column.name}->${parent.name}.${reference.foreignColumns[index]?.name}:${foreignKey.onDelete ?? "no action"}`,
        );
      }),
    );

    expect([...actual].sort()).toEqual([...expected].sort());

    // Cascading teardown: deleting a provider removes its accounts, and
    // deleting an account removes its oauth state and health history — no
    // orphan rows survive a real tenant/provider/account deletion.
    const providerId = `isolated-provider-${crypto.randomUUID()}`;
    await getPool().query("INSERT INTO providers (id) VALUES ($1)", [providerId]);
    const accountResult = await getPool().query<{ id: string }>(
      `INSERT INTO provider_accounts (provider_id, label, credential_kind)
       VALUES ($1, $2, $3) RETURNING id`,
      [providerId, "cascade-check", "api_key"],
    );
    const accountId = accountResult.rows[0]?.id;
    await getPool().query(
      `INSERT INTO health_events (entity_kind, account_id, to_status)
       VALUES ('account', $1, 'active')`,
      [accountId],
    );

    await getPool().query("DELETE FROM providers WHERE id = $1", [providerId]);

    const remainingAccounts = await getPool().query(
      "SELECT id FROM provider_accounts WHERE id = $1",
      [accountId],
    );
    expect(remainingAccounts.rows).toHaveLength(0);
    const remainingEvents = await getPool().query(
      "SELECT id FROM health_events WHERE account_id = $1",
      [accountId],
    );
    expect(remainingEvents.rows).toHaveLength(0);
  });

  test("uses a simple telemetry key and indexed retention timestamps", async () => {
    const keyResult = await getPool().query<{ constraint_definition: string }>(
      `
        SELECT pg_get_constraintdef(pk.oid) AS constraint_definition
        FROM pg_constraint AS pk
        JOIN pg_class AS relation ON relation.oid = pk.conrelid
        JOIN pg_namespace AS relation_schema ON relation_schema.oid = relation.relnamespace
        WHERE pk.contype = 'p'
          AND relation_schema.nspname = 'public'
          AND relation.relname = 'telemetry_events'
      `,
    );
    expect(keyResult.rows).toHaveLength(1);
    expect(keyResult.rows[0]?.constraint_definition).toBe("PRIMARY KEY (id)");

    const partitionResult = await getPool().query(
      `
        SELECT 1
        FROM pg_partitioned_table AS partitioned
        JOIN pg_class AS relation ON relation.oid = partitioned.partrelid
        JOIN pg_namespace AS relation_schema ON relation_schema.oid = relation.relnamespace
        WHERE relation_schema.nspname = 'public' AND relation.relname = 'telemetry_events'
      `,
    );
    expect(partitionResult.rows).toHaveLength(0);

    const indexResult = await getPool().query<{ index_name: string }>(
      `
        SELECT index_class.relname AS index_name
        FROM pg_class AS index_class
        JOIN pg_index AS index_definition ON index_definition.indexrelid = index_class.oid
        JOIN pg_class AS table_class ON table_class.oid = index_definition.indrelid
        JOIN pg_namespace AS table_schema ON table_schema.oid = table_class.relnamespace
        WHERE table_schema.nspname = 'public'
          AND table_class.relname = 'telemetry_events'
          AND index_class.relname = 'idx_telemetry_created_at'
      `,
    );
    expect(indexResult.rows).toHaveLength(1);
  });

  test("indexes the per-key usage aggregate the public share page runs", async () => {
    // `share-usage.ts` filters `telemetry_events` by `api_key_id` and
    // aggregates over `created_at`. The composite index must exist with the
    // equality column leading, or every share render scans the largest table.
    const indexResult = await getPool().query<{ index_definition: string }>(
      `
        SELECT pg_get_indexdef(index_definition.indexrelid) AS index_definition
        FROM pg_class AS index_class
        JOIN pg_index AS index_definition ON index_definition.indexrelid = index_class.oid
        JOIN pg_class AS table_class ON table_class.oid = index_definition.indrelid
        JOIN pg_namespace AS table_schema ON table_schema.oid = table_class.relnamespace
        WHERE table_schema.nspname = 'public'
          AND table_class.relname = 'telemetry_events'
          AND index_class.relname = 'telemetry_events_api_key_created_idx'
      `,
    );
    expect(indexResult.rows).toHaveLength(1);
    expect(indexResult.rows[0]?.index_definition).toContain("api_key_id");
    expect(indexResult.rows[0]?.index_definition).toContain("created_at");
  });

  test("indexes payload expiry and request correlation for TTL cleanup", async () => {
    const indexResult = await getPool().query<{ index_name: string }>(
      `
        SELECT index_class.relname AS index_name
        FROM pg_class AS index_class
        JOIN pg_index AS index_definition ON index_definition.indexrelid = index_class.oid
        JOIN pg_class AS table_class ON table_class.oid = index_definition.indrelid
        JOIN pg_namespace AS table_schema ON table_schema.oid = table_class.relnamespace
        WHERE table_schema.nspname = 'public'
          AND table_class.relname = 'telemetry_payloads'
          AND index_class.relname IN (
            'telemetry_payloads_expires_idx',
            'telemetry_payloads_request_id_idx',
            'telemetry_payloads_tenant_request_idx'
          )
      `,
    );
    expect(indexResult.rows.map((row) => row.index_name).sort()).toEqual([
      "telemetry_payloads_expires_idx",
      "telemetry_payloads_request_id_idx",
      "telemetry_payloads_tenant_request_idx",
    ]);
  });
});
