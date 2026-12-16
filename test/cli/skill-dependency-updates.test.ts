import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { parseAuditJson, runAudit } from '../../skills/dependency-updates/scripts/audit.ts';
import {
	chooseTarget,
	classifyRow,
	nextSpec,
	type RowInput,
	specStyle,
	updateLevel,
} from '../../skills/dependency-updates/scripts/classify.ts';
import {
	mergeSkips,
	readInstallationConfig,
	resolveApp,
} from '../../skills/dependency-updates/scripts/holds.ts';
import {
	parseOutdatedTable,
	type Runner,
} from '../../skills/dependency-updates/scripts/outdated.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

const TABLE = [
	'bun outdated v1.4.5 (a7733435c)',
	'|------------------------------------------------------------------------|',
	'| Package                   | Current | Update  | Latest | Workspace     |',
	'|---------------------------|---------|---------|--------|---------------|',
	'| lucide-react              | 1.91.0  | 1.91.0  | 1.93.0 | aidd-frontend |',
	'|---------------------------|---------|---------|--------|---------------|',
	'| typescript (dev)          | 6.0.3   | 6.0.3   | 7.0.2  | aidd          |',
	'|------------------------------------------------------------------------|',
].join('\r\n');

const row = (overrides: Partial<RowInput>): RowInput => ({
	exactPins: false,
	field: 'dependencies',
	includeMajor: false,
	manifestPath: 'package.json',
	name: 'pkg',
	resolved: '1.2.0',
	spec: '^1.2.0',
	update: '1.4.0',
	versions: ['1.2.0', '1.3.0', '1.4.0', '1.5.0-rc.1', '2.0.0', '3.0.0-beta.2'],
	workspace: 'app',
	...overrides,
});

describe('dependency-updates: reading bun outdated', () => {
	test('reads the real table, including dev markers and CRLF', () => {
		expect(parseOutdatedTable(TABLE)).toEqual([
			{
				current: '1.91.0',
				dev: false,
				latest: '1.93.0',
				name: 'lucide-react',
				update: '1.91.0',
				workspace: 'aidd-frontend',
			},
			{
				current: '6.0.3',
				dev: true,
				latest: '7.0.2',
				name: 'typescript',
				update: '6.0.3',
				workspace: 'aidd',
			},
		]);
	});

	test('an empty result has no rows, and an unreadable table fails closed', () => {
		expect(parseOutdatedTable('bun outdated v1.4.5\n')).toEqual([]);
		expect(() => parseOutdatedTable(TABLE.replace('Workspace', 'Dependents'))).toThrow(
			/header/,
		);
		expect(() => parseOutdatedTable(TABLE.replace('1.93.0', 'latest'))).toThrow(/can't read/);
	});
});

describe('dependency-updates: targets', () => {
	test('spec styles: only plain versions, ^ and ~ are ever edited', () => {
		expect(['1.2.3', '1.2.3-rc.1', '^1.2.3', '~1.2.3'].map(specStyle)).toEqual([
			'exact',
			'exact',
			'caret',
			'tilde',
		]);
		for (const spec of ['workspace:*', 'catalog:', '>=1 <2', 'latest', '^1.2', 'github:a/b']) {
			expect(specStyle(spec)).toBe('unsupported');
		}
	});

	test('a range takes the Update column, not Latest, and lists the skipped major', () => {
		expect(
			chooseTarget({
				includeMajor: false,
				resolved: '1.2.0',
				style: 'caret',
				update: '1.4.0',
				versions: row({}).versions ?? [],
			}),
		).toEqual({ skippedMajor: '2.0.0', target: '1.4.0' });
	});

	test('an exact pin takes the newest stable version in its major; a prerelease never counts', () => {
		const versions = ['1.2.0', '1.3.0', '1.4.0-rc.1', '2.0.0'];
		expect(
			chooseTarget({
				includeMajor: false,
				resolved: '1.2.0',
				style: 'exact',
				update: '1.2.0',
				versions,
			}),
		).toEqual({ skippedMajor: '2.0.0', target: '1.3.0' });
		expect(
			chooseTarget({
				includeMajor: false,
				resolved: '1.3.0',
				style: 'exact',
				update: '1.3.0',
				versions: ['1.3.0', '1.4.0-rc.1'],
			}),
		).toEqual({});
	});

	test('--include-major takes the newest stable version for exact pins and ranges alike', () => {
		const versions = ['1.2.0', '2.0.0', '2.1.0', '3.0.0-next.1'];
		for (const style of ['exact', 'caret'] as const) {
			expect(
				chooseTarget({
					includeMajor: true,
					resolved: '1.2.0',
					style,
					update: '1.2.0',
					versions,
				}),
			).toEqual({ target: '2.1.0' });
		}
	});

	test('a prerelease Update column and an older target are dropped, so nothing is downgraded', () => {
		expect(
			chooseTarget({
				includeMajor: false,
				resolved: '1.2.0',
				style: 'caret',
				update: '1.3.0-rc.1',
				versions: ['1.2.0'],
			}),
		).toEqual({});
		expect(
			chooseTarget({
				includeMajor: true,
				resolved: '2.5.0',
				style: 'exact',
				update: '2.5.0',
				versions: ['1.0.0', '2.4.0'],
			}),
		).toEqual({});
	});

	test('levels and new specs follow the pin policy', () => {
		expect([
			updateLevel('1.2.3', '1.2.4'),
			updateLevel('1.2.3', '1.3.0'),
			updateLevel('1.2.3', '2.0.0'),
		]).toEqual(['patch', 'minor', 'major']);
		expect([
			nextSpec('caret', '1.4.0', false),
			nextSpec('tilde', '1.2.5', false),
			nextSpec('exact', '1.4.0', false),
		]).toEqual(['^1.4.0', '~1.2.5', '1.4.0']);
		expect(nextSpec('caret', '1.4.0', true)).toBe('1.4.0');
	});
});

describe('dependency-updates: holds', () => {
	test('a held package with a patch available is held, at every level', () => {
		const hold = { reason: 'fleet hold', version: '6.0.3' };
		for (const includeMajor of [false, true]) {
			const candidate = classifyRow(
				row({
					hold,
					includeMajor,
					resolved: '6.0.3',
					spec: '6.0.3',
					update: '6.0.3',
					versions: ['6.0.3', '6.0.4', '7.0.2'],
				}),
			);
			expect(candidate.status).toBe('held');
			expect(candidate.target).toBeUndefined();
			expect(candidate.reason).toBe('held at 6.0.3: fleet hold');
		}
	});

	test('holds come from the installation config; a missing file has none and a bad one stops the run', () => {
		const dir = testTempDirSync('depupd-config-');
		const path = join(dir, 'config.json');
		expect(readInstallationConfig(path).holds.size).toBe(0);
		writeFileSync(
			path,
			JSON.stringify({
				applicationsRoot: dir,
				dependencyHolds: { typescript: { reason: 'r', version: '6.0.3' } },
			}),
		);
		const config = readInstallationConfig(path);
		expect(config.applicationsRoot).toBe(dir);
		expect(config.holds.get('typescript')).toEqual({ reason: 'r', version: '6.0.3' });
		writeFileSync(
			path,
			JSON.stringify({ dependencyHolds: { typescript: { version: '6.0.3' } } }),
		);
		expect(() => readInstallationConfig(path)).toThrow(/needs an exact version/);
		writeFileSync(
			path,
			JSON.stringify({ dependencyHolds: { typescript: { reason: 'r', version: '^6.0.3' } } }),
		);
		expect(() => readInstallationConfig(path)).toThrow(/needs an exact version/);
		writeFileSync(path, '{ not json');
		expect(() => readInstallationConfig(path)).toThrow(/Can't read aidd config/);
	});

	test('--skip adds holds for one run and never replaces a configured one', () => {
		const configured = new Map([['typescript', { reason: 'fleet', version: '6.0.3' }]]);
		const holds = mergeSkips(configured, ['typescript', 'vite']);
		expect(holds.get('typescript')).toEqual({ reason: 'fleet', version: '6.0.3' });
		expect(holds.get('vite')).toEqual({ reason: 'skipped for this run (--skip)' });
		expect(configured.has('vite')).toBe(false);
	});
});

describe('dependency-updates: the audit', () => {
	const fake =
		(code: number, stdout: string): Runner =>
		() => ({ code, stderr: 'boom', stdout });
	const sample =
		'{"semver":[{"id":1,"url":"https://github.com/advisories/GHSA-rfgr-cjwv-66j6","title":"ReDoS","severity":"moderate"}]}';

	test('keeps each finding, and uses the project audit script when it has one', () => {
		const result = runAudit(fake(1, sample), '.', {
			'audit:dependencies': 'bun audit --ignore=X',
		});
		expect(result).toEqual({
			command: 'bun run audit:dependencies --json',
			exitCode: 1,
			findings: [
				{
					id: 'GHSA-rfgr-cjwv-66j6',
					package: 'semver',
					severity: 'moderate',
					title: 'ReDoS',
				},
			],
			status: 'completed',
		});
		expect(runAudit(fake(0, '{}'), '.', {})).toMatchObject({
			command: 'bun audit --json',
			findings: [],
			status: 'completed',
		});
	});

	test('output it cannot read is never a completed audit with none found', () => {
		expect(parseAuditJson('No vulnerabilities found')).toBeUndefined();
		expect(parseAuditJson('{"semver":[{"id":1}]}')).toBeUndefined();
		expect(runAudit(fake(0, 'No vulnerabilities found'), '.', {}).status).toBe('failed');
		expect(runAudit(fake(1, '{}'), '.', {}).status).toBe('failed');
		expect(runAudit(fake(127, ''), '.', {})).toMatchObject({
			detail: 'boom',
			status: 'unavailable',
		});
	});
});

describe('dependency-updates: the target project', () => {
	test('a path, a registered name under applicationsRoot, or the current directory', () => {
		const root = testTempDirSync('depupd-apps-');
		mkdirSync(join(root, 'app'));
		writeFileSync(join(root, 'app', 'package.json'), '{}');
		writeFileSync(join(root, 'package.json'), '{}');
		expect(resolveApp(undefined, root, undefined)).toBe(root);
		expect(resolveApp('app', '/elsewhere', root)).toBe(join(root, 'app'));
		expect(resolveApp(join(root, 'app'), '/elsewhere', undefined)).toBe(join(root, 'app'));
		expect(() => resolveApp('missing', root, root)).toThrow(/no package.json/);
	});
});
