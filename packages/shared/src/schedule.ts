export interface ScheduleItemInput {
  key: string;
  message: string;
  delaySeconds: number;
}

export interface ScheduleOptions {
  /** Epoch ms of the moment the first delay starts counting from. */
  startAt: number;
  duplicateGuardSeconds: number;
  rateLimit: number;
  rateWindowSeconds: number;
  /** Messages already delivered (or planned) before this batch. */
  existing?: Array<{ message: string; sentAt: number }>;
}

export interface PlannedSend {
  key: string;
  sendAt: number;
}

export function duplicateKey(message: string): string {
  return String(message ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Deterministic planner used for both Dry-Run simulation and ETA previews.
 * It mirrors the live scheduler rules:
 *  - item delay counts from the previous send (first item: from startAt),
 *  - identical texts (case-insensitive) are spaced by duplicateGuardSeconds,
 *  - at most `rateLimit` messages are sent in any sliding `rateWindowSeconds` window.
 * Live sending uses real completion times and can only be slower than this plan.
 */
export function planSchedule(items: ScheduleItemInput[], opts: ScheduleOptions): PlannedSend[] {
  const windowMs = opts.rateWindowSeconds * 1000;
  const guardMs = opts.duplicateGuardSeconds * 1000;
  const rateLimit = Math.max(1, Math.floor(opts.rateLimit));
  const existing = (opts.existing ?? [])
    .filter((e) => e.sentAt >= opts.startAt - Math.max(windowMs, guardMs) - 1000)
    .map((e) => ({ key: duplicateKey(e.message), at: e.sentAt }));
  const history: Array<{ key: string; at: number }> = [...existing];
  const plan: PlannedSend[] = [];
  let prevAt = opts.startAt;

  for (const item of items) {
    const key = duplicateKey(item.message);
    let t = prevAt + Math.max(0, item.delaySeconds) * 1000;

    // Duplicate-text guard (all prior sends, existing and planned).
    for (const h of history) {
      if (h.key === key && t < h.at + guardMs) t = h.at + guardMs;
    }

    // Sliding-window rate limit.
    for (let guard = 0; guard < 100000; guard++) {
      const inWindow = history.filter((h) => h.at > t - windowMs && h.at <= t).sort((a, b) => a.at - b.at);
      if (inWindow.length < rateLimit) break;
      t = inWindow[0].at + windowMs + 1;
      for (const h of history) {
        if (h.key === key && t < h.at + guardMs) t = h.at + guardMs;
      }
    }

    plan.push({ key: item.key, sendAt: t });
    history.push({ key, at: t });
    prevAt = t;
  }
  return plan;
}

/** Renders {name} placeholders in greeting templates. */
export function renderTemplate(template: string, name: string): string {
  return String(template ?? '').replace(/\{name\}/gi, name);
}
