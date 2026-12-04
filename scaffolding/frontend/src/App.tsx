import manifest from '../../package.json';

// The project's own name, which aidd writes into the root package.json when it scaffolds the
// project; the scaffold's own copy has none, so the name is optional here. Only the name is meant
// for the page: this import puts the whole manifest in the client bundle, so read nothing else
// from it, and replace it once the app has a real title. The first coding run grows this page into
// the app.
const projectName = 'name' in manifest && typeof manifest.name === 'string' ? manifest.name : 'app';

export function App() {
	return (
		<main>
			{/* React 19 hoists this into the document head, so the tab shows the app's name. */}
			<title>{projectName}</title>
			<h1>{projectName}</h1>
		</main>
	);
}
