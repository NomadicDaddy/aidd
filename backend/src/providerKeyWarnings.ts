import type { ResolvedConfig } from 'aidd-shared/config';

import {
	isProviderName,
	missingKeyAdvice,
	nativeBaseUrl,
	providerBaseUrl,
	providerDefaults,
	providerEnvVar,
	resolveProviderKey,
} from 'aidd-shared/agent/client';
import { providerForBackend } from 'aidd-shared/plan/launch-target';

import { webLogger } from './logger.ts';

/** One provider the panel would call, and the endpoint the call would go to. */
interface ProviderCall {
	baseUrl: string | undefined;
	provider: string;
}

/** The call a run on the default backend makes, by the rules the run itself resolves with. */
function nativeCall(config: ResolvedConfig, env: NodeJS.ProcessEnv): ProviderCall[] {
	const provider = providerForBackend(config.cli, config, env);
	if (provider === undefined) return [];
	return [{ baseUrl: nativeBaseUrl(provider, config.providers?.[provider], env), provider }];
}

function directAiCall(config: ResolvedConfig): ProviderCall[] {
	const { directAi } = config;
	if (!directAi?.enabled) return [];
	const provider = directAi.provider ?? config.defaultProvider ?? 'zhipu';
	const baseUrl = directAi.baseUrl ?? providerBaseUrl(provider, config.providers?.[provider]);
	return [{ baseUrl, provider }];
}

/** Providers given a key file that nothing selects yet. A named file is meant to work. */
function unusedKeyFiles(config: ResolvedConfig, used: ProviderCall[]): ProviderCall[] {
	return Object.entries(config.providers ?? {})
		.filter(([name, entry]) => entry.apiKeyFile && !used.some((call) => call.provider === name))
		.map(([name, entry]) => ({ baseUrl: providerBaseUrl(name, entry), provider: name }));
}

function requiresKey(provider: string): boolean {
	return isProviderName(provider) && providerDefaults[provider].apiKeyRequired;
}

function missingKeyLine(provider: string, problem: string | undefined): string {
	const withoutFile =
		`Set ${providerEnvVar(provider) ?? 'NATIVE_API_KEY'} where the panel starts, ` +
		`or name a key file in providers.${provider}.apiKeyFile in ~/.aidd/config.json.`;
	return `Provider "${provider}" has no API key. ${missingKeyAdvice(provider, problem, withoutFile)}`;
}

/**
 * One line for each provider the panel would call without a key it needs, naming both ways to
 * supply one. Without it, a panel started from a plain shell looks healthy until a Director cycle
 * or a native run fails.
 * @param config The resolved config.
 * @param env The environment the panel runs in.
 * @returns The lines, which hold a path or a reason but never a key.
 */
export function missingProviderKeyLines(
	config: ResolvedConfig,
	env: NodeJS.ProcessEnv = process.env,
): string[] {
	const used = [...nativeCall(config, env), ...directAiCall(config)];
	const calls = [...used, ...unusedKeyFiles(config, used)];
	const lines = calls.flatMap(({ baseUrl, provider }) => {
		const settings = config.providers?.[provider];
		const { apiKey, problem } = resolveProviderKey(provider, settings, baseUrl, env);
		if (apiKey || !(problem || requiresKey(provider))) return [];
		return [missingKeyLine(provider, problem)];
	});
	return [...new Set(lines)];
}

/** Log those lines once at startup. The panel starts either way. */
export function warnMissingProviderKeys(config: ResolvedConfig): void {
	for (const line of missingProviderKeyLines(config)) webLogger.warn(line);
}
