import { projectAppUrl } from 'aidd-shared/metadata/app-address';

/**
 * The URL of the application under test for a non-dogfood run.
 *
 * Without this the prompt tells the agent nothing about where the app lives, and the agent guesses
 * framework defaults — real runs burned their verification budget probing localhost:3000 and :5173
 * while the project's own config declared 3330. The project's `.aidd/app.json` decides, then the
 * frontend port its configuration names; a run started from a terminal looks in the same places.
 *
 * @param projectDir Absolute path to the target project.
 * @returns The app's address, or null when the project gives no usable one.
 */
export async function resolveTargetAppUrl(projectDir: string): Promise<null | string> {
	return await projectAppUrl(projectDir);
}
