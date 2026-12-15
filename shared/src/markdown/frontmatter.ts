export interface YamlFrontmatter {
	contentStart: number;
	values: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function yamlFrontmatterFrom(body: string): YamlFrontmatter {
	if (!body.startsWith('---')) {
		throw new Error('Markdown content must begin with YAML frontmatter');
	}
	const match = body.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
	if (!match?.[1]) throw new Error('Markdown content has malformed YAML frontmatter');
	let parsed: unknown;
	try {
		parsed = Bun.YAML.parse(match[1]);
	} catch (error) {
		throw new Error(
			`Markdown content has invalid YAML frontmatter: ${
				error instanceof Error ? error.message : String(error)
			}`,
			{ cause: error },
		);
	}
	if (!isRecord(parsed)) throw new Error('Markdown frontmatter must be a YAML mapping');
	return { contentStart: match[0].length, values: parsed };
}

/** Optional frontmatter's string values, or why a frontmatter block that is there can't be read. */
export type OptionalFrontmatter = { error: string } | { values: Record<string, string> };

/**
 * The string values of a body's frontmatter, when it has one. A body whose first line is not a
 * standalone `---` has none, so a Markdown file that merely opens with a longer rule or a dashed
 * line reads as `{ values: {} }`. A block that is there but doesn't parse, or isn't a mapping, is
 * an `{ error }` naming why, never an empty result.
 */
export function optionalFrontmatterStrings(body: string): OptionalFrontmatter {
	if (!/^---\r?\n/.test(body)) return { values: {} };
	try {
		const { values } = yamlFrontmatterFrom(body);
		return {
			values: Object.fromEntries(
				Object.entries(values).flatMap(([key, value]) =>
					typeof value === 'string' ? [[key, value]] : [],
				),
			),
		};
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}
