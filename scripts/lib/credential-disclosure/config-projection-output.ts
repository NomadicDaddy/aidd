import type { Projection } from './config-projection.ts';

/**
 * Whether a printed value is exactly what its projection allows: key names of the projected object
 * (no other string), a boolean at a boolean field, an integer port from 1 to 65535 at web.port, or
 * null where a field was absent. An object prints only the fields the script named, each checked at
 * its own path. Anything else, a string in a value position above all, fails closed.
 * @param projection What the script projected.
 * @param value The parsed output.
 * @returns True only when every part of the value fits.
 */
export function valueMatches(projection: Projection, value: unknown): boolean {
	if (projection.kind === 'keys') {
		const keys = projection.node.keys;
		return (
			Array.isArray(value) &&
			value.every((item) => typeof item === 'string' && keys.has(item))
		);
	}
	if (projection.kind === 'leaf') {
		if (value === null) return true;
		if (projection.node.kind === 'boolean') return typeof value === 'boolean';
		return Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 65535;
	}
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
	return Object.entries(value).every(([key, field]) => {
		const expected = projection.fields.get(key);
		return expected !== undefined && valueMatches(expected, field);
	});
}
