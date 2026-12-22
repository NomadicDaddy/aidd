import { lstatSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

/** The backend that asked for a panel restart, as start:web is told it. */
export interface RestartRequester {
	/** The restart's id, a UUID; only the backend that issued it watches for its signal. */
	id: string;
	pid: number;
	/** The requester's process start id, so a reused pid is not taken for it. */
	startId: null | string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Restart ids are UUIDs, which is also what makes one safe to put in a file name. */
export function isRestartId(id: string): boolean {
	return UUID.test(id);
}

/** Every restart signal file in `logs/` starts with this; nothing else does. */
export const RESTART_SIGNAL_PREFIX = 'restart-handoff-';

/**
 * The file start:web creates once its frontend is ready, telling the backend that asked for the
 * restart to stop. A file in the checkout's logs/, not a request to the port, so it reaches that
 * backend whatever address it is bound to, and no other listener can receive it.
 */
export function restartSignalPath(logsDir: string, id: string): string {
	if (!isRestartId(id)) throw new Error(`restart id is not a UUID: ${id}`);
	return join(logsDir, `${RESTART_SIGNAL_PREFIX}${id}.go`);
}

function errorCode(err: unknown): string {
	return err instanceof Error && 'code' in err ? String(err.code) : String(err);
}

/** What removing a signal found: it was there and is now ours, it was not, or it could not be. */
export type SignalClaim = 'absent' | 'claimed' | 'not-a-file' | { error: string };

/**
 * Removes the signal at `path` in one step, and says who had it. Both sides claim it this way:
 * the backend to act on it, start:web to withdraw it after a timeout. Only one `unlink` can
 * succeed, so exactly one of them gets `claimed` and the other `absent`. Anything at the path
 * other than a plain file is left alone.
 */
export function claimRestartSignal(path: string): SignalClaim {
	try {
		if (!lstatSync(path).isFile()) return 'not-a-file';
		unlinkSync(path);
		return 'claimed';
	} catch (err) {
		const code = errorCode(err);
		return code === 'ENOENT' ? 'absent' : { error: code };
	}
}
