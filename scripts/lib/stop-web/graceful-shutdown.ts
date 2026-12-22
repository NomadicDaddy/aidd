/** Loopback path that triggers the backend's own graceful shutdown handler. */
const GRACEFUL_SHUTDOWN_PATH = '/api/v1/admin/shutdown';

/**
 * Ask the running backend to shut itself down gracefully. This is the preferred
 * path on every platform: the backend closes its own listener via app.stop(true),
 * so the socket is released cleanly. Crucially on Windows it avoids taskkill /F,
 * which delivers no catchable signal and leaves an orphaned port binding.
 *
 * Loopback callers are exempt from the bearer-token guard, so no token is needed.
 * Returns true only if the backend accepted the request (2xx).
 */
export async function requestGracefulShutdown(port: number): Promise<boolean> {
	try {
		const response = await fetch(`http://127.0.0.1:${port}${GRACEFUL_SHUTDOWN_PATH}`, {
			method: 'POST',
			signal: AbortSignal.timeout(3_000),
		});
		return response.ok;
	} catch {
		// No listener, connection refused, or a build predating this endpoint.
		return false;
	}
}
