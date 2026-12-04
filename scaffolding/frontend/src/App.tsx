import manifest from '../../package.json';

// The project's own name, which aidd writes into the root package.json when it scaffolds the
// project; the scaffold's own copy has none, so the name is optional here. The first coding run
// grows this page into the app.
const projectName = 'name' in manifest && typeof manifest.name === 'string' ? manifest.name : 'app';

export function App() {
	return (
		<main>
			<h1>{projectName}</h1>
		</main>
	);
}
