import adapter from '@sveltejs/adapter-node';
import { sveltekit } from '@sveltejs/kit/vite';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vite';

export default defineConfig({
	plugins: [
		tailwindcss(),
		sveltekit({
			// The second layer behind markdown.ts, should text of a project ever become markup: only
			// scripts of this server run, and nothing is loaded from or sent to another one. SvelteKit
			// adds a nonce for its own inline script. Pages use no `style` attribute in their HTML;
			// values that change are set by script, which is allowed.
			csp: {
				directives: {
					'default-src': ['none'],
					'script-src': ['self'],
					'style-src': ['self'],
					// The hidden line in which SvelteKit announces a new page to screen readers.
					'style-src-attr': [
						'unsafe-hashes',
						'sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo='
					],
					'img-src': ['self'],
					'font-src': ['self'],
					'connect-src': ['self'],
					'object-src': ['none'],
					'base-uri': ['none'],
					'form-action': ['self'],
					'frame-ancestors': ['none']
				}
			},
			adapter: adapter({
				out: 'build',
				// The server refuses to start when it sees a variable with this prefix that it does not
				// know. So it must not be 'OMCUSTOM_', which the hooks and the CLI use for their settings.
				// Same value as SERVER_ENV_PREFIX in src/cli/serve.ts.
				envPrefix: 'OMCUSTOM_WEB_'
			})
		})
	],
	server: {
		port: 4321
	}
});
