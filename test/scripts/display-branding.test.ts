import { describe, expect, test } from 'bun:test';

const canonicalName = 'aidd';
const displayVariants = [
	`${canonicalName.slice(0, 2).toUpperCase()}${canonicalName.slice(2)}`,
	`${canonicalName[0]?.toUpperCase()}${canonicalName.slice(1)}`,
];

function trackedMatches(variant: string): string[] {
	const result = Bun.spawnSync(['git', 'grep', '-n', '-I', '-w', variant, '--', ':!bun.lock'], {
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode === 1) return [];
	expect(result.exitCode, result.stderr.toString()).toBe(0);
	return result.stdout.toString().trim().split(/\r?\n/).filter(Boolean);
}

// The git trailer keys a kept ref's commit carries (cli/src/orchestrator/run/kept-work.ts). They
// are a written format: refs already kept carry them, and the parser reads them by exact key.
const KEPT_TRAILER_KEYS = ['Branch', 'Kept-At', 'Records', 'Kept-Run', 'Worktree'];

/** The line without its preserved protocol names: the `X-` header prefix and the quoted trailer
 * keys, each only in its exact spelling. */
function withoutPreserved(content: string, uppercaseName: string, displayName: string): string {
	const trailers = KEPT_TRAILER_KEYS.map((key) => `'${displayName}-${key}'`);
	return [`X-${uppercaseName}`, ...trailers].reduce(
		(text, preserved) => text.replaceAll(preserved, ''),
		content,
	);
}

describe('display branding', () => {
	test('uses the lowercase product name outside preserved protocol headers', () => {
		const displayName = displayVariants[1] ?? '';
		const uppercaseName = displayVariants[0] ?? '';
		const unexpected = displayVariants.flatMap((variant) =>
			trackedMatches(variant).filter((match) => {
				const content = withoutPreserved(
					match.replace(/^.*?:\d+:/, ''),
					uppercaseName,
					displayName,
				);
				return new RegExp(`\\b${variant}\\b`).test(content);
			}),
		);

		expect(unexpected).toEqual([]);
	});
});
