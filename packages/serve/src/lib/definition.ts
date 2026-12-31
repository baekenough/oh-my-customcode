// Name and frontmatter of a new agent, skill or guide. Shared by the generators, the save steps and
// the pages, so that the preview, the file and its folder always agree.

/** The kebab-case name that the file or folder and `name:` get. */
export function cleanName(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9-]/g, '-')
		.replace(/-+/g, '-')
		.replace(/^-|-$/g, '');
}

/** The text exactly as it is saved: LF line ends and one at the end. The previews show it too. */
export function fileText(text: string): string {
	const lines = text.replace(/\r\n?/g, '\n');
	return lines.endsWith('\n') ? lines : `${lines}\n`;
}

/** The address of a form action for the selected project. An action replaces the query of the page. */
export function projectAction(action: string, project: string | null): string {
	return `?/${action}${project ? `&project=${encodeURIComponent(project)}` : ''}`;
}

// Quoted unless it is a plain word: a value such as "Review: check types" would make the YAML
// invalid, and one with a line break would add lines of its own.
function yamlValue(value: string): string {
	const plain = /^[A-Za-z][\w-]*$/.test(value) && !/^(true|false|null|yes|no|on|off|y|n)$/i.test(value);
	return plain ? value : JSON.stringify(value);
}

function frontmatter(fields: Array<[string, string | string[]]>): string {
	const lines = fields.map(([key, value]) => {
		if (typeof value === 'string') return `${key}: ${yamlValue(value)}`;
		if (value.length === 0) return `${key}: []`;
		return [`${key}:`, ...value.map((item) => `  - ${yamlValue(item)}`)].join('\n');
	});
	return ['---', ...lines, '---'].join('\n');
}

export interface SkillFields {
	name: string;
	description: string;
	scope: string;
	contextFork: boolean;
}

export function skillFrontmatter(skill: SkillFields): string {
	return frontmatter([
		['name', cleanName(skill.name)],
		['description', skill.description],
		['scope', skill.scope],
		...(skill.contextFork ? ([['context', 'fork']] as Array<[string, string]>) : [])
	]);
}

export interface AgentFields {
	name: string;
	description: string;
	model: string;
	domain: string;
	tools: string[];
	skills: string[];
}

export function agentFrontmatter(agent: AgentFields): string {
	return frontmatter([
		['name', cleanName(agent.name)],
		['description', agent.description],
		['model', agent.model],
		['domain', agent.domain],
		['tools', agent.tools],
		...(agent.skills.length > 0 ? ([['skills', agent.skills]] as Array<[string, string[]]>) : [])
	]);
}
