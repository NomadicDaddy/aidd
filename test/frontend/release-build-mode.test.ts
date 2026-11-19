import { describe, expect, test } from 'bun:test';

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { env } from 'node:process';

import { releaseBuildPlugin } from '../../frontend/releaseBuildPlugin.ts';
import { testTempDirSync } from '../_helpers/temp.ts';

// release-build.json used to say 'production' whatever React build Vite emitted, so a development
// bundle labelled itself production and the mode could not expose it
// (frontend-build-output-gates clause 13).

/** Runs the plugin's two build hooks under one NODE_ENV and returns the recorded mode. */
function recordedMode(nodeEnv: string | undefined): unknown {
	const dir = testTempDirSync('release-build-mode-');
	writeFileSync(join(dir, 'index.js'), 'export {}');
	// releaseVersion reads the root manifest.
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.0.0' }));
	const plugin = releaseBuildPlugin(dir) as unknown as {
		buildStart: () => void;
		writeBundle: (options: { dir: string }, bundle: Record<string, unknown>) => void;
	};
	const previous = env.NODE_ENV;
	try {
		if (nodeEnv === undefined) delete env.NODE_ENV;
		else env.NODE_ENV = nodeEnv;
		plugin.buildStart();
	} finally {
		if (previous === undefined) delete env.NODE_ENV;
		else env.NODE_ENV = previous;
	}
	plugin.writeBundle({ dir }, { 'index.js': {} });
	return (JSON.parse(readFileSync(join(dir, 'release-build.json'), 'utf8')) as { mode: unknown })
		.mode;
}

describe('release-build.json records the React build that was emitted', () => {
	test('a development build says development', () => {
		expect(recordedMode('development')).toBe('development');
	});

	test('a production build says production', () => {
		expect(recordedMode('production')).toBe('production');
	});

	test('an unknown mode is recorded as unknown, never as production', () => {
		expect(recordedMode(undefined)).toBeNull();
	});
});
