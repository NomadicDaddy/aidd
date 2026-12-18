import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';

import type { ReleaseEvidence, ReleaseTag } from '../../frontend/src/api/types.ts';

import {
	RELEASE_EVIDENCE_SCOPE,
	releaseEvidenceLines,
} from '../../frontend/src/pages/projects/detail/releaseEvidenceLines.ts';

// maturity-release-evidence-stage: the detail lines say what the local tags point at and never
// claim a revision shipped, was distributed or is deployed.
const FRONTEND = resolve(import.meta.dir, '../../frontend');

const version: ReleaseTag = {
	commit: 'abc1234def5678',
	date: '2026-11-30T12:00:00+00:00',
	distance: 14,
	kind: 'annotated',
	position: 'before',
	tag: 'v1.2.0',
};

const deployment: ReleaseTag = {
	commit: 'def5678abc1234',
	date: '2026-12-01T10:15:00+00:00',
	distance: 0,
	kind: 'lightweight',
	position: 'at-head',
	tag: 'deploy-20261201-101500',
};

function readEvidence(v: null | ReleaseTag, d: null | ReleaseTag): ReleaseEvidence {
	return { deployment: d, head: 'f00ba12', status: 'read', version: v };
}

describe('release evidence lines', () => {
	test('name each tag, its commit, its kind of date and its place against HEAD', () => {
		expect(releaseEvidenceLines(readEvidence(version, deployment), true)).toEqual([
			'Local version tag v1.2.0 (abc1234, tagged 2026-11-30): 14 commits before HEAD.',
			'Local deployment tag deploy-20261201-101500 (def5678, commit dated 2026-12-01): at HEAD. The deploy recipe writes this marker; it does not show what is running.',
		]);
	});

	test('after, diverged and unknown positions claim only what git established', () => {
		const line = (tag: ReleaseTag): string =>
			releaseEvidenceLines(readEvidence(tag, null), false)[0] ?? '';
		expect(line({ ...version, distance: 1, position: 'after' })).toContain(
			'1 commit after HEAD',
		);
		expect(line({ ...version, distance: null, position: 'diverged' })).toContain(
			'on a different line of history from HEAD',
		);
		const unknown = line({ ...version, distance: null, position: 'unknown' });
		expect(unknown).toContain('is not known (shallow or incomplete history)');
		expect(unknown).not.toMatch(/before|after|diverge|different line/);
	});

	test('missing tags: a deployment is expected only where the profile deploys', () => {
		expect(releaseEvidenceLines(readEvidence(null, null), true)).toEqual([
			'No local version tag (vX.Y.Z).',
			'No local deployment tag (deploy-YYYYMMDD-HHMMSS).',
		]);
		expect(releaseEvidenceLines(readEvidence(null, null), false)).toEqual([
			'No local version tag (vX.Y.Z).',
			'No deployment expected.',
		]);
	});

	test('a failed lookup says the tags could not be read, never that there are none', () => {
		const lines = releaseEvidenceLines({ reason: 'timed-out', status: 'unavailable' }, true);
		expect(lines).toEqual(["Couldn't read local tags: git did not answer in time."]);
		expect(lines.join(' ')).not.toContain('No local');
	});

	test('no line claims shipped, released, distributed or deployed', () => {
		const all = [
			...releaseEvidenceLines(readEvidence(version, deployment), true),
			...releaseEvidenceLines(readEvidence(null, null), false),
			RELEASE_EVIDENCE_SCOPE,
		].join(' ');
		expect(all).not.toMatch(/\bshipped\b|\breleased\b|\bis deployed\b|\bwas distributed\b/i);
	});

	test('the stage block shows the lines under Release evidence only', () => {
		const script = String.raw`
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MaturityStageBlock } from './src/pages/projects/detail/MaturityStageBlock.tsx';

const evidence = { deployment: null, head: 'f00ba12', status: 'read', version: {
	commit: 'abc1234def5678', date: '2026-11-30T12:00:00+00:00', distance: 0, kind: 'annotated',
	position: 'at-head', tag: 'v1.2.0' } };
const stage = (id, label) => ({ artifacts: [], complete: 0, deferred: 0, description: label,
	id, label, notApplicable: 0, order: 7, required: 0, status: 'complete' });
const block = (id, label) => renderToStaticMarkup(h(MaturityStageBlock, {
	auditProfileLabel: null, disabled: false, expanded: true, hasOverallAction: false,
	isAuditStage: false, onRunAudit: () => {}, onToggle: () => {}, onToggleSkip: () => {},
	release: { deploymentExpected: false, evidence }, stage: stage(id, label) }));
console.log(JSON.stringify({ audited: block('audited', 'Audited'),
	shipped: block('shipped', 'Release evidence') }));
`;
		const result = Bun.spawnSync([process.execPath, '-e', script], {
			cwd: FRONTEND,
			stderr: 'pipe',
			stdout: 'pipe',
			windowsHide: true,
		});
		if (result.exitCode !== 0) throw new Error(new TextDecoder().decode(result.stderr));
		const html = JSON.parse(new TextDecoder().decode(result.stdout)) as Record<string, string>;
		expect(html.shipped).toContain(
			'Local version tag v1.2.0 (abc1234, tagged 2026-11-30): at HEAD.',
		);
		expect(html.shipped).toContain('No deployment expected.');
		expect(html.shipped).toContain('Read from local tags only.');
		expect(html.audited).not.toContain('Local version tag');
		expect(html.audited).not.toContain('Read from local tags only.');
	});
});
