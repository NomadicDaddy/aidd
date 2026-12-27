---
title: 'Database Design and Migration Audit Framework'
last_updated: '2026-12-26'
version: '2.3'
category: 'Core Architecture'
priority: 'High'
estimated_time: '30-60 min'
frequency: 'Quarterly'
lifecycle: 'pre-release'
---

# Database Design and Migration Audit Framework

> **Severity Reference**: See [SEVERITY_CLASSIFICATION.md](./SEVERITY_CLASSIFICATION.md) for issue prioritization.
> **Methodology gate**: See [AUDIT_METHODOLOGY.md](./AUDIT_METHODOLOGY.md): read the enforcing implementation (cite file:line), falsify every "by design"/"N/A" rationale, never score from a green gate.

## Executive Summary

**Critical Database Standards**

- **Schema Evolution**: Migrations that keep the data the target has promised to keep, with a tested way back
- **Data Integrity**: Integrity and foreign-key checks before and after migrations and schema changes
- **Performance Impact**: Lock time and duration of a migration on the target's real data volume
- **Version Control**: A migration ledger that is the only record of which schema a database has
- **Database Location**: Database files ONLY in `data/` at project root (NEVER `backend/data/`)

**Essential Migration Patterns**

- **Incremental Changes**: Small, atomic migrations over large schema overhauls
- **Backward Compatibility**: Only where a released target needs it; see [Release State Decides the Migration Rules](#release-state-decides-the-migration-rules)
- **Data Validation**: Integrity checks before and after migrations
- **Recovery**: A verified pre-migration snapshot, an inverse migration or a forward fix that has been tried
- **Performance Monitoring**: Track migration impact on system performance where the data volume calls for it

**Schema Design Standards**

- **ORM**: Drizzle ORM with `sqliteTable()` or `pgTable()` definitions
- **Naming**: snake_case columns in database, camelCase in Drizzle schema
- **Tables**: Plural snake_case (users, audit_logs, workspace_members)
- **Indexes**: `idx_{table}_{columns}` format
- **Foreign Keys**: `fk_{table}_{column}_{target}` format, declared via `foreignKey({...}).onDelete(...)` in the constraints array (never inline `.references()`)
- **Migration Safety**: No loss of data the target has promised to keep

**Data Safety Requirements**

- **Backup Procedures**: For production/multi-user deployments, ensure a pre-migration snapshot exists and that restoring it has been tried. Formal backup/recovery-window procedures are N/A for single-user local tools. Copying the `.db` file of a running WAL database is not a backup: committed rows still in the `-wal` file are missing. Use `VACUUM INTO`, SQLite's backup API, or a copy taken with every connection closed ([sqlite.org](https://www.sqlite.org/howtocorrupt.html)).
- **Validation Checks**: Data integrity validation throughout migration process
- **Testing Protocols**: Testing in development before production deployment
- **Monitoring**: Real-time monitoring during migration execution (scaling guidance; N/A for small single-team apps)

## Table of Contents

### Setup

1. [Pre-Audit Setup](#pre-audit-setup)

### Critical Migration Standards

2. [Database Location Rules](#database-location-rules)
3. [Migration Safety Procedures](#migration-safety-procedures)
4. [Schema Versioning and Compatibility](#schema-versioning-and-compatibility)
5. [Data Integrity Validation](#data-integrity-validation)
6. [Performance Impact Assessment](#performance-impact-assessment)

### Best Practices

7. [Schema Design Patterns](#schema-design-patterns)
8. [Migration Planning and Execution](#migration-planning-and-execution)
9. [Rollback Strategies](#rollback-strategies)

### spernakit-web Variant

10. [Worker / Single-Writer Concurrency Model](#worker--single-writer-concurrency-model)
11. [Hand-Written SQL Migration Registry Integrity](#hand-written-sql-migration-registry-integrity)

### Common Anti-Patterns

12. [Migration Anti-Patterns to Avoid](#migration-anti-patterns-to-avoid)

### Spernakit Reference

13. [Spernakit Applicability](#spernakit-applicability)
14. [Audit Checklist](#audit-checklist)
15. [Success Criteria](#success-criteria)
16. [Feature.json Generation](#featurejson-generation)
17. [Report Template](#report-template)
18. [Deliverables](#deliverables)

## Pre-Audit Setup

### Detection: Which Migration Profile?

Before auditing, determine which Spernakit database profile the target uses. The two profiles have materially different migration tooling; applying the wrong profile's rules produces false findings.

```bash
# 1. Locate the database file (must be data/ at root, never backend/data/)
ls data/*.db

# 2. Does the full-stack dual-dialect config key exist?
grep -r "config.database.dialect" backend/src config/ 2>/dev/null

# 3. Does the drizzle-kit auto-migration runner exist? (full-stack profile)
ls backend/src/db/autoMigrate.ts backend/src/db/autoSeed.ts 2>/dev/null

# 4. Does the hand-written SQL migration registry exist? (spernakit-web variant)
ls backend/src/db/migrations/registry.ts backend/src/db/migrate.ts 2>/dev/null
ls backend/src/db/migrations/*.sql 2>/dev/null
```

- **Full-stack Spernakit profile**: `config.database.dialect` present, `autoMigrate.ts` / `autoSeed.ts` present, `db:generate` / `db:migrate` script suite available, migrations in `backend/drizzle/`. SQLite is the only runtime dialect: `initializeDatabase()` in `backend/src/db/index.ts` refuses `postgres`, and `backend/src/db/schema-pg/` is a source mirror. Read that function in the target, since a derived application may have finished the port.
- **spernakit-web variant** (e.g., aidd itself): no `config.database.dialect`, no `autoMigrate.ts` / `autoSeed.ts`, no `db:*` script suite; instead hand-written `db/migrations/*.sql` + `db/migrations/registry.ts` applied by a custom `db/migrate.ts` runner against a `schema_migrations` ledger, with SQLite running in a Bun worker (single-writer model).

## Database Location Rules

### CRITICAL: data/ Directory Rule

**Database files MUST reside in `data/` at the project root. NEVER in `backend/data/`.**

```
project-root/
├── data/                    # ✅ CORRECT: Database files here
│   ├── myapp.db             # SQLite database
│   └── myapp.db-wal         # SQLite WAL file
├── backend/
│   ├── src/
│   │   └── db/
│   │       └── schema/      # ✅ Schema definitions (code, not data)
│   └── data/                # ❌ NEVER: No database files here
└── config/
    └── myapp.json           # Database URL: "file:./data/myapp.db"
```

**Config reference**: The `config.database.url` setting must point to `data/` at root:

```json
{
	"database": {
		"allowDbPush": false,
		"url": "file:./data/myapp.db"
	}
}
```

> `dialect` is a **full-stack Spernakit profile** key only; the spernakit-web variant has no `config.database.dialect` block. The config schema accepts `sqlite` and `postgres`, but the template refuses to start on `postgres`.

## Migration Safety Procedures

### Release State Decides the Migration Rules

Establish first whether anyone holds data the target must keep, from its version, project profile and own rules. The two cases have opposite rules:

- **Not released, or development data only**: the schema and the code that uses it change together. Resetting development data is an accepted answer. Do not ask for transition periods, dual reads, archived columns, backfills or rollback scripts; where the target's rules forbid compatibility layers, one that exists is the finding.
- **Released, or holding data someone relies on**: existing rows survive the change, a destructive step comes after a verified snapshot or an archive, and the way back has been tried. Old and new schema need to work side by side only if old and new code really run against the same database at once (rolling deployment, several instances). A single instance that migrates at startup does not need it.

A finding about a missing transition, archive or rollback must name the data or the running old code it would protect.

### CRITICAL: Pre-Migration Safety Checklist

> **Variant note (spernakit-web / worker single-writer)**: All writes at run time are serialized through the worker/command layer; a data fix that runs outside a migration MUST be a DB worker command in `db/commands.ts`. See [Worker / Single-Writer Concurrency Model](#worker--single-writer-concurrency-model).

- [ ] The change is a migration file applied by the target's runner, not a function called by hand
- [ ] Each migration and its ledger row commit in one transaction. SQLite and PostgreSQL both roll back DDL, so a failure must leave neither
- [ ] Data changes are set-based SQL in the migration where the volume allows it
- [ ] Existing rows are checked against every new constraint before it is added
- [ ] Foreign keys are handled correctly around a SQLite table rebuild (below)

```sql
-- ✅ CORRECT: the data fix and the constraint that depends on it are one migration.
-- Two rows that differ only in letter case make the UNIQUE index fail, and everything rolls back.
UPDATE users SET email = lower(trim(email)) WHERE email <> lower(trim(email));
--> statement-breakpoint
CREATE UNIQUE INDEX idx_users_email ON users (email);
```

**Foreign keys around a table rebuild (SQLite)**: with enforcement on, `DROP TABLE` first deletes the rows, so `ON DELETE CASCADE` empties the child tables. `PRAGMA foreign_keys` has no effect inside a transaction and reports no error ([sqlite.org](https://www.sqlite.org/foreignkeys.html)). The runner must therefore turn enforcement off before `BEGIN`, run `PRAGMA foreign_key_check` before `COMMIT`, and turn it on again on success and on failure. Check the inverse (rollback) runner for the same three steps. Drizzle's own SQLite `migrate()` opens one transaction around all pending files, so the `PRAGMA foreign_keys=OFF` that drizzle-kit writes into a rebuild does nothing there unless the caller turned enforcement off first.

### Rollback Procedures

A released target needs a tested way back for every migration that can lose data. Any one of these is enough:

- **Snapshot restore**: a consistent snapshot taken before the first schema change, restored together with the application version that wrote it. It also undoes everything written since, so say so in the runbook.
- **Inverse migration**: SQL that restores the old schema and the old values. An inverse that recreates a dropped column empty is not a rollback.
- **Forward fix**: enough for additive changes, where nothing was lost.

Do not flag a missing down-migration by itself. The full-stack profile reads optional inverse files from `backend/drizzle/rollbacks/{tag}.rollback.sql` through `bun run db:migrate --rollback <tag> --force`; an absent folder means that recovery relies on snapshots, so audit those.

**Snapshot and restore proof**: confirm in code or records that

- the snapshot is made with `VACUUM INTO` or an equivalent, and no migration runs if it fails
- a copy from before the upgrade survives it, since faults often show up later. Spernakit's startup deletes its own `.pre-migrate.bak` after success, so look for the regular or a hand-made backup
- a restore closes every connection to the database first, removes the `-wal` and `-shm` files, and then replaces the file. An automatic restore that runs while the application's own connection is open fails on Windows, and on Linux can mix old and new content
- a refused start stays refused: a restore that failed must not leave a ledger that lets the next start continue on the bad schema
- the restored copy was opened, passed the integrity checks and holds the expected rows. A completed backup job proves none of this

## Schema Versioning and Compatibility

### Version Management Strategy

Spernakit ships **two distinct migration profiles**. Detect which one applies (see [Pre-Audit Setup](#pre-audit-setup)) before auditing; they share no tooling.

**Profile A - Full-stack Spernakit (drizzle-kit)**:

- **Development**: Use `bun run db:generate` to generate migration SQL from schema changes
- **Production**: Use transaction-wrapped migrations via `bun run db:migrate`
- **SQLite auto-migration**: SQLite databases auto-apply pending migrations on startup (`autoMigrate.ts`, implemented in `db/migrate/`)
- **Auto-seed**: Empty databases auto-seed when the users table is empty (`autoSeed.ts`)
- **Files and ledger**: `backend/drizzle/{timestamp}_{name}.sql`, ordered by `meta/_journal.json` and recorded in `__drizzle_migrations`. Names carry a timestamp, not a running number. Both runners refuse a `.sql` file that is missing from the journal and a ledger hash that matches no journal tag, and both warn when an applied file has changed since
- **One runner per database**: these runners store a hash of the tag; `drizzle-kit migrate` stores a hash of the file, so mixing them stops the next start

```bash
# Migration workflow commands (full-stack profile)
bun run db:generate          # Generate migration SQL from schema changes
bun run db:migrate           # Apply pending migrations (transaction-wrapped)
bun run db:migrate:status    # Show migration status
bun run db:migrate:baseline  # Mark all pending migrations as applied without running them (existing dbs that already match)
```

**Profile B - spernakit-web variant (hand-written SQL registry)**:

- Schema IS still defined with Drizzle (`sqliteTable()` in `db/schema/*`), but migrations are **NOT** generated by drizzle-kit.
- Migrations are **hand-written SQL files** in `db/migrations/*.sql`, registered in `db/migrations/registry.ts`, and applied by a custom runner `db/migrate.ts` against a custom `schema_migrations(version, applied_at)` ledger.
- There is **NO** `db:generate` / `db:migrate` / `db:migrate:status` / `db:migrate:baseline` / `db:push` / `db:seed` script suite, **NO** `config.database.dialect`, and **NO** `autoMigrate.ts` / `autoSeed.ts`.
- Auditing a Profile B app against Profile A's commands yields false "missing migration tooling" findings; do not flag the absence of `db:*` scripts here. See [Hand-Written SQL Migration Registry Integrity](#hand-written-sql-migration-registry-integrity).

**Any other target that calls Drizzle's `migrate()`**: it reads only the newest ledger row and applies files whose journal `when` is later. A migration merged from another branch with an earlier `when` is skipped without a message. Compare the number of journal entries with the number of ledger rows.

### Schema Version Tracking

The migration ledger is the only record of the schema version. Flag columns such as `migrated`, `migration_version` or `schema_version` on business tables, and a version kept in a settings row beside the ledger: they are a second authority that can disagree with it. An applied migration is never edited; a correction is a new file.

Startup or readiness checks that accept a database must compare the ledger with the shipped migrations, or the physical schema with the declared one. Checking that a few tables exist accepts an incomplete upgrade.

## Data Integrity Validation

### Validation Procedures

**Pre-Migration Validation**:

```typescript
import type { Database } from 'bun:sqlite';

// Run before the migration, and again after it before COMMIT.
function findIntegrityProblems(sqlite: Database): string[] {
	const problems: string[] = [];

	const integrity = sqlite.query<{ integrity_check: string }, []>('PRAGMA integrity_check').all();
	for (const row of integrity) {
		if (row.integrity_check !== 'ok') problems.push(row.integrity_check);
	}

	// integrity_check does not report foreign-key violations; this is a separate check.
	const orphans = sqlite.query('PRAGMA foreign_key_check').all();
	if (orphans.length > 0) problems.push(`${orphans.length} foreign key violation(s)`);

	return problems;
}
```

Before a migration that adds a UNIQUE, CHECK or NOT NULL constraint, also count the rows that would break it, for example `SELECT email, COUNT(*) FROM users GROUP BY email HAVING COUNT(*) > 1`. `PRAGMA quick_check` skips UNIQUE and index consistency, so it does not replace `integrity_check` here.

**Backfills**: a migration that adds a computed or cached column must fill it for existing rows in the same change, and the test needs a populated database from the previous version. A fresh database never shows the gap.

## Performance Impact Assessment

> **Scope note**: Sampled migration-timing instrumentation and time-windowed performance monitoring are **scaling guidance** for large/multi-user deployments. They are **N/A for small single-team apps**, where the migration workload is too small for timing instrumentation to surface a real defect — this audit has never produced a performance finding against such a target. Treat the associated checklist items as optional, not required, for self-hosted single-user tools.

### Migration Performance Monitoring

Read the duration the runner reports, or time the migration on a copy with a realistic row count. Do not estimate from a sample loop. Check hot queries with `EXPLAIN QUERY PLAN` (SQLite) or `EXPLAIN` (PostgreSQL) before and after an index change.

### Performance Optimization Strategies

1. **Set-Based Statements**: One `UPDATE ... WHERE` in the migration is faster and safer than reading rows into the application
2. **Batch Processing**: For tables large enough that one statement would hold the write lock too long, commit in batches and make each batch safe to repeat. Choose the batch size by measurement
3. **Index Optimization**: Ensure proper indexes for migration queries
4. **One Writer**: SQLite has a single writer, so parallel migration functions only wait for each other
5. **PostgreSQL Locks**: On large live tables add a CHECK or foreign key as `NOT VALID` and run `VALIDATE CONSTRAINT` in a later transaction. `CREATE INDEX CONCURRENTLY` cannot run in a transaction block, so a runner that wraps every file in one needs an exception for it

## Schema Design Patterns

### Schema Design Best Practices

```typescript
// ✅ CORRECT: Well-designed Drizzle schema
import { foreignKey, index, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

const users = sqliteTable(
	'users',
	{
		id: text('id').primaryKey(),
		// Core fields
		avatar: text('avatar'),
		createdAt: integer('created_at', { mode: 'timestamp' })
			.notNull()
			.$defaultFn(() => new Date()),
		displayName: text('display_name'),
		email: text('email').notNull().unique(), // Creates its own index: no second one on email
		preferences: text('preferences', { mode: 'json' }),
		// Soft delete fields (core entities)
		deletedAt: integer('deleted_at', { mode: 'timestamp' }),
		deletedBy: text('deleted_by'),
		isDeleted: integer('is_deleted', { mode: 'boolean' }).notNull().default(false),
	},
	(table) => [index('idx_users_created_at').on(table.createdAt)],
);

// Separate table for complex relationships
const userProfiles = sqliteTable(
	'user_profiles',
	{
		id: text('id').primaryKey(),
		bio: text('bio'),
		location: text('location'),
		updatedAt: integer('updated_at', { mode: 'timestamp' })
			.notNull()
			.$defaultFn(() => new Date()),
		userId: text('user_id').notNull().unique(),
		website: text('website'),
	},
	(table) => [
		// ✅ CORRECT: named, column-qualified FK via foreignKey({...}) — never inline .references()
		foreignKey({
			columns: [table.userId],
			foreignColumns: [users.id],
			name: 'fk_user_profiles_user_id_users',
		}).onDelete('cascade'),
	],
);
```

### Relationship Query Patterns

```typescript
import { eq } from 'drizzle-orm';

// ✅ CORRECT: Efficient relationship query with Drizzle
function getUserWithProfile(userId: string) {
	const result = db
		.select({
			profile: {
				bio: userProfiles.bio,
				location: userProfiles.location,
			},
			user: {
				displayName: users.displayName,
				email: users.email,
				id: users.id,
			},
		})
		.from(users)
		.leftJoin(userProfiles, eq(users.id, userProfiles.userId))
		.where(eq(users.id, userId))
		.get();

	// With no matching row, Drizzle returns `profile: null`, not an object of nulls:
	// reading `result.profile.bio` unguarded throws.
	return result ?? null;
}
```

### Database Naming Conventions

| Element      | Convention                             | Example                                    |
| ------------ | -------------------------------------- | ------------------------------------------ |
| Column names | snake_case in DB, camelCase in Drizzle | `created_at` / `createdAt`                 |
| Table names  | Plural snake_case                      | `users`, `audit_logs`, `workspace_members` |
| Indexes      | `idx_{table}_{columns}`                | `idx_users_email`                          |
| Foreign keys | `fk_{table}_{column}_{target}`         | `fk_audit_logs_user_id_users`              |

> Foreign keys MUST be declared via `foreignKey({ columns, foreignColumns, name }).onDelete(...)` in the constraints array, never inline `.references()` (which produces anonymous constraints). The column-qualified name disambiguates multiple FKs pointing at the same target (e.g., `created_by`, `updated_by`, `deleted_by` all referencing `users`).

### Connection Settings and Transactions

**SQLite connection settings** apply to one connection. Check them at every place that opens the database (application, migration runner, scripts, read-only clients):

- `PRAGMA foreign_keys = ON`: off by default. Without it, declared foreign keys and their `ON DELETE` actions do nothing
- `PRAGMA busy_timeout`: `bun:sqlite` starts at 0, so a second writer fails at once with `SQLITE_BUSY`
- `PRAGMA journal_mode = WAL`: stored in the file. A transaction that reads first and then writes can still fail with `SQLITE_BUSY_SNAPSHOT`, which the timeout does not cover; open it as `{ behavior: 'immediate' }`

**Transaction callbacks on `bun:sqlite` must be synchronous**, with Drizzle as well. The driver commits when the callback returns, and an `async` callback returns at its first `await`: everything after it runs outside the transaction and an error there rolls nothing back ([bun.sh](https://bun.sh/docs/runtime/sqlite)). PostgreSQL drivers are the opposite: their callbacks are async, and every query in them must be awaited on `tx`.

```typescript
// ❌ BAD: hash() awaits, so the insert is not in the transaction
await db.transaction(async (tx) => {
	const passwordHash = await hash(password);
	tx.insert(users).values({ email, passwordHash }).run();
});

// ✅ GOOD: do the awaited work first
const passwordHash = await hash(password);
db.transaction((tx) => {
	tx.insert(users).values({ email, passwordHash }).run();
});
```

Search for `transaction(async` in every SQLite target.

### CHECK Constraints (Standard)

CHECK constraints are a first-class data-integrity standard, not an optional nicety. Enforce domain invariants at the database layer so invalid rows cannot exist regardless of which code path writes them.

- **Status / enum columns**: constrain to the allowed set (e.g., `CHECK (status IN ('pending','running','completed','failed'))`).
- **JSON-validity guards**: for columns that always hold JSON, guard with `CHECK (json_valid(value))` so malformed JSON cannot be persisted. A key-value `settings.value` column that also stores plain or encrypted text must not get this check. PostgreSQL's `json`/`jsonb` types already refuse malformed JSON.
- **Numeric / ordinal bounds**: constrain ordinals and counters where a negative or zero value is meaningless (e.g., `CHECK (display_order >= 0)`).

```typescript
import { check, integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

const runs = sqliteTable(
	'runs',
	{
		id: text('id').primaryKey(),
		status: text('status').notNull(),
		settings: text('settings', { mode: 'json' }),
	},
	(table) => [
		check(
			'chk_runs_status',
			sql`${table.status} IN ('pending','running','completed','failed')`,
		),
		// NULL passes: a CHECK fails only when its result is false
		check('chk_runs_settings_json', sql`json_valid(${table.settings})`),
	],
);
```

> Flag status/enum columns, and columns that always hold JSON, that lack a backing CHECK constraint. Constraint names follow the target's own convention: `chk_{table}_{column}` in the full-stack profile, where `check:schema-parity` requires it for enum columns, and `ck_{table}_{column}` in the spernakit-web variant.

> **Cross-reference**: [SCHEMA_CONSTRAINTS.md](./SCHEMA_CONSTRAINTS.md) also covers value-domain CHECK constraints (enum-like text columns and `json_valid()` guards) under its constraint-correctness scope. The two audits overlap intentionally here; no scope move.

## Migration Planning and Execution

### Migration Execution Checklist

**Phase 1: Planning (Required)**

- [ ] Establish the target's release state and which data must survive
- [ ] Design the target schema; keep the old one working only where old code still runs against it
- [ ] Decide the way back: snapshot restore, inverse migration or forward fix
- [ ] Estimate migration time and resource requirements (scaling concern; optional for small single-team apps)
- [ ] Plan maintenance window if needed (production/multi-user only)
- [ ] Verify database is in `data/` at project root (not `backend/data/`)

**Phase 2: Testing (Required)**

- [ ] Test the migration on a populated database at the previous version, not only on an empty one
- [ ] Validate data integrity after migration
- [ ] Test the way back
- [ ] Performance test with production-sized datasets (scaling concern)
- [ ] Test application functionality with new schema

**Phase 3: Execution (Required)**

- [ ] Create a consistent pre-migration snapshot (required for production/multi-user; N/A for single-user local tools)
- [ ] Execute pre-migration validation
- [ ] Run the migration through the target's runner
- [ ] Validate data integrity post-migration
- [ ] Deploy the application code that matches the schema in the same change

**Phase 4: Monitoring (Released Targets)**

- [ ] Track errors and performance after the migration
- [ ] Verify all features work with new schema
- [ ] Remove old schema fields that were kept for a transition

## Rollback Strategies

### Rollback Decision Matrix

> **Scope note**: The time-windowed matrix below (`<5 minutes`, maintenance windows) is **enterprise-scale guidance** — the windows only bind where a rollback's duration is itself an outage. For small single-team apps that constraint does not apply, and this audit has never produced a rollback-timing finding against one. Treat the time windows as illustrative, not enforced.

| Scenario                    | Rollback Strategy                   | Risk Level | Time Window |
| --------------------------- | ----------------------------------- | ---------- | ----------- |
| **Data Corruption**         | Immediate rollback + restore backup | CRITICAL   | <5 minutes  |
| **Performance Degradation** | Gradual rollback with monitoring    | HIGH       | <30 minutes |
| **Feature Regression**      | Rollback + hotfix deployment        | MEDIUM     | <2 hours    |
| **Minor Issues**            | Forward fix or scheduled rollback   | LOW        | <24 hours   |

### Emergency Rollback Procedures

1. Stop the application, so that nothing writes to the database and no connection stays open.
2. Copy the current files (`.db`, `-wal`, `-shm`) aside. They hold everything written since the migration.
3. Put the snapshot in place and remove the old `-wal` and `-shm` files.
4. Start the application version that matches the snapshot. A newer version would apply the migration again.
5. Run `PRAGMA integrity_check` and `PRAGMA foreign_key_check`, and look at known rows.

Relabeling rows with an older version number is not a rollback: the data stays migrated.

## Worker / Single-Writer Concurrency Model

> **Applies to**: spernakit-web variant (SQLite in a Bun worker). Skip for the full-stack profile.

In the spernakit-web variant, SQLite runs inside a Bun worker behind a writer lock (`db/worker/`, `db/writerLock.ts`, `db/retry.ts`). This single-writer serialization is the dominant correctness concern for the variant. Audit the following:

- [ ] **All writes serialized through the worker/command layer**: every mutation is a command defined in `db/commands.ts`; no direct writes from request handlers.
- [ ] **No `db.transaction()` in request handlers**: ad-hoc transactions in request context are banned; transactions are expressed as queued worker commands with synchronous callbacks.
- [ ] **Busy-timeout + retry on `SQLITE_BUSY`**: the worker sets a busy timeout and retries on contention (`db/retry.ts`) rather than failing the request.
- [ ] **WAL checkpoint behavior**: WAL mode is enabled and checkpointing is bounded so the `-wal` file does not grow unbounded.
- [ ] **No second writer connection**: only the worker holds a writable handle; request-side connections are read-only or routed through the worker. A second backend process on the same file must be refused.

## Hand-Written SQL Migration Registry Integrity

> **Applies to**: spernakit-web variant (`db/migrations/registry.ts`). Skip for the full-stack profile.

The variant's migration model is a hand-written, append-only SQL registry applied by a custom runner. Audit the following:

- [ ] **Append-only, monotonic versions**: migration version strings are ordered and never reused or reordered; new migrations append only.
- [ ] **Static `{ type: 'text' }` imports**: `.sql` files are imported in `registry.ts` with `{ type: 'text' }` so Bun embeds their contents as strings. Dynamic `readFileSync` silently breaks compiled binaries and MUST be flagged.
- [ ] **`schema_migrations` ledger present**: a `schema_migrations(version, applied_at)` table tracks applied migrations; the runner consults it for idempotency.
- [ ] **FK-disable/restore correctness around rebuilds**: enforcement goes OFF before `BEGIN` and is restored in a `finally`; verify the toggle is balanced and scoped.
- [ ] **Integrity re-check before the ledger row**: the runner checks for foreign-key violations inside each migration's transaction, before it records the version, so a rebuild that leaves dangling references rolls back (e.g., `assertMigrationLeftNoOrphans`), and again after the last one (`assertNoForeignKeyViolations`).

## Migration Anti-Patterns to Avoid

### NEVER DO: Destructive Migrations

In a released target:

```sql
-- ❌ BAD: the only copy of the values is gone, and nothing was kept
ALTER TABLE users DROP COLUMN phone;

-- ✅ GOOD: archive what is still needed in the same migration, after a verified snapshot
INSERT INTO archived_user_phones (user_id, phone, archived_at)
SELECT id, phone, unixepoch() FROM users WHERE phone IS NOT NULL;
--> statement-breakpoint
ALTER TABLE users DROP COLUMN phone;
```

Dropping a column whose data nobody needs, or any column before the first release, is not a finding.

### NEVER DO: Row-by-Row Migrations in Application Code

```typescript
// ❌ BAD: loads the whole table and commits each row alone. A crash leaves half the rows changed
const allUsers = await db.select().from(users);
for (const user of allUsers) {
	await db.update(users).set({ email: user.email.toLowerCase() }).where(eq(users.id, user.id));
}
```

```sql
-- ✅ GOOD: one statement in a migration file, all or nothing
UPDATE users SET email = lower(email) WHERE email <> lower(email);
```

### NEVER DO: Database in Wrong Location

```typescript
import { resolve } from 'node:path';
import { Database } from 'bun:sqlite';
import { drizzle } from 'drizzle-orm/bun-sqlite';

// ❌ BAD: Database in backend/data/
const wrong = drizzle(new Database('backend/data/myapp.db'));

// ✅ GOOD: Database in data/ at project root, resolved from the root and not from the
// working directory. A relative path creates a second, empty database elsewhere.
const db = drizzle(new Database(resolve(projectRoot, 'data/myapp.db')));
// Or via config: config.database.url = "file:./data/myapp.db"
```

## Spernakit Applicability

> Spernakit has two database profiles. The SQLite/dual-dialect notes below describe the **full-stack Spernakit profile**. The **spernakit-web variant** (e.g., aidd itself) diverges materially; see its dedicated subsection. Detect the profile via [Pre-Audit Setup](#pre-audit-setup) before applying any rule.

### Full-Stack Profile: SQLite-Specific Considerations

- **Auto-migration**: SQLite databases auto-apply pending migrations on startup via `autoMigrate.ts`
- **Auto-seed**: Empty databases auto-seed when the users table is empty via `autoSeed.ts`
- **WAL mode**: SQLite uses WAL (Write-Ahead Logging) for better concurrent read performance
- **Manual operations**: `bun run db:migrate` and `bun run --cwd backend db:seed` are for running the steps by hand; startup does both on its own
- **Restore**: a restore replaces the database under a running process. Check that caches, scheduler overrides and sessions loaded from the old database are cleared

### Spernakit-Web Variant

The spernakit-web variant (project type `[typescript+spernakit-web]`, e.g., aidd) keeps Drizzle for schema definition but diverges from the full-stack profile in every other database respect:

- **Schema**: defined with Drizzle (`sqliteTable()` in `db/schema/*`); ORM stance unchanged.
- **Migrations**: hand-written SQL files in `db/migrations/*.sql`, registered in `db/migrations/registry.ts`, applied by a custom `db/migrate.ts` runner against a `schema_migrations(version, applied_at)` ledger. NOT generated by drizzle-kit.
- **No `db:*` script suite**: no `db:generate` / `db:migrate` / `db:migrate:status` / `db:migrate:baseline` / `db:push` / `db:seed`.
- **No dual-dialect**: no `config.database.dialect`; SQLite only.
- **No auto-migration/auto-seed runners**: no `autoMigrate.ts` / `autoSeed.ts`.
- **Worker single-writer model**: SQLite runs in a Bun worker; transactions MUST be commands in `db/commands.ts`, never `db.transaction()` from request context. See [Worker / Single-Writer Concurrency Model](#worker--single-writer-concurrency-model) and [Hand-Written SQL Migration Registry Integrity](#hand-written-sql-migration-registry-integrity).
- **Database location**: confirmed at `data/aidd-panel.db` (root `data/`), consistent with the location rule.

Do NOT flag a spernakit-web app for "missing migration tooling," "missing `autoMigrate.ts`," or "missing `config.database.dialect`"; those belong only to the full-stack profile.

### PostgreSQL Mirror (Full-Stack Profile)

The template keeps a PostgreSQL copy of the schema but runs on SQLite only:

- `sqliteTable()` in `db/schema/` is the running schema; `pgTable()` in `db/schema-pg/` mirrors it, and `check:schema-parity` compares the sources
- Startup and `db:migrate` both refuse `postgres`, and the template ships no PostgreSQL migrations. Do not flag their absence, and do not credit PostgreSQL support from the config key or the mirror
- In a target that has finished the port, audit its PostgreSQL migrations and test them against a real server

### Drizzle vs Prisma

Spernakit uses **Drizzle ORM** (NOT Prisma) because:

- No client codegen step: a schema change shows up in the types at once. The database still needs its migration
- Direct SQL access when needed via `sql` tagged template
- Type-safe queries without a generated client
- Better SQLite support and lighter runtime

## Audit Checklist

### Critical Checks

- [ ] Database files are in `data/` at project root (NEVER `backend/data/`)
- [ ] No destructive migration of kept data without a verified snapshot or archive
- [ ] The way back for a destructive migration has been tried (released targets)
- [ ] Integrity and foreign-key checks pass before and after migration
- [ ] No data corruption or loss during migration
- [ ] Foreign keys are off before `BEGIN` for a SQLite table rebuild and checked before `COMMIT`
- [ ] Schema uses the target's declared ORM patterns (Drizzle, not Prisma, for Spernakit)

### High Priority Checks

- [ ] Schema and code change together; compatibility layers only where old code still runs against the database
- [ ] `PRAGMA foreign_keys = ON` and a busy timeout on every SQLite connection that writes
- [ ] No `async` callback passed to a `bun:sqlite` or Drizzle SQLite transaction
- [ ] The restore has been tried: connections closed, side files removed, restored copy checked
- [ ] Database naming conventions followed (snake_case columns, plural tables)
- [ ] Foreign keys named `fk_{table}_{column}_{target}` and declared via `foreignKey({...})` (never inline `.references()`)
- [ ] Status/enum columns and columns that always hold JSON backed by CHECK constraints
- [ ] Every SQLite table rebuild (`__new_<table>` or `<table>__new`) copies only columns the old table had, keeps column order where it copies with `SELECT *`, and was tested at head-minus-one with seeded rows; see [SCHEMA_CONSTRAINTS.md, Table Rebuild Copy Safety](./SCHEMA_CONSTRAINTS.md#table-rebuild-copy-safety). Applies to both profiles

### spernakit-web Variant Checks (when applicable)

- [ ] All writes serialized through the worker/command layer (no `db.transaction()` in request handlers)
- [ ] Busy-timeout + retry on `SQLITE_BUSY` present
- [ ] Migration registry is append-only with monotonic versions and static `{ type: 'text' }` imports
- [ ] `schema_migrations` ledger present; integrity re-checked after apply
- [ ] No false flags for missing `db:*` scripts / `autoMigrate.ts` / `config.database.dialect`

### Medium Priority Checks

- [ ] Migration tested on a populated database at the previous version, backfills included
- [ ] The migration ledger is the only schema version; no applied migration edited
- [ ] No unbounded row-by-row migration loop in application code

### Low Priority Checks

- [ ] Migration durations recorded (scaling concern; optional for small single-team apps)
- [ ] Columns kept for a transition have a removal date

## Success Criteria

### Quality Gates

1. **Pre-Migration**: All validation checks pass
2. **During Migration**: Each migration commits together with its ledger row or not at all
3. **Post-Migration**: Data integrity validation passes
4. **Application Testing**: All features work with new schema
5. **Performance Validation**: No significant performance regression

## Feature.json Generation

### Output Format

For each finding requiring code changes, generate a feature.json in `.aidd/features/audit-database-{timestamp}-{slug}/`.

The `description` keeps the issue and begins with a `Verified:` line citing the deciding `file:line`. A value in `auditFinding.evidence` does not replace that line.

The example shows the shape. Its table and paths are placeholders: cite only a file and line you opened in the target. The remaining fields are listed in [SEVERITY_CLASSIFICATION.md](./SEVERITY_CLASSIFICATION.md#featurejson-output).

```json
{
	"affectedFiles": ["{migrations-folder}/{migration-file}.sql"],
	"auditFinding": {
		"evidence": "{migrations-folder}/{migration-file}.sql:{line}",
		"issue": "destructive_migration_without_recovery",
		"risk": "irreversible_data_loss",
		"table": "runs"
	},
	"auditSeverity": "Critical",
	"auditSource": "DATABASE",
	"category": "Audit",
	"createdAt": "{ISO_timestamp}",
	"dependencies": [],
	"description": "Verified: {migrations-folder}/{migration-file}.sql:{line} drops legacy_state, which released databases still fill, and archives nothing first.",
	"id": "audit-database-{timestamp}-{slug}",
	"passes": false,
	"priority": 1,
	"spec": "1. Copy legacy_state into archived_run_data in the same migration, before the column is dropped\n2. Test the migration and the restore of the pre-migration snapshot on a populated database...",
	"status": "backlog",
	"title": "Archive legacy_state Before the runs Migration Drops It",
	"updatedAt": "{ISO_timestamp}"
}
```

**NOTE: The `id` field MUST start with `audit-` and match the directory name.**

### Severity Mapping

Classify by actual impact in the target; these are the usual levels.

| Issue Type                                                                                     | Severity | Priority |
| ---------------------------------------------------------------------------------------------- | -------- | -------- |
| Destructive migration of kept data without snapshot or archive                                 | Critical | 1        |
| Table rebuild with foreign keys on, or toggled inside the transaction, with cascading children | Critical | 1        |
| Database file in `backend/data/` (wrong location)                                              | Critical | 1        |
| Destructive migration whose way back was never tried (released target)                         | High     | 2        |
| Foreign keys declared but not enforced on a writing connection                                 | High     | 2        |
| `async` callback in a SQLite transaction                                                       | High     | 2        |
| `db.transaction()` in request context (single-writer)                                          | High     | 2        |
| Status/enum or JSON column without CHECK, where a bad value reaches a decision or a reader     | High     | 2        |
| Status/enum or JSON column without CHECK, all writers validated                                | Medium   | 3        |
| Non-batched / unbounded migration write                                                        | Medium   | 3        |
| Compatibility code the target's rules forbid                                                   | Medium   | 3        |
| Missing migration documentation                                                                | Low      | 4        |

### Template Escalation

When escalating to template (spernakit), use this ID format:

```
spernakit-{YYYYMMDD}-{slug}
```

Include `spernakit_version` field with current template version.

## Report Template

```markdown
# Database Migration Audit Report - YYYY-MM-DD

## Executive Summary

**Overall Migration Health**: [Score]/100
**Critical Issues Found**: [Number]
**High Priority Issues Found**: [Number]
**Data Integrity Status**: [PASS/FAIL]

### Migration Status Overview

- **Schema Version**: [Current] -> [Target]
- **ORM**: [Drizzle / other]
- **Database Location**: data/ at project root [PASS/FAIL]
- **Records Migrated**: [Number]
- **Migration Duration**: [Time]
- **Way Back**: [Snapshot restore / inverse migration / forward fix; tried on DATE or not tried]

### Key Findings

- [Summary of major findings]

## Detailed Findings

### Critical Issues

| Issue | Description   | Impact   | Remediation | Timeline |
| ----- | ------------- | -------- | ----------- | -------- |
| [ID]  | [Description] | [Impact] | [Fix]       | [Days]   |

### High Priority Issues

| Issue | Description   | Impact   | Remediation | Timeline |
| ----- | ------------- | -------- | ----------- | -------- |
| [ID]  | [Description] | [Impact] | [Fix]       | [Days]   |

### Medium Priority Issues

| Issue | Description   | Impact   | Remediation | Timeline |
| ----- | ------------- | -------- | ----------- | -------- |
| [ID]  | [Description] | [Impact] | [Fix]       | [Days]   |

## Schema Analysis

### Current Schema State

- **Tables**: [List]
- **Indexes**: [Count]
- **Relationships**: [Summary]
- **Database Dialect**: [SQLite/PostgreSQL]

### Migration Validation

| Check                     | Status      | Notes     |
| ------------------------- | ----------- | --------- |
| Pre-migration validation  | [PASS/FAIL] | [Details] |
| Data integrity            | [PASS/FAIL] | [Details] |
| Performance impact        | [PASS/FAIL] | [Details] |
| Restore or rollback tried | [PASS/FAIL] | [Details] |
| Database in data/         | [PASS/FAIL] | [Details] |

## Recommendations

### Immediate Actions (0-7 days)

1. [Critical fixes]

### Short-term Actions (1-4 weeks)

1. [Important improvements]

### Long-term Actions (1-3 months)

1. [Strategic enhancements]

---

**Auditor**: [Name]
**Date**: [Date]
**Next Review**: [Date + 3 months]
```

## Deliverables

### Required Outputs

- **Database Migration Audit Report**: Comprehensive analysis of schema, migration safety, and data integrity
- **Feature.json files** for each finding in `.aidd/features/audit-database-{timestamp}-{slug}/`
- **Remediation summary**: Prioritized list of fixes (immediate / short-term / long-term) with rollback and migration plans

### Success Criteria

- **Database files** confirmed in `data/` at project root (never `backend/data/`)
- **All destructive migrations of kept data** have a tried way back and pass pre/post integrity validation
- **Status/enum columns and columns that always hold JSON** backed by CHECK constraints
- **All findings** have a remediation spec
