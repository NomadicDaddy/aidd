// What a planned file change writes, for the reviewer who passes or refuses it: every changed
// field with its whole new value (records-check-only-shows-values-and-pins-time). Values print as
// JSON.stringify gives them, so a control character in a note shows escaped, never raw.
import { isDeepStrictEqual } from 'node:util';

import type { FileChange } from './types.ts';

type JsonObject = Record<string, unknown>;

/** A key that prints bare in a path; any other is quoted, so no two paths print alike. */
const PLAIN_SEGMENT = /^[A-Za-z0-9_-]+$/u;

/** Printed when the bytes change but no value does, so a new hash never goes unexplained. */
const FORMAT_ONLY = 'no value changed; formatting or key order differs';

function isObject(value: unknown): value is JsonObject {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseJson(text: string): unknown {
	try {
		return JSON.parse(text) as unknown;
	} catch {
		return undefined;
	}
}

/** `parent.key` for a plain key, `parent["key"]` for any other (a dot, a control character). */
function childPath(parent: string, key: string): string {
	if (!PLAIN_SEGMENT.test(key)) return `${parent}[${JSON.stringify(key)}]`;
	return parent === '' ? key : `${parent}.${key}`;
}

/**
 * The changed paths between two objects, by their own keys only. An object on both sides is
 * compared key by key, so one roadmap mapping prints as `features.<id>`, not the whole map; any
 * other changed value prints whole, a record's full `notes` array included.
 */
function fieldLines(before: JsonObject, after: JsonObject, parent = ''): string[] {
	const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
	const changed = keys
		.filter((key) => Object.hasOwn(after, key))
		.flatMap((key) => keyLines(before, after, key, childPath(parent, key)));
	const removed = keys
		.filter((key) => !Object.hasOwn(after, key))
		.map((key) => `removed ${childPath(parent, key)}`);
	return [...changed, ...removed];
}

/** One key present after the change: nothing if unchanged, its paths if an object on both sides. */
function keyLines(before: JsonObject, after: JsonObject, key: string, path: string): string[] {
	const next = after[key];
	// A key new to this change prints whole, even where an inherited property shares its name.
	if (!Object.hasOwn(before, key)) return [`${path} = ${JSON.stringify(next)}`];
	const old = before[key];
	if (isObject(old) && isObject(next)) return fieldLines(old, next, path);
	return isDeepStrictEqual(old, next) ? [] : [`${path} = ${JSON.stringify(next)}`];
}

function nonEmptyLines(text: string): string[] {
	return text.split('\n').filter((line) => line !== '');
}

/** An append: the old bytes end a line (or are empty) and the new bytes start with them. */
function isAppend(before: Buffer, next: Buffer): boolean {
	const endsLine = before.length === 0 || before[before.length - 1] === 0x0a;
	return (
		endsLine && next.length >= before.length && next.subarray(0, before.length).equals(before)
	);
}

/** A ledger change: the appended lines when it is an append, else its whole new content. */
function ledgerLines(before: Buffer | null, after: string): string[] {
	const appended = (text: string): string[] => nonEmptyLines(text).map((line) => `+ ${line}`);
	if (before === null) return ['created', ...appended(after)];
	const next = Buffer.from(after, 'utf8');
	if (isAppend(before, next)) return appended(next.subarray(before.length).toString('utf8'));
	return ['changed, whole new content:', ...nonEmptyLines(after)];
}

function jsonLines(before: Buffer | null, after: string): string[] {
	const next = parseJson(after);
	const old = before === null ? {} : parseJson(before.toString('utf8'));
	if (!isObject(next) || !isObject(old)) return [`whole new content = ${JSON.stringify(after)}`];
	if (before === null) return ['created', ...fieldLines({}, next)];
	const lines = fieldLines(old, next);
	return lines.length > 0 ? lines : [FORMAT_ONLY];
}

/** The lines that show exactly what one planned file change writes. */
export function describeChange(change: FileChange): string[] {
	if (change.after === null) return ['removed'];
	if (change.path.endsWith('.jsonl')) return ledgerLines(change.before, change.after);
	return jsonLines(change.before, change.after);
}
