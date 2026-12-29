import { join } from 'node:path';

import { APP_DECLARATION_FILE, fixtureFolder, parseAppDeclaration } from '../app-declaration.ts';
import { newFilePrinter } from './render.ts';
import { type ProjectSnapshot, readOptional, ROADMAP_FILE } from './snapshot.ts';
import { type RecordPlan, RecordRefusal } from './types.ts';

/** Plan `app`: the project's whole app declaration, new or replaced. */
export async function planApp(
	snapshot: ProjectSnapshot,
	declarationText: string,
): Promise<RecordPlan> {
	const read = parseAppDeclaration(declarationText);
	if (read.kind === 'invalid') throw new RecordRefusal(`the app declaration: ${read.problem}`);
	const { declaration } = read;
	if ((await fixtureFolder(snapshot.projectDir, declaration)) === null) {
		throw new RecordRefusal(
			`the fixture ${declaration.fixture} is not a folder of the project`,
		);
	}
	const before = await readOptional(join(snapshot.metadataDir, APP_DECLARATION_FILE));
	const print = newFilePrinter(ROADMAP_FILE, snapshot.roadmap?.toString('utf8') ?? null);
	return {
		changes: [{ after: print(declaration), before, path: APP_DECLARATION_FILE }],
		id: 'app',
		operation: 'app',
		summary: [
			`${before === null ? 'declare' : 'replace'} how the app starts: ${declaration.command.join(' ')} on port ${declaration.port}`,
		],
	};
}
