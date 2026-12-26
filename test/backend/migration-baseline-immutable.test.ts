import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { migrations } from '../../backend/src/db/migrations/registry.ts';

// DATA-009 (audit-assertions-1790856991): a released migration is never edited. The registry
// pinned the version list and migrate.ts refuses a database without the baseline row, but nothing
// pinned the CONTENT of a released file, so a quiet edit to 0001_baseline.sql would have shipped as
// a different schema under the same version. These are the files as released through v3.13.0
// (0001 to 0014 hashed from the v3.7.0 blobs, 0015 and 0016 from the blobs v3.10.7 first ships, 0017
// to 0020 from the files v3.13.0 first ships); a schema change goes in a new numbered migration,
// which means one new entry here when a release ships it, never an edited hash.
const MIGRATIONS_DIR = join(import.meta.dir, '..', '..', 'backend', 'src', 'db', 'migrations');

const RELEASED_MIGRATION_SHA256: Record<string, string> = {
	'0001_baseline': '53ea2e13eacca429806cf537045ebc9f4fc2c653cfc94d603cab18c9aed8486b',
	'0002_director_auto_launch_decision':
		'7b9223cd3665a3bc4b402fc85f3ae83e1375a8333899ff41db465834e4e4116d',
	'0003_pipeline_step_attempt_identity':
		'd96e0854f1ff70614b35ce4e8a87023867dc75b133ee8568019e15baf7bd152d',
	'0004_director_json_constraints':
		'f78ffde64419898f935f29e4c85c680854d901866a59e700a10f406324c22df1',
	'0005_run_json_domain_constraints':
		'cb603d2d543d2cfd40895fec78b0e13cfa5977592dfb9f418facabf34057bff9',
	'0006_schedule_json_fk_constraints':
		'd2d276b844c0d971088df445e2d1c03e03c86a6968f7dd006148a34f4ab3d047',
	'0007_metrics_diary_constraints':
		'419ae42d4cf30493b0da8cf6759da849df2caa155aace682b776ce22ea6a890c',
	'0008_scheduled_directive_target':
		'90ef24adcb9f0ede757a4a44494b069bc194765c9da4d96fbed8d1ee746c13bc',
	'0009_system_metrics_timestamp_index':
		'c2cdb1a6a72b631af654d95b2b504868b63dfab32710991f82d247c38dfe53ca',
	'0010_runs_status_queued': '984cbd82695c0731c99d7ca0d8f81961de7c40b482c0c1634a3ce7b774fa4c8d',
	'0011_single_active_row_indexes':
		'73474fb555b4dce818f6f21436047f5e2d7c0e1af4030b82aad22c3d6d462bcd',
	'0012_runs_backend_substitution':
		'c1073822839e87afc642f4b0028298e8142e63496d62d5f2b09f4b81c057ef33',
	'0013_pipeline_session_stopping':
		'f71a251cfe0af5fdfb511edbb2bec56ae3aea74288824e9933a9c03e25896eaa',
	'0014_suggestions_finding_consolidation':
		'45a727d3e0cd512f40202620c818290ecc74328d6186b2320ec69c734b609470',
	'0015_director_cycle_coverage':
		'e8f96421467ec566507918da157ff17058a013193473c60a36f68a1bdc352ec7',
	'0016_runs_pid_start_id': 'af8b78ee872e5fbf8cdbb0d8fc8dd3918f86f3d40156e6f3afd91e90f24d3473',
	'0017_pipeline_step_failure_kind':
		'ee3633850c81cf8dac8eb7ced47ba641ea800719daf141ab6610a0ce03d2f8d6',
	'0018_runs_worktree_merge_status':
		'b2d18522d8db18c701c2f583877af1d700df77f409dd6acb9e4cd5ce18036774',
	'0019_pipeline_session_hold':
		'43e5bf2a459a8fb4ce213c8d5e364b5019a93a92af2ccca4ec9b379df0e26d25',
	'0020_launcher_label': 'e6df01e0881089e2bbe79f7d58c2695593ba36e2436f40eee36e64e5d907f831',
};

async function sha256OfMigration(version: string): Promise<string> {
	// CRLF-normalised so a checkout under core.autocrlf hashes the same bytes git stores.
	const text = (await readFile(join(MIGRATIONS_DIR, `${version}.sql`), 'utf8')).replaceAll(
		'\r\n',
		'\n',
	);
	return new Bun.CryptoHasher('sha256').update(text).digest('hex');
}

describe('released migrations are immutable', () => {
	test('every released migration still has the content it shipped with', async () => {
		for (const [version, expected] of Object.entries(RELEASED_MIGRATION_SHA256)) {
			const actual = await sha256OfMigration(version);
			expect(
				actual,
				`${version}.sql differs from its released content. A released migration is never edited; put the schema change in a new numbered migration and add its hash here.`,
			).toBe(expected);
		}
	});

	test('every released migration is still registered, in order, ahead of the unreleased ones', () => {
		const released = Object.keys(RELEASED_MIGRATION_SHA256);
		expect(migrations.slice(0, released.length).map((m) => m.version)).toEqual(released);
		// The registry may be longer (migrations landed since the last release); it may not be
		// shorter, and it may not reorder what shipped.
		expect(migrations.length).toBeGreaterThanOrEqual(released.length);
	});

	test('the pin is a real check: a different content hashes differently', async () => {
		const baseline = await sha256OfMigration('0001_baseline');
		const altered = new Bun.CryptoHasher('sha256')
			.update(
				`${await readFile(join(MIGRATIONS_DIR, '0001_baseline.sql'), 'utf8')}\n-- edited\n`,
			)
			.digest('hex');
		expect(altered).not.toBe(baseline);
	});
});
