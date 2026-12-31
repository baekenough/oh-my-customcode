import { parse as parseYaml } from 'yaml';

export interface ParsedFile {
	frontmatter: Record<string, unknown>;
	body: string;
}

// Both delimiters are whole lines: "---oops" closes nothing.
const FRONTMATTER = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

export function parseFrontmatter(content: string): ParsedFile {
	const trimmed = content.trimStart();
	const match = trimmed.match(FRONTMATTER);
	if (!match) {
		return { frontmatter: {}, body: content };
	}

	// Blank lines go, the indentation of the first line stays: it can be a Markdown code block.
	const body = trimmed.slice(match[0].length).replace(/^(?:[ \t]*\r?\n)+/, '');

	let frontmatter: Record<string, unknown> = {};
	try {
		const parsed = parseYaml(match[1] ?? '');
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			frontmatter = parsed as Record<string, unknown>;
		}
	} catch {
		// malformed YAML — return empty frontmatter, keep body
	}

	return { frontmatter, body };
}
