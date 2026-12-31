/** Two texts cut into what they share at both ends and what differs between. */
export interface ChangedPart {
	after: string;
	before: string;
	end: string;
	start: string;
}

/** Whole words only, so that a changed word is marked as one. */
export function changedPart(before: string, after: string): ChangedPart {
	const [old, now] = [before.split(/(\s+)/u), after.split(/(\s+)/u)];
	const shorter = Math.min(old.length, now.length);
	let start = 0;
	while (start < shorter && old[start] === now[start]) start += 1;
	let end = 0;
	while (end < shorter - start && old.at(-1 - end) === now.at(-1 - end)) end += 1;
	return {
		after: now.slice(start, now.length - end).join(''),
		before: old.slice(start, old.length - end).join(''),
		end: old.slice(old.length - end).join(''),
		start: old.slice(0, start).join(''),
	};
}
