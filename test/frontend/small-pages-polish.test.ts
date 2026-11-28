import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '../..');

function read(path: string): Promise<string> {
	return Bun.file(join(ROOT, path)).text();
}

describe('the docs rail groups in the accessibility tree, not just on screen', () => {
	test('one nav per documentation-owned group without mirroring the shell rail', async () => {
		const docs = await read('frontend/src/pages/docs/DocsSidebar.tsx');
		const manifest = await read('frontend/src/components/shared/docs/docs-manifest.ts');

		// Guides and Reference are documentation concepts. The shell remains the sole owner of its
		// Overview, Activity, Catalog, and System groups and their destination labels.
		expect(manifest).toContain(
			"{ label: 'Guides', slugs: ['getting-started', 'manage-an-application', 'pipelines'] }",
		);
		expect(manifest).toContain("{ label: 'Reference', slugs: ['faq', 'glossary'] }");
		// Two landmarks in source: one per group inside the group map, and one uncaptioned
		// current-document nav that renders only while an off-rail document is open (in-app-docs
		// clauses 25, 32, 38; remediation-20261105-docs-sidebar-design-sweep). It is not a group.
		expect(docs.match(/<nav\s+aria-label=/g)).toHaveLength(2);
		expect(docs).toContain('DOCS_SIDEBAR_GROUPS.map((group)');
		expect(docs.lastIndexOf('<nav')).toBeGreaterThan(docs.indexOf('DOCS_SIDEBAR_GROUPS.map'));
		expect(docs).toContain('const current = offRailDocument(');
		expect(docs).toMatch(/\{current \? \(\s*<nav aria-label=\{instance \? `Current document/);
	});

	test('the two simultaneous copies stay distinguishable', async () => {
		const docs = await read('frontend/src/pages/docs/DocsSidebar.tsx');
		const navigation = await read('frontend/src/pages/docs/DocsNavigationRail.tsx');

		// The page renders the compact disclosure and the wide sidebar at once. The qualifier has
		// to compose with the group name rather than replace it —
		// duplicate landmark names are as unhelpful as none.
		expect(docs).toContain(
			'aria-label={instance ? `${group.label} (${instance})` : group.label}',
		);
		expect(navigation).toContain('<DocsSidebar instance="compact" />');
		expect(navigation).toContain('<DocsSidebar framed />');
	});
});

describe('punctuation stays against a glyph', () => {
	test('no padded inline chip is followed by punctuation', async () => {
		const offenders: string[] = [];

		for await (const relative of new Bun.Glob('frontend/src/**/*.tsx').scan(ROOT)) {
			const file = relative.replaceAll('\\', '/');
			const source = await read(file);
			// A chip with horizontal padding, then a full stop. The stop lands outside the chip's
			// box and floats ~5px clear of the text it belongs to, reading as a stray mark.
			for (const [match] of source.matchAll(
				/<code className="[^"]*px-[^"]*">[\s\S]{0,160}?<\/code>\s*[.,;:!?](?=\s|$)/g,
			)) {
				offenders.push(`${file}: ${match.slice(-40).replaceAll('\n', ' ')}`);
			}
		}
		expect(offenders).toEqual([]);
	});

	test('the 404 sentence ends on prose rather than on the path chip', async () => {
		const page = await read('frontend/src/pages/notFound/NotFoundPage.tsx');

		expect(page).toContain('No page is registered at');
		expect(page).toContain('on this instance.');
	});
});
