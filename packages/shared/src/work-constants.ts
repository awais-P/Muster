// Zod-free constants for projects and tasks (safe for the browser bundle).
export const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const PRIORITY_LABEL: Record<Priority, string> = { low: 'Low', medium: 'Medium', high: 'High', urgent: 'Urgent' };

export const TASK_STATUSES = ['open', 'in_progress', 'blocked', 'done', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = { open: 'Open', in_progress: 'In progress', blocked: 'Blocked', done: 'Done', cancelled: 'Cancelled' };

export const STAGE_KINDS = ['work', 'review', 'qa', 'approval', 'done'] as const;
export type StageKind = (typeof STAGE_KINDS)[number];

export const ASSIGNMENT_STATUSES = ['pending', 'in_progress', 'passed', 'sent_back', 'skipped'] as const;
export type AssignmentStatus = (typeof ASSIGNMENT_STATUSES)[number];

/** Project keys: 2–10 characters, uppercase letters and digits, starting with a letter (ERP, QA2). */
export const PROJECT_KEY_RE = /^[A-Z][A-Z0-9]{1,9}$/;

/** "ERP Software" → "ERPS"; used to suggest a key from the project name. */
export function suggestProjectKey(name: string): string {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, '').split(/\s+/).filter(Boolean);
  const key = words.length > 1 ? words.map((w) => w[0]).join('') : (words[0] ?? '').slice(0, 4);
  return /^[A-Z]/.test(key) ? key.slice(0, 10) : `P${key}`.slice(0, 10);
}
