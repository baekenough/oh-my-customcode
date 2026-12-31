import { projectLink } from './project-link.js';

/**
 * The address of a link in the text of a guide. A neighbouring file opens in the page of the
 * guide. Other paths lead to nothing in this UI: null. Web addresses and `#` links stay.
 */
export function guideLink(
	href: string,
	files: string[],
	project: string | null | undefined
): string | null {
	if (/^(#|\/\/|[a-z][a-z0-9+.-]*:)/i.test(href)) return href;
	const [path, ...anchor] = href.split('#');
	try {
		const file = decodeURIComponent(path).replace(/^(\.\/)+/, '');
		return files.includes(file)
			? projectLink('', project, { file }) + (anchor.length > 0 ? `#${anchor.join('#')}` : '')
			: null;
	} catch {
		return null; // not a valid address, e.g. `100%.md`
	}
}
