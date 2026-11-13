/**
 * Reading a size-budget file for a build-output gate.
 *
 * The critical-path and minification gates each compared the build against a JSON budget, and
 * each read it with an unchecked cast. A missing file was reported as a skip that passed, and an
 * empty or partial object compared every size against `undefined`, which is never exceeded. So a
 * gate whose whole job is to hold a size limit reported green while holding none. A budget is now
 * read only when every field it must carry is a positive integer; anything else is a finding with
 * a reason, and creating or rewriting the file stays the gate's explicit `--update-budget` mode.
 */
import { existsSync, readFileSync } from 'node:fs';

export type BudgetRead<K extends string> = { budget: Record<K, number> } | { error: string };

function describe(value: unknown): string {
	return value === undefined ? 'nothing' : JSON.stringify(value);
}

/**
 * @param path The budget file.
 * @param fields Every limit the budget must state.
 * @returns The budget, or why it can't be used.
 */
export function readBudgetFile<K extends string>(
	path: string,
	fields: readonly K[],
): BudgetRead<K> {
	if (!existsSync(path)) return { error: `${path} does not exist` };
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(path, 'utf-8'));
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		return { error: `${path} is not valid JSON (${reason})` };
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
		return { error: `${path} must hold a JSON object` };
	}
	const entries: [K, number][] = [];
	const problems: string[] = [];
	for (const field of fields) {
		const value: unknown = Reflect.get(parsed, field);
		if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
			entries.push([field, value]);
		} else {
			problems.push(`${field} must be a positive integer, found ${describe(value)}`);
		}
	}
	if (problems.length > 0) return { error: `${path}: ${problems.join('; ')}` };
	return { budget: Object.fromEntries(entries) as Record<K, number> };
}
