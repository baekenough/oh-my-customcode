import { Marked, Renderer } from 'marked';

/** The address that a link of the text gets. Null when it leads nowhere: only its text is shown. */
export type ResolveLink = (href: string) => string | null;

export function renderMarkdown(content: string, resolveLink: ResolveLink = (href) => href): string {
	const marked = new Marked({
		gfm: true,
		breaks: false,
		renderer: {
			table(token) {
				return `<div class="table-scroll">${Renderer.prototype.table.call(this, token)}</div>\n`;
			},
			link(token) {
				const href = resolveLink(token.href);
				if (href === null) return this.parser.parseInline(token.tokens);
				return Renderer.prototype.link.call(this, { ...token, href });
			}
		}
	});
	return marked.parse(content, { async: false }) as string;
}
