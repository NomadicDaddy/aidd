import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';

import { isProviderName, providerEnvApiKey } from './providerKeys.ts';
import { providerDefaults } from './types.ts';

/** The parts of a `providers.<name>` entry that can supply its key. */
export interface ProviderKeySettings {
	apiKey?: string | undefined;
	/** Absolute path of a file holding only the key. Accepted from the user's config file alone. */
	apiKeyFile?: string | undefined;
	/** The endpoint that key is for, when it isn't the provider's default. */
	apiKeyFileBaseUrl?: string | undefined;
}

/** The endpoint a provider uses when nothing narrower names one. */
export function providerBaseUrl(
	provider: string,
	settings: { baseUrl?: string | undefined } | undefined,
): string | undefined {
	return clean(settings?.baseUrl) ?? defaultBaseUrl(provider);
}

export interface ResolvedProviderKey {
	apiKey?: string | undefined;
	/** Why a named key file supplied no key. It carries the path or a reason, never the contents. */
	problem?: string | undefined;
}

/** One line of printable ASCII, which is also all that an auth header can carry. */
const KEY_CONTENT = /^[\x21-\x7e]+$/;

function clean(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	return trimmed ? trimmed : undefined;
}

function defaultBaseUrl(provider: string): string | undefined {
	return isProviderName(provider) ? providerDefaults[provider].baseUrl : undefined;
}

/** An endpoint in the one spelling two spellings of it share, or undefined when it isn't a URL. */
function endpointIdentity(baseUrl: string | undefined): string | undefined {
	if (baseUrl === undefined) return undefined;
	try {
		return new URL(baseUrl).href.replace(/\/+$/, '');
	} catch {
		return undefined;
	}
}

function readKeyFile(setting: string, path: string): ResolvedProviderKey {
	const failed = (reason: string): ResolvedProviderKey => ({
		problem: `${setting} is set and could not be read: ${path} (${reason})`,
	});
	// The panel and the runs it starts have different working directories, so a relative path
	// would name a different file in each.
	if (!isAbsolute(path)) return failed('not an absolute path');
	let raw: string;
	try {
		raw = readFileSync(path, 'utf8');
	} catch (error) {
		return failed((error as NodeJS.ErrnoException).code ?? 'unreadable');
	}
	// `trim` also removes a leading byte order mark, which Windows editors add.
	const apiKey = raw.trim();
	if (!apiKey) return failed('the file is empty');
	if (!KEY_CONTENT.test(apiKey)) return failed('it must hold one key on one line, as plain text');
	return { apiKey };
}

/** The key in the named file, if this call goes to the endpoint the file is bound to. */
function keyFromFile(
	provider: string,
	path: string,
	boundBaseUrl: string | undefined,
	baseUrl: string | undefined,
): ResolvedProviderKey {
	const setting = `providers.${provider}.apiKeyFile`;
	const bound = endpointIdentity(clean(boundBaseUrl) ?? defaultBaseUrl(provider));
	if (bound === undefined) {
		return { problem: `${setting} needs a valid ${setting}BaseUrl naming the key's endpoint` };
	}
	if (endpointIdentity(baseUrl) !== bound) {
		return {
			problem:
				`${setting} is not used, because the key is for ${bound} and this call would go ` +
				`elsewhere. Set ${setting}BaseUrl in the config file if the endpoint is meant to differ`,
		};
	}
	return readKeyFile(setting, path);
}

/**
 * The key a provider call would use, by the one order every start path shares: the environment,
 * then `apiKeyFile`, then `apiKey` from the config file.
 *
 * The file is read at each call, so a rotated key is seen on the next one. Once `apiKeyFile` is
 * set, a failure to read it means no key. Falling back to an inline `apiKey` would hide the
 * failure behind a key the operator meant to replace.
 *
 * A file key goes only to the endpoint it is bound to: `apiKeyFileBaseUrl`, or the provider's
 * default. `baseUrl` can't be that binding, because the settings API can change it, and a changed
 * one would send the file's contents to an address the operator never named.
 * @param provider The provider name.
 * @param settings Its `providers.<name>` entry.
 * @param baseUrl The endpoint this call would use.
 * @param env The environment to read the provider's variable from.
 * @returns The key, or the reason a named key file gave none.
 */
export function resolveProviderKey(
	provider: string,
	settings: ProviderKeySettings | undefined,
	baseUrl: string | undefined,
	env: NodeJS.ProcessEnv = process.env,
): ResolvedProviderKey {
	const fromEnv = providerEnvApiKey(provider, env);
	if (fromEnv) return { apiKey: fromEnv };
	const path = clean(settings?.apiKeyFile);
	if (path === undefined) return { apiKey: clean(settings?.apiKey) };
	return keyFromFile(provider, path, settings?.apiKeyFileBaseUrl, baseUrl);
}
