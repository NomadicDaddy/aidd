/** The icon each execution-identity field carries in its badge. */
import { default as Gauge } from 'lucide-react/dist/esm/icons/gauge';
import { default as SquareTerminal } from 'lucide-react/dist/esm/icons/square-terminal';

import type { ExecutionIdentityKind } from '../../lib/executionIdentity.ts';

export function ItemIcon({ kind }: { kind: ExecutionIdentityKind }) {
	if (kind === 'backend')
		return (
			<SquareTerminal
				aria-hidden="true"
				className="size-3 shrink-0 max-sm:hidden"
				strokeWidth={2.25}
			/>
		);
	if (kind === 'reasoning')
		return (
			<Gauge
				aria-hidden="true"
				className="size-3 shrink-0 max-sm:hidden"
				strokeWidth={2.25}
			/>
		);
	return null;
}
