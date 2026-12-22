/**
 * The address a chat request goes to for a provider base URL. The client sends to it, and a key
 * file is bound by it, so a key can't be approved for one address and sent to another.
 * @param baseUrl The provider's base URL, with or without trailing slashes or a query.
 * @returns The full request URL. Throws when the base URL isn't a URL.
 */
export function chatCompletionsUrl(baseUrl: string): string {
	const url = new URL(baseUrl);
	url.pathname = `${url.pathname.replace(/\/+$/, '')}/chat/completions`;
	url.hash = '';
	return url.href;
}

/** That address, or undefined when there is no base URL or it isn't one. */
export function requestEndpoint(baseUrl: string | undefined): string | undefined {
	return baseUrl !== undefined && URL.canParse(baseUrl) ? chatCompletionsUrl(baseUrl) : undefined;
}
