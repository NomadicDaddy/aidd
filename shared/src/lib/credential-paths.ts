import { existsSync, realpathSync } from 'node:fs';

/**
 * Credential stores by path. The retrospective disclosure scanner reads commands with these, and
 * the agent's tools refuse to read a store before its content can reach a provider.
 */

/** A store's full file name: what follows must end the word, so `.example` and `.schema` do not. */
function store(path: string): RegExp {
	return new RegExp(path + String.raw`(?=$|[\s"'\`)>|;&])`, 'i');
}

/** Credential stores, excluding project configuration and committed dotenv templates. */
export const CREDENTIAL_PATHS: { label: string; pattern: RegExp }[] = [
	{ label: 'aidd user config', pattern: /\.aidd[/\\]+config\.json/i },
	{ label: 'ssh private key material', pattern: /\.ssh[/\\]+id_[a-z0-9]+/i },
	{ label: 'aws credentials', pattern: /\.aws[/\\]+credentials/i },
	{ label: 'netrc', pattern: /[/\\]\.netrc\b/i },
	{ label: 'npmrc', pattern: /[/\\]\.npmrc\b/i },
	// Stores an external CLI backend can read from the home directory. Each is anchored on its dot
	// directory and ends at the exact file name, so a project's own docker/config.json, a checked-in
	// .docker/config.json.example or a .kube/config.example.yaml is not one.
	{ label: 'git credential store', pattern: store(String.raw`[/\\]\.git-credentials`) },
	{ label: 'github cli token', pattern: store(String.raw`[/\\]gh[/\\]+hosts\.ya?ml`) },
	{ label: 'codex auth', pattern: store(String.raw`\.codex[/\\]+auth\.json`) },
	{
		label: 'claude code credentials',
		pattern: store(String.raw`\.claude[/\\]+\.credentials\.json`),
	},
	{ label: 'opencode auth', pattern: store(String.raw`[/\\]opencode[/\\]+auth\.json`) },
	{ label: 'docker client config', pattern: store(String.raw`\.docker[/\\]+config\.json`) },
	{ label: 'pgpass', pattern: store(String.raw`[/\\]\.pgpass`) },
	{ label: 'kube config', pattern: store(String.raw`\.kube[/\\]+config`) },
	{ label: 'azure token cache', pattern: store(String.raw`\.azure[/\\]+accessTokens\.json`) },
	{
		label: 'gcloud application default credentials',
		pattern: store(String.raw`gcloud[/\\]+application_default_credentials\.json`),
	},
	// The approved directory for regenerable secret material: D:\secrets, /d/secrets, /mnt/d/secrets.
	{
		label: 'secrets directory',
		pattern: /(?:^|[\s"'=(:])(?:[a-z]:|\/[a-z]|\/mnt\/[a-z])[/\\]+secrets[/\\]/i,
	},
	// Any number of suffixes (`.env.production.local`), with the template exclusion judged on the
	// last one, so `.env.local.example` is a template and `.env.example.local` is a store.
	{
		label: 'dotenv',
		pattern:
			/(?:^|[/\\:\s])\.env(?:\.[\w-]+)*(?<!\.(?:dist|example|sample|template))(?:$|[)"'\s])/i,
	},
	// direnv's `.envrc` commonly holds `export TOKEN=...` lines. Only the exact name is a store, so
	// a checked-in `.envrc.example` or `.envrc.sample` is not one
	// (remediation-20261112-direnv-envrc-is-not-a-credential-store).
	{ label: 'direnv envrc', pattern: store(String.raw`(?:^|[/\\:\s])\.envrc`) },
];

export function credentialLabel(value: string): string | undefined {
	return CREDENTIAL_PATHS.find(({ pattern }) => pattern.test(value))?.label;
}

/**
 * The name Windows opens for a spelling. NTFS reads `.env::$DATA` and `.env:x` as streams of
 * `.env`, and drops trailing dots and spaces, so `.env.` and `.env ` are `.env` too; realpath keeps
 * all of these spellings. A drive letter's colon is the only one a component keeps. The same
 * reading is applied on every platform: there it can only refuse a stranger name, never admit one.
 * @param path An absolute path.
 * @returns The path with each component as the filesystem opens it.
 */
function openedName(path: string): string {
	return path
		.split(/([/\\])/)
		.map(openedPart)
		.join('');
}

/** Separators and the two dot names, which `openedName` keeps as they are. */
const KEPT_PARTS = new Set(['.', '..', '/', '\\']);

/**
 * One component of `openedName`'s split, as the filesystem opens it.
 * @param part A separator or a path component.
 * @param index Its place in the split; the first component may start with a drive letter.
 * @returns The component without a stream suffix or trailing dots and spaces.
 */
function openedPart(part: string, index: number): string {
	if (KEPT_PARTS.has(part)) return part;
	const from = index === 0 && /^[A-Za-z]:/.test(part) ? 2 : 0;
	const colon = part.indexOf(':', from);
	const name = colon === -1 ? part : part.slice(0, colon);
	return name.replace(/[. ]+$/, '');
}

/**
 * The store an existing file is, by its own path or by where its links lead, so a link named
 * `notes.txt` that points at `.env` is still a store. Each is read as the name the filesystem
 * opens (`openedName`), and it is that name which must exist: Bun reports `.env.` missing while a
 * shell's `cat .env.` opens `.env`. A file that doesn't exist holds nothing to disclose.
 *
 * The real path comes from `realpathSync.native`, which asks Windows for the opened file's final
 * name: the JavaScript realpath keeps an 8.3 short name, so `ENV~1` passed as itself. An existing
 * path whose real name can't be found is refused rather than guessed at.
 * @param path An absolute path.
 * @returns The store's label, or undefined.
 */
export function credentialStoreAt(path: string): string | undefined {
	const opened = openedName(path);
	if (!existsSync(opened)) return undefined;
	const label = credentialLabel(opened);
	if (label !== undefined) return label;
	try {
		return credentialLabel(openedName(realpathSync.native(opened)));
	} catch {
		return 'path whose real name cannot be resolved';
	}
}

/** The tool result for a refused store: it names the store and carries none of its content. */
export function credentialStoreRefusal(path: string, label: string): string {
	return `ERROR: ${path} is a credential store (${label}); its contents are not available to the agent. To create or replace one, use write_file.`;
}
