import { readMemory } from './memory.mjs';
import { botIsEnabled } from './plugin-activation.mjs';
import { sharedMemoryKinds } from './shared-memory.mjs';

export const memorySummaryRoute = '/api/memory/summary';

// The console reports counts only. QQ remains the place to read and erase a particular memory.
export function memorySummary({ owner, settings, memory }) {
  const bound = owner?.transport === 'qq';
  const allowed = bound && botIsEnabled(settings) && settings.memoryEnabled !== false;
  const saved = readMemory(allowed ? memory : null);
  const notes = saved.notes.length;
  const moments = saved.shared?.moments ?? [];
  const categories = sharedMemoryKinds.map(kind => ({
    kind, count: moments.filter(moment => moment.kind === kind).length,
  })).filter(category => category.count > 0);
  return { enabled: saved.enabled, bound, count: notes + moments.length, notes, moments: moments.length, categories };
}
