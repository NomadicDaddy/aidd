export const DIRECTIVE_PROMPT_SAFETY_NOTICE =
	'Do not include secrets. Directive text is stored in run history and process arguments.';

interface DirectiveSubmitKey {
	ctrlKey: boolean;
	key: string;
	metaKey: boolean;
}

export function isDirectiveSubmitShortcut(event: DirectiveSubmitKey): boolean {
	return event.key === 'Enter' && (event.ctrlKey || event.metaKey);
}
