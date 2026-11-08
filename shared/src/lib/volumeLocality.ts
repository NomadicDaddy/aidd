import { statfsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';

/**
 * Feature leases rely on "a file created before a directory listing appears in that listing".
 * That holds on a local filesystem, but not on SMB, whose clients cache directory listings. So the
 * lease service proves the git common directory is on a local volume before its first acquire, and
 * refuses otherwise. Anything this can't prove local is refused, failing closed.
 *
 * - Windows: a UNC path is refused. Otherwise the volume root from GetVolumePathNameW must have a
 *   GetDriveTypeW of fixed, removable or RAM disk. Remote, unknown and no-root drives are refused,
 *   as is any failure of the calls.
 * - Linux: statfs's type must be one of a few local filesystems. overlayfs is refused, because its
 *   upper layer could be anything (design revision 4).
 * - macOS: always refused, because nothing here can be tested on a Mac (Phillip #40091 on #40087).
 */

const DRIVE_REMOVABLE = 2;
const DRIVE_FIXED = 3;
const DRIVE_RAMDISK = 6;
const LOCAL_DRIVE_TYPES = new Set([DRIVE_FIXED, DRIVE_RAMDISK, DRIVE_REMOVABLE]);

/** statfs f_type magic numbers for the local filesystems a lease may live on. */
const LINUX_LOCAL_FILESYSTEMS = new Map<number, string>([
	[0x01021994, 'tmpfs'],
	[0x2fc12fc1, 'zfs'],
	[0x58465342, 'xfs'],
	[0x9123683e, 'btrfs'],
	[0xef53, 'ext2/3/4'],
	[0xf2f52010, 'f2fs'],
]);

const MAX_PATH_CHARS = 1024;

interface VolumeApi {
	GetDriveTypeW: (root: Uint8Array) => number;
	GetVolumePathNameW: (path: Uint8Array, out: Uint8Array, length: number) => number;
}

let volumeApi: null | undefined | VolumeApi;

async function loadVolumeApi(): Promise<null | VolumeApi> {
	if (volumeApi !== undefined) return volumeApi;
	try {
		const { dlopen, FFIType } = await import('bun:ffi');
		const lib = dlopen('kernel32.dll', {
			GetDriveTypeW: { args: [FFIType.ptr], returns: FFIType.u32 },
			GetVolumePathNameW: {
				args: [FFIType.ptr, FFIType.ptr, FFIType.u32],
				returns: FFIType.i32,
			},
		});
		volumeApi = lib.symbols as unknown as VolumeApi;
	} catch {
		volumeApi = null;
	}
	return volumeApi;
}

function wide(text: string): Uint8Array {
	return new Uint8Array(Buffer.from(`${text}\0`, 'utf16le'));
}

async function windowsRefusal(path: string): Promise<string | undefined> {
	if (path.startsWith('\\\\')) return `the lease directory is on a network path (${path})`;
	const api = await loadVolumeApi();
	if (api === null) return "the volume's type can't be read (kernel32 unavailable)";
	const out = new Uint8Array(MAX_PATH_CHARS * 2);
	if (api.GetVolumePathNameW(wide(path), out, MAX_PATH_CHARS) === 0) {
		return `the volume root of ${path} can't be read`;
	}
	const root = Buffer.from(out).toString('utf16le').split('\0')[0] ?? '';
	if (root.startsWith('\\\\')) return `the lease directory is on a network path (${root})`;
	const type = api.GetDriveTypeW(wide(root));
	return LOCAL_DRIVE_TYPES.has(type)
		? undefined
		: `the lease directory's drive ${root} isn't a local disk (drive type ${String(type)})`;
}

function linuxRefusal(path: string): string | undefined {
	let type: number;
	try {
		// Unsigned: btrfs, zfs and f2fs magics are above 2^31, and a signed f_type would read them
		// as negative and refuse them (Morticia #40150, L-1).
		type = statfsSync(path).type >>> 0;
	} catch {
		return `the filesystem type of ${path} can't be read`;
	}
	return LINUX_LOCAL_FILESYSTEMS.has(type)
		? undefined
		: `the lease directory's filesystem (type 0x${type.toString(16)}) isn't one known to be local`;
}

/**
 * Why leases can't be used for `dir`, or undefined when its volume is proven local. `dir` must
 * exist; it is resolved with realpath first, so a junction or symlink is judged by its target.
 */
export async function volumeLocalityRefusal(
	dir: string,
	platform: NodeJS.Platform = process.platform,
): Promise<string | undefined> {
	if (platform === 'darwin') return "volume locality can't be verified on macOS";
	let resolved: string;
	try {
		resolved = await realpath(dir);
	} catch {
		return `the lease directory's parent ${dir} can't be resolved`;
	}
	if (platform === 'win32') return windowsRefusal(resolved);
	if (platform === 'linux') return linuxRefusal(resolved);
	return `volume locality can't be verified on ${platform}`;
}
