import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { MATURITY_SKIP_FILE } from 'aidd-shared/metadata/maturity';
import { metadataPath } from 'aidd-shared/metadata/paths';

import {
	applyMaturityWaiverChange,
	auditWaiver,
	loadMaturityWaivers,
	parseMaturityWaiverFile,
	waivedStatus,
	waiversBySlug,
} from '../../backend/src/services/maturity/maturityWaivers.ts';
import { updateMaturityWaiver } from '../../backend/src/services/project/profile.ts';
import { testTempDirSync } from '../_helpers/temp.ts';
import { removeTempTree } from './_helpers/remove-temp-tree.ts';

// The writer and the loader share MATURITY_SKIP_FILE: once the writer emitted `.aidd/maturity.json`
// while the loader read `.aidd/maturity-skip.json`, so every skip was silently discarded.
describe('maturity waiver round-trip', () => {
	const tmpRoot = testTempDirSync('maturity-skip-roundtrip');

	const makeProject = async (name: string): Promise<string> => {
		const projectDir = join(tmpRoot, name);
		await removeTempTree(projectDir);
		await mkdir(metadataPath(projectDir), { recursive: true });
		return projectDir;
	};
	const resolver = (projectDir: string) => ({
		invalidateProjectListing: () => {},
		resolveDiscoveredProject: async () => projectDir,
	});

	test('a file written before reasons existed keeps meaning not applicable, with no reason', async () => {
		const projectDir = await makeProject('legacy');
		await writeFile(
			join(metadataPath(projectDir), MATURITY_SKIP_FILE),
			`${JSON.stringify({ skip: ['screen-map.md'], updatedAt: '2026-11-01T00:00:00.000Z' })}\n`,
		);
		const waivers = await loadMaturityWaivers(projectDir);
		expect(waivers.get('screen-map.md')).toEqual({ kind: 'not_applicable', text: null });
		expect(waivers.size).toBe(1);
	});

	test('the loader reads back what the writer produces, one slug at a time', async () => {
		const projectDir = await makeProject('roundtrip');
		await updateMaturityWaiver(resolver(projectDir), 'p', {
			slug: 'screen-map.md',
			state: 'not_applicable',
			text: 'No UI',
		});
		await updateMaturityWaiver(resolver(projectDir), 'p', {
			slug: 'audit:SECURITY',
			state: 'deferred',
			text: 'After the v2 cut',
		});
		const waivers = await loadMaturityWaivers(projectDir);
		expect(waivers.get('screen-map.md')).toEqual({ kind: 'not_applicable', text: 'No UI' });
		expect(waivers.get('audit:SECURITY')).toEqual({
			kind: 'deferred',
			text: 'After the v2 cut',
		});
	});

	test('two changes to different rows at once both survive', async () => {
		const projectDir = await makeProject('concurrent');
		await Promise.all([
			updateMaturityWaiver(resolver(projectDir), 'p', {
				slug: 'spec.md',
				state: 'not_applicable',
				text: 'Spec lives upstream',
			}),
			updateMaturityWaiver(resolver(projectDir), 'p', {
				slug: 'audit:TESTING',
				state: 'deferred',
				text: 'Waiting on fixtures',
			}),
		]);
		const waivers = await loadMaturityWaivers(projectDir);
		expect([...waivers.keys()].sort()).toEqual(['audit:TESTING', 'spec.md']);
	});

	test('a waiver with no reason or decision is refused and writes nothing', async () => {
		const projectDir = await makeProject('blank');
		await expect(
			updateMaturityWaiver(resolver(projectDir), 'p', {
				slug: 'spec.md',
				state: 'deferred',
				text: '   ',
			}),
		).rejects.toThrow('A waiver needs its reason or decision.');
		await expect(
			readFile(join(metadataPath(projectDir), MATURITY_SKIP_FILE), 'utf8'),
		).rejects.toThrow();
	});

	// The audit row reads a waiver under `audit:NAME` or a bare `NAME`, and sends `audit:NAME`. Once
	// the write cleared only the key it was sent, so Restore left a bare-name waiver in force.
	test('restoring an audit clears a waiver stored under its bare name', async () => {
		const projectDir = await makeProject('bare-restore');
		await writeFile(
			join(metadataPath(projectDir), MATURITY_SKIP_FILE),
			`${JSON.stringify({ reasons: { SECURITY: 'No network' }, skip: ['SECURITY', 'spec.md'] })}\n`,
		);
		expect(auditWaiver(await loadMaturityWaivers(projectDir), 'SECURITY')?.kind).toBe(
			'not_applicable',
		);
		await updateMaturityWaiver(resolver(projectDir), 'p', {
			slug: 'audit:SECURITY',
			state: 'applicable',
		});
		const waivers = await loadMaturityWaivers(projectDir);
		expect(auditWaiver(waivers, 'SECURITY')).toBeUndefined();
		expect([...waivers.keys()]).toEqual(['spec.md']);
	});

	test('waiving an audit held under both keys leaves only the new decision', async () => {
		const projectDir = await makeProject('both-keys');
		await writeFile(
			join(metadataPath(projectDir), MATURITY_SKIP_FILE),
			`${JSON.stringify({ deferred: { HYGIENE: 'Old' }, skip: ['audit:HYGIENE'] })}\n`,
		);
		await updateMaturityWaiver(resolver(projectDir), 'p', {
			slug: 'audit:HYGIENE',
			state: 'deferred',
			text: 'After v2',
		});
		const waivers = await loadMaturityWaivers(projectDir);
		expect([...waivers.entries()]).toEqual([
			['audit:HYGIENE', { kind: 'deferred', text: 'After v2' }],
		]);
		await updateMaturityWaiver(resolver(projectDir), 'p', {
			slug: 'audit:HYGIENE',
			state: 'applicable',
		});
		expect(auditWaiver(await loadMaturityWaivers(projectDir), 'HYGIENE')).toBeUndefined();
	});

	test('a file named maturity-skip.json is NOT read', async () => {
		const projectDir = await makeProject('other-name');
		await writeFile(
			join(metadataPath(projectDir), 'maturity-skip.json'),
			`${JSON.stringify({ skip: ['spec.md'] })}\n`,
		);
		expect((await loadMaturityWaivers(projectDir)).size).toBe(0);
	});

	test('the catalog documents the filename the code actually uses', () => {
		expect(MATURITY_SKIP_FILE).toBe('maturity.json');
	});
});

describe('maturity waiver changes', () => {
	const empty = parseMaturityWaiverFile(null);

	test('each slug holds one state: moving it to deferred takes it out of not applicable', () => {
		const na = applyMaturityWaiverChange(empty, {
			slug: 'spec.md',
			state: 'not_applicable',
			text: 'Upstream',
		});
		const deferred = applyMaturityWaiverChange(na, {
			slug: 'spec.md',
			state: 'deferred',
			text: 'Until v2',
		});
		expect(deferred).toEqual({ deferred: { 'spec.md': 'Until v2' }, reasons: {}, skip: [] });
	});

	test('restoring a row clears it from both lists and leaves the others', () => {
		const file = {
			deferred: { 'audit:SECURITY': 'Later' },
			reasons: { 'spec.md': 'Upstream' },
			skip: ['spec.md', 'screen-map.md'],
		};
		expect(applyMaturityWaiverChange(file, { slug: 'spec.md', state: 'applicable' })).toEqual({
			deferred: { 'audit:SECURITY': 'Later' },
			reasons: {},
			skip: ['screen-map.md'],
		});
	});

	test('a slug that is not an audit clears only its own key', () => {
		const file = { deferred: {}, reasons: {}, skip: ['spec', 'audit:spec'] };
		expect(applyMaturityWaiverChange(file, { slug: 'spec', state: 'applicable' }).skip).toEqual(
			['audit:spec'],
		);
	});

	test('a hand edit naming a slug in both lists reads as not applicable', () => {
		const file = parseMaturityWaiverFile({
			deferred: { 'spec.md': 'Later' },
			reasons: { 'spec.md': 'Upstream' },
			skip: ['spec.md'],
		});
		expect(waiversBySlug(file).get('spec.md')).toEqual({
			kind: 'not_applicable',
			text: 'Upstream',
		});
	});

	test('a waiver stands over evidence: a deferred row with a report still counts as deferred', () => {
		expect(waivedStatus({ kind: 'deferred', text: 'Later' }, 'fresh')).toBe('deferred');
		expect(waivedStatus({ kind: 'not_applicable', text: null }, 'stale')).toBe('skipped');
		expect(waivedStatus(undefined, 'stale')).toBe('stale');
	});
});
