import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { ViewportArg } from './crawltest-types.ts';

export function getVersionedScreenshotDir(baseDir: string, rootDir: string): string {
	try {
		const manifest = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8')) as {
			version?: unknown;
		};
		if (typeof manifest.version !== 'string' || manifest.version.trim().length === 0) {
			return baseDir;
		}
		return join(baseDir, `v${manifest.version}`);
	} catch {
		return baseDir;
	}
}

/**
 * Names are lowercase, because Windows treats names that differ only in case as one file. A route
 * with capital letters gets a short hash, so `?project=D:\app` and `?project=d:\app` stay two.
 */
export function screenshotFilename(route: string, viewport: ViewportArg): string {
	const routeName = route.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
	const hasCapitals = /[A-Z]/.test(route.replace(/%[0-9A-F]{2}/gi, ''));
	const suffix = hasCapitals
		? `-${createHash('sha256').update(route).digest('hex').slice(0, 8)}`
		: '';
	const baseName = routeName.length > 0 ? `${routeName.toLowerCase()}${suffix}` : 'root';
	return viewport === 'desktop' ? `${baseName}.png` : `${viewport}-${baseName}.png`;
}
