import { configSchema } from '../../../shared/src/config/schema.ts';

/**
 * What a schema path of the aidd user config may print without disclosing anything
 * (credential-disclosure-judges-printed-output): the key names of an object, a boolean, or the
 * web port. Every other leaf, including every string (authToken, apiKey, baseUrl, paths) and every
 * z.record id, is not printable, so an inspection that prints one stays flagged.
 */
export type PrintableNode =
	{ keys: ReadonlySet<string>; kind: 'object' } | { kind: 'boolean' } | { kind: 'port' };

/** The part of a zod v4 schema node this walk reads. `shared` owns zod, so it is typed here. */
interface SchemaNode {
	def: { innerType?: SchemaNode; type: string };
	shape?: Record<string, SchemaNode>;
}

const WRAPPERS = new Set(['default', 'nullable', 'optional', 'prefault', 'readonly']);

/** The node under optional, nullable and default wrappers, which change no printed shape. */
function unwrapped(node: SchemaNode): SchemaNode {
	let current = node;
	while (WRAPPERS.has(current.def.type) && current.def.innerType) current = current.def.innerType;
	return current;
}

/**
 * The printable node at a path of the config schema, or undefined when the path is unknown, runs
 * through a record, or ends at anything but an object, a boolean or web.port.
 * @param path The object keys from the config root, e.g. ['web', 'port'].
 * @returns The node, or undefined.
 */
export function printableNodeAt(path: readonly string[]): PrintableNode | undefined {
	let node = unwrapped(configSchema as unknown as SchemaNode);
	for (const key of path) {
		if (node.def.type !== 'object' || !node.shape || !Object.hasOwn(node.shape, key))
			return undefined;
		node = unwrapped(node.shape[key]!);
	}
	if (node.def.type === 'object' && node.shape)
		return { keys: new Set(Object.keys(node.shape)), kind: 'object' };
	if (node.def.type === 'boolean') return { kind: 'boolean' };
	if (node.def.type === 'number' && path.join('.') === 'web.port') return { kind: 'port' };
	return undefined;
}
