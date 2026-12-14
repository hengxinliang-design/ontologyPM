/** The project's name without the code its CRM subject starts with ("SEY101-图达通…" → "图达通…"). */
export function displayProjectName(projectNumber: string, subject: string): string {
  const escaped = projectNumber.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const stripped = subject.replace(new RegExp(`^${escaped}\\s*[-—–_：:]\\s*`, "i"), "").trim();
  return stripped || subject;
}

/** For tight lists, beside the project code: the name without the company-form words. Show the full name as a tooltip. */
export function shortProjectName(projectNumber: string, subject: string): string {
  const name = displayProjectName(projectNumber, subject);
  return name.replace(/(股份|责任)?有限(责任)?公司/g, "").trim() || name;
}
