import type { OrchestratorState } from '../state.ts';

import { transition } from '../transitions.ts';
import { type MoveFn, type OrchestratorDeps } from './types.ts';

export function createStateMove(deps: OrchestratorDeps): MoveFn {
	let state: OrchestratorState = { type: 'planning' };
	return (next) => {
		state = transition(state, next);
		deps.onState?.(state);
		void deps.observer?.onState?.(state);
	};
}
