import { findSkill, getAgents, getSkills, getGuides } from './data.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface GraphNode {
	/** Kind and name: a skill and a guide can have the same name. */
	id: string;
	label: string;
	type: 'agent' | 'skill' | 'guide';
	domain?: string;  // for agents
	scope?: string;   // for skills
	model?: string;   // for agents
}

export interface GraphEdge {
	source: string;
	target: string;
	relation: 'requires' | 'routes_to';
}

export interface GraphData {
	nodes: GraphNode[];
	edges: GraphEdge[];
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

const nodeId = (type: GraphNode['type'], name: string): string => `${type}:${name}`;

export async function buildGraphData(root: string): Promise<GraphData> {
	const [agents, skills, guides] = await Promise.all([
		getAgents(root),
		getSkills(root),
		getGuides(root)
	]);

	const nodes: GraphNode[] = [];
	const edges: GraphEdge[] = [];

	// Agent nodes + requires edges
	for (const agent of agents) {
		nodes.push({
			id: nodeId('agent', agent.name),
			label: agent.name,
			type: 'agent',
			domain: agent.domain || undefined,
			model: agent.model || undefined
		});

		// agent.skills → requires edges
		for (const skillRef of agent.skills) {
			const skill = findSkill(skills, skillRef);
			if (!skill) continue;
			edges.push({
				source: nodeId('agent', agent.name),
				target: nodeId('skill', skill.name),
				relation: 'requires'
			});
		}
	}

	// Skill nodes (collect routes_to data for deferred edge creation)
	const pendingRoutesTo: Array<{ source: string; targets: string[] }> = [];

	for (const skill of skills) {
		nodes.push({
			id: nodeId('skill', skill.name),
			label: skill.name,
			type: 'skill',
			scope: skill.scope || 'core'
		});

		const routesTo = skill.frontmatter['routes_to'];
		if (Array.isArray(routesTo)) {
			pendingRoutesTo.push({
				source: nodeId('skill', skill.name),
				targets: routesTo.map((t) => String(t))
			});
		}
	}

	// Guide nodes (no edges from frontmatter)
	for (const guide of guides) {
		nodes.push({
			id: nodeId('guide', guide.name),
			label: guide.name,
			type: 'guide'
		});
	}

	// Build complete node ID set for edge target validation
	const allNodeIds = new Set(nodes.map((n) => n.id));

	// routes_to edges — only add when target node exists
	for (const { source, targets } of pendingRoutesTo) {
		for (const t of targets) {
			// A name can belong to several kinds: skills mostly route to agents, then to skills.
			const candidates = [
				nodeId('agent', t),
				nodeId('skill', findSkill(skills, t)?.name ?? t),
				nodeId('guide', t)
			];
			const target = candidates.find((id) => allNodeIds.has(id));
			if (target) edges.push({ source, target, relation: 'routes_to' });
		}
	}

	return { nodes, edges };
}
