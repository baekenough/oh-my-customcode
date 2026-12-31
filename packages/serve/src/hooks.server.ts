import { timingSafeEqual } from 'node:crypto';
import process from 'node:process';

/** `envPrefix` of vite.config.ts: the variables that configure the built server. */
const PREFIX = 'OMCUSTOM_WEB_';

const LOOPBACK_ADDRESS = '127.0.0.1';
const LOOPBACK_NAMES = new Set(['localhost', LOOPBACK_ADDRESS, '[::1]']);

/** The other side of src/cli/serve-client.ts, with the same names. */
const SERVER_ID_VARIABLE = 'OMCUSTOM_SERVER_ID';
const SERVER_SECRET_VARIABLE = 'OMCUSTOM_SERVER_SECRET';
const SERVER_ID_PATH = '/_omcustom/server-id';
const SERVER_STOP_PATH = '/_omcustom/stop';
const SERVER_SECRET_HEADER = 'x-omcustom-secret';

const POLICY_HEADER = 'content-security-policy';
/** error.html has a `<style>` and a link, and no script. */
const ERROR_PAGE_POLICY =
	"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

let serverId: string | undefined;
let serverSecret: string | undefined;

/**
 * Runs before the server listens: the adapter awaits it before it reads its address.
 *
 * This UI can start Claude and has no login, so it only listens on the loopback address, whatever
 * the variables say. A socket that was opened by somebody else (socket activation, a socket file)
 * can be reachable from elsewhere and is refused.
 */
export function init(): void {
	for (const name of ['LISTEN_PID', 'LISTEN_FDS', `${PREFIX}SOCKET_PATH`]) {
		if (process.env[name]) {
			throw new Error(`${name} is set: this server opens its own port on ${LOOPBACK_ADDRESS} only.`);
		}
	}
	process.env[`${PREFIX}HOST`] = LOOPBACK_ADDRESS;

	// Kept here only: programs that this server starts must not inherit the secret.
	serverId = process.env[SERVER_ID_VARIABLE];
	serverSecret = process.env[SERVER_SECRET_VARIABLE];
	delete process.env[SERVER_ID_VARIABLE];
	delete process.env[SERVER_SECRET_VARIABLE];
}

/** The part of SvelteKit's `Handle` input that is used here; keeps the file importable by the root tests. */
export interface HandleEvent {
	url: URL;
	request: Request;
	/** From the adapter; absent in `vite dev`. */
	platform?: Readonly<{ req?: { socket: { localPort?: number } } }>;
}

/** Whether `authority` (`host[:port]`) is a loopback name with the port of this server. */
function isOwnAuthority(authority: string, port: number | undefined): boolean {
	const match = /^(\[[^\]]*\]|[^:]*)(?::(\d+))?$/.exec(authority.toLowerCase());
	return (
		match !== null &&
		LOOPBACK_NAMES.has(match[1]) &&
		(port === undefined || Number(match[2] ?? 80) === port)
	);
}

/**
 * Whether the request may be answered. The name in `Host` stops a foreign page that points its own
 * name at this address; `Origin` stops a foreign page that sends a form. A program without a
 * browser sends no `Origin`.
 */
function isAllowed({ request, platform }: HandleEvent): boolean {
	const port = platform?.req?.socket.localPort;
	if (!isOwnAuthority(request.headers.get('host') ?? '', port)) return false;
	if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return true;
	const origin = request.headers.get('origin');
	return (
		origin === null ||
		(origin.startsWith('http://') && isOwnAuthority(origin.slice('http://'.length), port))
	);
}

function isSecret(value: string | null): boolean {
	if (!serverSecret || value === null) return false;
	const [given, expected] = [Buffer.from(value), Buffer.from(serverSecret)];
	return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Ends the server as SIGTERM does: open requests may finish, for a limited time. */
function shutDown(): void {
	process.once('sveltekit:shutdown', () => process.exit(0));
	process.emit('SIGTERM', 'SIGTERM');
}

/**
 * SvelteKit sends the policy of vite.config.ts with its pages, but none with error.html, which shows
 * errors before any page can.
 */
function withPolicy(response: Response): Response {
	const isPage = response.headers.get('content-type')?.startsWith('text/html');
	if (isPage && !response.headers.has(POLICY_HEADER)) {
		response.headers.set(POLICY_HEADER, ERROR_PAGE_POLICY);
	}
	return response;
}

export function handle<E extends HandleEvent>({
	event,
	resolve
}: {
	event: E;
	resolve: (event: E) => Response | Promise<Response>;
}): Response | Promise<Response> {
	if (!isAllowed(event)) return new Response('Forbidden', { status: 403 });

	const { url, request } = event;
	// `url` has the address that `omcustom web` shows. Other loopback names lead there, because
	// SvelteKit accepts forms from that address only.
	if (request.method === 'GET' && url.host !== request.headers.get('host')?.toLowerCase()) {
		return new Response(null, { status: 307, headers: { location: url.href } });
	}
	if (serverId && url.pathname === SERVER_ID_PATH) return new Response(serverId);
	if (serverSecret && url.pathname === SERVER_STOP_PATH && request.method === 'POST') {
		if (!isSecret(request.headers.get(SERVER_SECRET_HEADER))) {
			return new Response('Forbidden', { status: 403 });
		}
		setTimeout(shutDown, 100); // after this answer
		return new Response(null, { status: 202 });
	}
	const response = resolve(event);
	return response instanceof Response ? withPolicy(response) : response.then(withPolicy);
}
