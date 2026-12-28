import { randomUUID } from 'node:crypto';
import { appendFileSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

/** What a journal read found: the latest gap, and whether any of it could not be trusted. */
export interface JournalRead {
	/** An unreadable file, or a line that is not a whole epoch-ms value ending in a newline. */
	corrupt: boolean;
	latest: null | number;
}

/** A boot's claim on the journal: the files it read, kept until its advance has committed. */
export interface JournalClaim {
	files: string[];
	read: JournalRead;
}

const RECOVERING = '.recovering-';
const EMPTY: JournalRead = { corrupt: false, latest: null };
const UNREADABLE: JournalRead = { corrupt: true, latest: null };

function isMissing(err: unknown): boolean {
	return err instanceof Error && 'code' in err && err.code === 'ENOENT';
}

function merge(a: JournalRead, b: JournalRead): JournalRead {
	const gaps = [a.latest, b.latest].filter((gap): gap is number => gap !== null);
	return { corrupt: a.corrupt || b.corrupt, latest: gaps.length > 0 ? Math.max(...gaps) : null };
}

function parse(text: string): JournalRead {
	const lines = text.split('\n');
	// Every append ends in a newline, so anything after the last one is a torn write.
	const torn = lines.pop() !== '';
	let read: JournalRead = { corrupt: torn, latest: null };
	for (const line of lines) {
		const gap = /^\d+$/.test(line) ? Number(line) : Number.NaN;
		read = Number.isSafeInteger(gap)
			? merge(read, { corrupt: false, latest: gap })
			: { ...read, corrupt: true };
	}
	return read;
}

function readFile(path: string): JournalRead {
	try {
		return parse(readFileSync(path, 'utf8'));
	} catch (err) {
		return isMissing(err) ? EMPTY : UNREADABLE;
	}
}

// The durable half of telemetry coverage that survives the database: a gap lands here when its
// marker write fails, and every recording after the seal writes its intent here first. A boot
// claims the journal by renaming it, so an old process still appending starts a fresh live file
// that this boot's reads fence on, and a claim left by an interrupted boot is read again.
export class GapJournal {
	private readonly path: string;

	constructor(path: string) {
		this.path = path;
	}

	/**
	 * Append one gap synchronously.
	 * @param gap The boundary the gap needs, epoch ms.
	 * @throws When the file can't be written; the caller logs the residual.
	 */
	append(gap: number): void {
		appendFileSync(this.path, `${gap}\n`);
	}

	/**
	 * At boot: rename the live journal to a recovery name and read it with any earlier claim.
	 * @returns The files read and what they hold.
	 */
	claim(): JournalClaim {
		let read = EMPTY;
		try {
			// A rename replaces a file of the same name, so no two claims may ever share one.
			renameSync(this.path, `${this.path}${RECOVERING}${randomUUID()}`);
		} catch (err) {
			// A rename that fails for any reason but absence leaves its gaps unread.
			if (!isMissing(err)) read = UNREADABLE;
		}
		let files: string[] = [];
		try {
			const prefix = `${basename(this.path)}${RECOVERING}`;
			files = readdirSync(dirname(this.path))
				.filter((name) => name.startsWith(prefix))
				.map((name) => join(dirname(this.path), name));
		} catch (err) {
			if (!isMissing(err)) read = UNREADABLE;
		}
		for (const file of files) read = merge(read, readFile(file));
		return { files, read };
	}

	/**
	 * Read the live journal: appends since this boot's claim, by this process or an old one.
	 * @returns What it holds.
	 */
	readLive(): JournalRead {
		return readFile(this.path);
	}

	/**
	 * After the boot's advance has committed: delete the files it claimed. A file left behind is
	 * read again next boot, which only repeats an advance.
	 * @param files The claim's files.
	 */
	release(files: string[]): void {
		for (const file of files) rmSync(file, { force: true });
	}
}
