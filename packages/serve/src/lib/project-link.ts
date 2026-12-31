/**
 * The address of a page of this UI for the selected project (`?project=`). Without it the page
 * would show, and the create pages would save into, the default project.
 */
export function projectLink(
	path: string,
	project: string | null | undefined,
	query: Record<string, string> = {}
): string {
	const search = new URLSearchParams({ ...(project ? { project } : {}), ...query }).toString();
	return search ? `${path}?${search}` : path;
}
