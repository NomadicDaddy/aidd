import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

// Jimmy's UI review (#104919, #104925): the ring drew the seven stages, which deferrals settle, so
// a complete checklist at 11/38 showed a full green ring around "29%", and every settled stage wore
// a green "complete" badge over its deferrals. The ring now draws the centre's figure, covered of
// applicable, and green on the ring or a stage means every applicable item there is fresh.
const FRONTEND = resolve(import.meta.dir, '../../frontend');

interface Rendered {
	rings: Record<string, string>;
	tones: Record<string, string>;
}

function render(): Rendered {
	const script = String.raw`
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MaturityRing } from './src/components/shared/MaturityRing.tsx';
import { stageTone } from './src/pages/projects/detail/maturityOverviewUtils.ts';

const counts = (o) => ({ applicable: 0, covered: 0, deferred: 0, fresh: 0, missing: 0, notApplicable: 0, stale: 0, ...o });
const ring = (state, coverage, percent) =>
	renderToStaticMarkup(h(MaturityRing, { maturity: { coverage, percent, state }, showCenterLabel: true }));
const row = (status, required = true) => ({ required, status });
const stage = (status, artifacts) => ({ artifacts, status });

console.log(JSON.stringify({
	rings: {
		completeDeferred: ring('complete', counts({ applicable: 38, covered: 11, deferred: 27, fresh: 10, stale: 1 }), 29),
		completeFresh: ring('complete', counts({ applicable: 3, covered: 3, fresh: 3 }), 100),
		gap: ring('gap', counts({ applicable: 36, covered: 9, fresh: 8, stale: 1, missing: 27 }), 25),
		none: ring('gap', counts({ applicable: 10, missing: 10 }), 0),
		unavailable: ring('unavailable', counts({}), 0),
	},
	tones: {
		allFresh: stageTone(stage('complete', [row('fresh'), row('fresh'), row('missing', false)])),
		allSkipped: stageTone(stage('complete', [row('skipped'), row('skipped')])),
		deferred: stageTone(stage('complete', [row('fresh'), row('deferred')])),
		empty: stageTone(stage('empty', [row('missing')])),
		partial: stageTone(stage('partial', [row('fresh'), row('missing')])),
		stale: stageTone(stage('complete', [row('fresh'), row('stale')])),
	},
}));
`;
	const result = Bun.spawnSync([process.execPath, '-e', script], {
		cwd: FRONTEND,
		stderr: 'pipe',
		stdout: 'pipe',
		windowsHide: true,
	});
	if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return JSON.parse(new TextDecoder().decode(result.stdout)) as Rendered;
}

const { rings, tones } = render();

/** The arc element's markup, found by its data attribute. */
function arc(html = ''): string {
	return /<(?:path|circle)[^>]*data-coverage-arc="[^"]*"[^>]*>/u.exec(html)?.[0] ?? '';
}

describe('the maturity ring', () => {
	test('draws the figure in its centre, not the stages', () => {
		expect(arc(rings.completeDeferred)).toContain('data-coverage-arc="29"');
		expect(rings.completeDeferred).toContain('>29%<');
		expect(arc(rings.gap)).toContain('data-coverage-arc="25"');
		expect(arc(rings.completeFresh)).toContain('data-coverage-arc="100"');
		// No stage segments, so no stage titles.
		expect(rings.completeDeferred).not.toContain('<title>');
	});

	test('is green only when every applicable item is fresh', () => {
		expect(arc(rings.completeFresh)).toContain('stroke-emerald-500');
		for (const html of [rings.completeDeferred, rings.gap]) {
			expect(arc(html)).not.toContain('emerald');
			expect(arc(html)).toContain('stroke-muted-foreground');
		}
	});

	test('draws no arc with nothing covered, or no score', () => {
		expect(arc(rings.none)).toBe('');
		expect(arc(rings.unavailable)).toBe('');
	});
});

describe('a stage badge', () => {
	test('is green for a complete stage only when every applicable required row is fresh', () => {
		expect(tones.allFresh).toBe('emerald');
		expect(tones.deferred).toBe('neutral');
		expect(tones.stale).toBe('neutral');
		// Nothing applicable: settled, but nothing is evidenced.
		expect(tones.allSkipped).toBe('neutral');
	});

	test('keeps teal for progress and neutral for an untouched stage', () => {
		expect(tones.partial).toBe('teal');
		expect(tones.empty).toBe('neutral');
	});
});
