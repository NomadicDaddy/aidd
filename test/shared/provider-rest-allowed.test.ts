import { configSchema } from 'aidd-shared/config';
import {
	decideRestedBackend,
	formatRestUntil,
	type ProviderRest,
	type RestDecisionInput,
} from 'aidd-shared/provider-rest/decide';
import { describe, expect, test } from 'bun:test';
import { readdir, readFile } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';

const now = new Date('2026-10-09T15:00:00.000Z');

function rest(backend: ProviderRest['backend'], minutes: number, reason = 'limit'): ProviderRest {
	return {
		backend,
		reason,
		source: 'manual',
		setAt: now.toISOString(),
		until: new Date(now.getTime() + minutes * 60_000).toISOString(),
	};
}

function standing(overrides: Partial<RestDecisionInput>) {
	return decideRestedBackend({
		ignoreRest: false,
		now,
		personPicked: false,
		requested: 'native',
		rests: [rest('native', 60, 'weekly limit')],
		substitutes: {},
		...overrides,
	});
}

function substitutesIssues(value: unknown): string[] {
	const parsed = configSchema.safeParse({ providerRestSubstitutes: value });
	return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
}

describe('providerRestSubstitutes at the config boundary', () => {
	test('omitted, empty, and one resting backend with its substitutes all validate', () => {
		expect(configSchema.safeParse({}).success).toBe(true);
		expect(substitutesIssues({})).toEqual([]);
		expect(substitutesIssues({ native: ['codex'] })).toEqual([]);
	});

	test('a valid map is read back as written, in order', () => {
		const parsed = configSchema.safeParse({
			providerRestSubstitutes: { native: ['codex', 'claude-code'] },
		});
		expect(parsed.success ? parsed.data.providerRestSubstitutes : null).toEqual({
			native: ['codex', 'claude-code'],
		});
	});

	test('an unknown backend, as a key or a substitute, is refused', () => {
		expect(substitutesIssues({ bogus: ['codex'] }).length).toBeGreaterThan(0);
		expect(substitutesIssues({ native: ['bogus'] }).length).toBeGreaterThan(0);
	});

	test('the old flat list is refused rather than read', () => {
		expect(substitutesIssues(['codex', 'claude-code', 'native']).length).toBeGreaterThan(0);
	});

	test('a backend listing itself, or one substitute twice, is refused with a clear message', () => {
		expect(substitutesIssues({ native: ['codex', 'native'] })).toEqual([
			'native cannot substitute for itself',
		]);
		expect(substitutesIssues({ native: ['codex', 'codex'] })).toEqual([
			'codex is listed twice for native',
		]);
	});
});

describe('a standing launch on a resting backend', () => {
	// Red on 353b586e: the built-in list moved it to codex.
	test('with no substitute allowed it is refused with the rest reason and end', () => {
		const decision = standing({});
		expect(decision.kind).toBe('refuse');
		if (decision.kind !== 'refuse') return;
		expect(decision.alternative).toBeUndefined();
		expect(decision.rest).toEqual(rest('native', 60, 'weekly limit'));
		expect(decision.message).toMatch(
			/^native is resting until \d\d:\d\d \(weekly limit\); no substitute is allowed for native in config \(providerRestSubstitutes\)$/,
		);
	});

	// Red on 353b586e: any free backend in the one list took the launch.
	test('a substitute allowed only for another backend is not used', () => {
		const decision = standing({ substitutes: { 'claude-code': ['codex'] } });
		expect(decision.kind).toBe('refuse');
	});

	test('an allowed substitute takes the launch and the move is recorded', () => {
		const decision = standing({ substitutes: { native: ['codex'] } });
		expect(decision.kind).toBe('run');
		if (decision.kind !== 'run') return;
		expect(decision.backend).toBe('codex');
		expect(decision.substitution?.from).toBe('native');
		expect(decision.substitution?.note).toMatch(
			/^codex, substituted for native: resting until \d\d:\d\d \(weekly limit\)$/,
		);
	});

	test('when every allowed substitute rests, the refusal keeps its own rest and names the first end', () => {
		// codex's rest ends before native's, so a refusal naming the earliest rest would wrongly
		// describe codex; the requested backend's own rest must stay the one reported.
		const decision = standing({
			rests: [rest('native', 60, 'weekly limit'), rest('codex', 20, 'quota')],
			substitutes: { native: ['codex'] },
		});
		expect(decision.kind).toBe('refuse');
		if (decision.kind !== 'refuse') return;
		expect(decision.rest.backend).toBe('native');
		expect(decision.rest.reason).toBe('weekly limit');
		expect(decision.rest.until).toBe(rest('native', 60).until);
		expect(decision.message).toStartWith('native is resting until ');
		const codexEnds = formatRestUntil(rest('codex', 20).until, now);
		expect(decision.message).toEndWith(` the first rest ends at ${codexEnds} (codex)`);
	});
});

describe('preserved behaviour', () => {
	test('a person who picked the resting backend is refused, offered an allowed substitute', () => {
		const decision = standing({ personPicked: true, substitutes: { native: ['codex'] } });
		expect(decision).toMatchObject({ alternative: 'codex', kind: 'refuse' });
	});

	test('a person who picked it with none allowed is refused with nowhere to go', () => {
		expect(standing({ personPicked: true })).toMatchObject({
			alternative: undefined,
			kind: 'refuse',
		});
	});

	test('ignoreRest runs the resting backend', () => {
		expect(standing({ ignoreRest: true })).toEqual({ backend: 'native', kind: 'run' });
	});

	test('a backend that is not resting runs, whatever is configured', () => {
		expect(standing({ rests: [] })).toEqual({ backend: 'native', kind: 'run' });
	});
});

// A running run is never switched: rest is decided only where a launch chooses its backend. These
// are the only callers, so nothing reads a rest while a run is going.
describe('rest is decided only at launch', () => {
	const root = resolve(import.meta.dir, '../..');
	const expected: Record<string, string[]> = {
		'decideRestedBackend(': ['cli/src/provider-rest.ts', 'shared/src/plan/launch-target.ts'],
		'resolveLaunchRest(': ['backend/src/services/run/launch.ts'],
		'resolveRestedLaunchTarget(': ['backend/src/services/run/launchRest.ts'],
	};

	async function sourceFiles(dir: string): Promise<string[]> {
		const entries = await readdir(join(root, dir), { recursive: true, withFileTypes: true });
		return entries
			.filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
			.map((entry) =>
				relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'),
			);
	}

	test('each rest decision has only its launch-time caller', async () => {
		const files = [
			...(await sourceFiles('backend/src')),
			...(await sourceFiles('cli/src')),
			...(await sourceFiles('shared/src')),
		];
		for (const [call, callers] of Object.entries(expected)) {
			const found: string[] = [];
			for (const file of files) {
				const text = await readFile(join(root, file), 'utf8');
				const calls = text.split('\n').filter((line) => {
					const code = line.trim();
					return (
						code.includes(call) && !code.startsWith('export') && !code.startsWith('*')
					);
				});
				if (calls.length > 0) found.push(file);
			}
			expect({ call, found: found.sort() }).toEqual({ call, found: callers });
		}
	});
});
