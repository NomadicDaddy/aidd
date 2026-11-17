export interface OutlineHeadingPosition {
	id: string;
	top: number;
}

/** Whether the document has enough sections for an on-page outline to be useful. */
export function shouldRenderDocsOutline(headingCount: number): boolean {
	return headingCount >= 2;
}

/**
 * Select the section owning the viewport's reading position.
 *
 * Until a heading crosses the activation line, the first heading owns it, so one entry is always
 * marked. That includes an article that fits the viewport without scrolling: it used to mark
 * nothing there, so the outline on the largest desk showed no current location at all.
 */
export function activeOutlineHeadingId(
	headings: readonly OutlineHeadingPosition[],
	activationOffset: number,
): null | string {
	const firstHeading = headings[0];
	if (firstHeading === undefined) return null;

	let activeId = firstHeading.id;
	for (const heading of headings) {
		if (heading.top > activationOffset) break;
		activeId = heading.id;
	}
	return activeId;
}
