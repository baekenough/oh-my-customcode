import { Marked, Renderer, type Tokens } from 'marked';

/** The address that a link of the text gets. Null when it leads nowhere: only its text is shown. */
export type ResolveLink = (href: string) => string | null;

// The text belongs to a project that can come from anybody, and the pages show the result with
// {@html}: a script in it could save files and start Claude with the rights of this UI. So no
// markup of the text gets through, only what is written here and in the renderer of `marked`.

const LINK_SCHEMES = ['http:', 'https:', 'mailto:'];
const IMAGE_SCHEMES = ['http:', 'https:'];

/** Stands for this server, to tell its addresses from others. No real host can have this name. */
const HERE = 'here.invalid';

/** As `marked` finds them: `<!-->` is a whole comment, and an open one goes on to the end. */
const COMMENTS = /<!--(?:-?>|[\s\S]*?(?:-->|$))/g;

const escapeAll = (text: string): string =>
	text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;');

/**
 * The address as a browser reads it, which also skips blanks, tabs and line ends in the scheme.
 * Undefined when its scheme is not one of `schemes`.
 */
function readAddress(address: string, schemes: string[]): URL | undefined {
	try {
		const url = new URL(address, `http://${HERE}/`);
		return schemes.includes(url.protocol) ? url : undefined;
	} catch {
		return undefined;
	}
}

const isForeign = (url: URL): boolean => url.protocol !== 'mailto:' && url.host !== HERE;

/**
 * An address without its entities, and with every `&` as one: nothing in between, such as the
 * `&colon;` in `javascript&colon;`, can become another address in the browser.
 */
const withoutEntities = (address: string): string => address.replaceAll('&amp;', '&');
const withEntities = (address: string): string => address.replaceAll('&', '&amp;');

const plainText = (text: string): Tokens.Text => ({ type: 'text', raw: text, text });

export function renderMarkdown(content: string, resolveLink: ResolveLink = (href) => href): string {
	let insideLink = false;

	function anchor(renderer: Renderer, token: Tokens.Link, address: string, url: URL): string {
		insideLink = true;
		// `marked` escapes the `&` of an autolink itself.
		const href = token.autolink ? address : withEntities(address);
		const html = Renderer.prototype.link.call(renderer, { ...token, href });
		insideLink = false;
		return isForeign(url) ? html.replace(/^<a /, '<a rel="noopener noreferrer" ') : html;
	}

	const marked = new Marked({
		gfm: true,
		breaks: false,
		renderer: {
			table(token) {
				return `<div class="table-scroll">${Renderer.prototype.table.call(this, token)}</div>\n`;
			},

			// Shown as it is written. Comments stay out of sight, but not what follows them.
			html(token) {
				const text = escapeAll(token.text.replace(COMMENTS, '').trim());
				return token.block && text ? `<p>${text}</p>\n` : text;
			},

			// After `<pre>` and similar tags `marked` takes the text for markup and does not escape it.
			text(token) {
				return Renderer.prototype.text.call(this, { ...token, escaped: false } as Tokens.Text);
			},

			link(token) {
				const address = resolveLink(withoutEntities(token.href));
				const url = address === null ? undefined : readAddress(address, LINK_SCHEMES);
				if (address === null || !url) return this.parser.parseInline(token.tokens);
				return anchor(this, token, address, url);
			},

			// An image from the network would tell its server that this page was opened: only a link to
			// it is shown.
			image(token) {
				const address = withoutEntities(token.href);
				const url = readAddress(address, IMAGE_SCHEMES);
				if (url && !isForeign(url)) {
					return Renderer.prototype.image.call(this, { ...token, href: withEntities(address) });
				}
				const alt = this.parser.parseInline(token.tokens, this.parser.textRenderer);
				const tokens = [plainText(alt || address)];
				if (!url || insideLink) return this.parser.parseInline(tokens);
				return anchor(this, { ...token, type: 'link', tokens }, address, url);
			}
		}
	});
	return marked.parse(content, { async: false }) as string;
}
