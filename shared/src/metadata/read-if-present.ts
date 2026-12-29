import { readFile } from 'node:fs/promises';

/** A file's text, or null when it does not exist. Any other read error is raised. */
export async function readTextIfPresent(path: string): Promise<null | string> {
	try {
		return await readFile(path, 'utf8');
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw err;
	}
}

/** A file's JSON, or null when the file does not exist or does not parse. */
export async function readJsonIfPresent<T>(path: string): Promise<null | T> {
	const text = await readTextIfPresent(path);
	if (text === null) return null;
	try {
		return JSON.parse(text) as T;
	} catch {
		return null;
	}
}
