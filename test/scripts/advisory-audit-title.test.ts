import { describe, expect, test } from 'bun:test';

import type { RunRecord } from '../../scripts/lib/advisory-audit/types.ts';

import { renderReport } from '../../scripts/lib/advisory-audit/report.ts';

const NOW = new Date('2026-12-08T19:00:00Z');

// GHSA-p96f-8xj2-g85p was published with a trailing space in its title, which the report copied
// into a line that `git diff --check` flags (Roger's commitwatch finding on infra fc95e89).
const run = (title: string): RunRecord => ({
	command: 'bun audit --json',
	generatedAt: NOW.toISOString(),
	noSurface: [],
	roots: ['D:\\applications'],
	skipped: [],
	trees: [
		{
			durationMs: 5,
			findings: [
				{
					ghsa: 'GHSA-p96f-8xj2-g85p',
					package: 'tar',
					severity: 'high',
					title,
					url: 'https://github.com/advisories/GHSA-p96f-8xj2-g85p',
					vulnerableVersions: '<7.5.3',
				},
			],
			key: 'applications/aidd',
			lockOnly: [],
			notInstalled: false,
			owners: ['alice'],
			status: 'audited',
			treeDir: 'D:\\applications\\aidd',
		},
	],
	unreadable: [],
});

describe('advisory audit: titles', () => {
	test('a published title prints trimmed and on one line', () => {
		const report = renderReport(
			run(' node-tar: PAX size\r\n reapplication smuggling '),
			null,
			[],
			NOW,
		);
		expect(report).toContain(
			'(https://github.com/advisories/GHSA-p96f-8xj2-g85p) node-tar: PAX size reapplication smuggling\n',
		);
		expect(report.split('\n').filter((line) => / $/u.test(line))).toEqual([]);
	});

	// A missing title reaches the report as '', and a whitespace-only one normalizes to ''; neither
	// may leave the separator behind (Roger 5Q-5, Steward #89878).
	test.each(['', ' \r\n '])('a title of %j ends its entry at the advisory link', (title) => {
		const report = renderReport(run(title), null, [], NOW);
		expect(report).toContain('(https://github.com/advisories/GHSA-p96f-8xj2-g85p)\n');
		expect(report.split('\n').filter((line) => / $/u.test(line))).toEqual([]);
	});
});
