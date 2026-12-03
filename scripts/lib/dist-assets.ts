/**
 * Whether a built panel under `frontend/dist/` is whole: the check postinstall uses to decide a
 * rebuild and check:source-install uses to verify a fresh install. It lives apart from
 * postinstall.ts so the gate reaches no install-time `[SKIP]` it does not print itself.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Local files `index.html` points at that are not on disk.
 *
 * A build that emitted an entry chunk and then failed leaves an index referencing assets that were
 * never written, which looks identical to a good build until the browser 404s.
 */
export function findMissingDistAssets(distDir: string): string[] {
	const indexPath = join(distDir, 'index.html');
	if (!existsSync(indexPath)) return ['index.html'];

	const html = readFileSync(indexPath, 'utf8');
	const missing: string[] = [];
	for (const match of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
		const reference = match[1]!;
		if (!reference.startsWith('/') && !reference.startsWith('./')) continue;
		const relativePath = reference.split(/[#?]/)[0]!.replace(/^\.?\//, '');
		if (relativePath === '') continue;
		if (!existsSync(join(distDir, relativePath))) missing.push(relativePath);
	}
	return missing;
}
