/**
 * Manifest-driven config masking: fields flagged `password: true` or typed
 * `cookies` are blanked before task configs cross the API boundary.
 */

/** Collect config keys that must be masked in API responses. */
export function collectPasswordKeys(manifestConfig: unknown[]): Set<string> {
  const keys = new Set<string>();
  const walk = (items: unknown[]) => {
    for (const item of items) {
      if (item && typeof item === 'object') {
        const obj = item as any;
        if ((obj.password || obj.type === 'cookies') && obj.key) keys.add(obj.key);
        if (obj.on) walk(obj.on);
        if (obj.off) walk(obj.off);
      }
    }
  };
  walk(manifestConfig);
  return keys;
}

/** Return a copy of the task with password-flagged config values replaced by ''. */
export function maskTaskConfig<T extends { config?: Record<string, unknown>; site: string }>(task: T, manifestConfig?: unknown[]): T {
  if (!manifestConfig || !task.config) return task;
  const pwKeys = collectPasswordKeys(manifestConfig);
  if (pwKeys.size === 0) return task;
  const masked = { ...task.config };
  for (const key of pwKeys) {
    if (masked[key] !== undefined) masked[key] = '';
  }
  return { ...task, config: masked };
}
