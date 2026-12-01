/** Problems with one workflow definition (empty when it is fine). */
export function checkWorkflow(wf: unknown): string[];
/** Problems with one checklist definition. `workflows` maps a record type to its definition. */
export function checkChecklist(c: unknown, workflows?: Record<string, { fields?: Record<string, { type: string; options?: string[] }> }>): string[];
