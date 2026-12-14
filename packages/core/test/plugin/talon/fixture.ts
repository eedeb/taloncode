/** A small prompt shaped like the one Code Mode builds: a tools section, namespaces and a skills catalog. */
export const LONG =
  "Use this skill whenever the user wants to create, read, edit or manipulate Word documents. Triggers include any mention of a Word doc, .docx, or microsoft doc, and extracting content from files."

export const SYSTEM = `You are an agent.

# Code Mode

## Tools

- tools.generate_image({
  /** What to create. */
  prompt: string,
  /** Where to save. */
  path?: string,
}): Promise<string> // Generates or edits an image from a prompt. It is slow.
  // Each call makes one image.
  // Don't repeat a request unless the user asks.
- tools.patch(/** The patch text */ patchText: string): Promise<{}> // Apply multi-file edits.
- tools.read({
  /** File to read */
  path: string,
}): Promise<{
  content: string,
}> // Read a file.
- tools.websearch({
  query: string,
}): Promise<Array<{ url: string }>> // Search the web.
  //
  // The current year is 2026.
- tools.cd // Change this session's working directory.
Other tools (look up the signature with \`search(...)\` before calling):

## Namespaces

A namespace is not a tool.
- automation // Schedule recurring jobs.
- opencode // Tools for managing OpenCode itself. (more: search)
  - tools.opencode.session.create({
    title?: string,
  }): Promise<{
    sessionID: string,
  }> // Create independent sessions.
  - tools.opencode.worktree_list(): Promise<{
    worktrees: Array<string>,
  }> // List worktrees.

<available_skills>
  <skill>
    <id>docx</id>
    <name>docx</name>
    <description>${LONG}</description>
  </skill>
  <skill>
    <id>pdf</id>
    <name>pdf</name>
    <description>Short one.</description>
  </skill>
</available_skills>

<env>
  Working directory: /tmp/x
</env>
`
