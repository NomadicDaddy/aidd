import {
	DOC_SECTIONS,
	DOCS_SIDEBAR_GROUPS,
	type DocSection,
	docSectionBySlug,
} from '../../components/shared/docs/docs-manifest.ts';

interface DocsNeighbors {
	next: DocSection | undefined;
	previous: DocSection | undefined;
}

/** The documentation-owned corpus the rail lists and the pager walks (in-app-docs clauses 32, 42). */
const RAIL_SLUGS: ReadonlySet<string> = new Set(
	DOCS_SIDEBAR_GROUPS.flatMap((group) => [...group.slugs]),
);

export function docsNeighbors(slug: string): DocsNeighbors {
	const visibleSections = DOC_SECTIONS.filter((section) => RAIL_SLUGS.has(section.slug));
	const index = visibleSections.findIndex((section) => section.slug === slug);
	if (index === -1) return { next: undefined, previous: undefined };
	return {
		next: visibleSections[index + 1],
		previous: visibleSections[index - 1],
	};
}

/**
 * The open document when the rail does not list it: a page document (projects, runs, skills…) or
 * profile-matrix, all outside the rail's corpus. Derived from corpus membership, not from which
 * documents have a route, so a routeless document such as profile-matrix still gets its current row
 * (Roger #53925). Unknown slugs have no section and get nothing.
 */
export function offRailDocument(slug: string): DocSection | undefined {
	return RAIL_SLUGS.has(slug) ? undefined : docSectionBySlug(slug);
}
