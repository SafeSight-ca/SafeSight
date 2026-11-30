import type { Message } from '@safesight/tools';

/** Display text must be readable in one glance. */
const short = (s: string, max = 40) => (s.length <= max ? s : `${s.slice(0, max - 1)}…`);
const lc = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s);
const uc = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export const replies = {
  saved(assetTag: string | null, description: string, openOnAsset: number): Message {
    const where = assetTag ? `Door ${assetTag}` : 'Saved';
    let speak = assetTag ? `Saved. ${where}: ${lc(description)}.` : `Saved: ${lc(description)}.`;
    if (openOnAsset > 0) speak += ` Note: ${assetTag} already has ${openOnAsset} open item${openOnAsset > 1 ? 's' : ''}.`;
    return { speak, display: short(`Draft saved · ${assetTag ?? description}`) };
  },
  needsAnswer(prompt: string, photoSaved: boolean): Message {
    return { speak: `${photoSaved ? 'Photo saved. ' : ''}${prompt}`, display: short(`${photoSaved ? 'Saved · ' : ''}${prompt}`) };
  },
  answered(description: string): Message {
    return { speak: `Thanks. Saved: ${lc(description)}.`, display: short(`Updated · ${description}`) };
  },
  notHeard(): Message {
    return { speak: "I didn't catch that. Please say it again.", display: 'Say it again' };
  },
  openItems(locationName: string, items: { asset_tag: string | null; description: string | null; status_label: string }[]): Message {
    if (!items.length) return { speak: `Nothing is open in ${locationName}.`, display: short(`${locationName} · nothing open`) };
    const first = items[0];
    const what = `${first.asset_tag ? `door ${first.asset_tag}, ` : ''}${lc(first.description ?? 'no description')}`;
    const count = items.length === 1 ? 'One open item' : `${items.length} open items`;
    return {
      speak: `${count} in ${locationName}. ${items.length > 1 ? `First: ${what}` : uc(what)}. Status: ${lc(first.status_label)}.`,
      display: short(`${items.length} open · ${first.asset_tag ?? locationName}`),
    };
  },
  myTasks(locationName: string, actions: { instruction: string | null; asset_tag: string | null; due_date: string | Date | null }[], requests: { instruction: string }[]): Message {
    if (!actions.length && !requests.length) return { speak: `You have nothing to do in ${locationName}.`, display: short(`${locationName} · no tasks`) };
    const parts: string[] = [];
    if (requests.length) parts.push(`Photo requested: ${lc(requests[0].instruction)}.`);
    if (actions.length) {
      const a = actions[0];
      const due = a.due_date ? ` Due ${new Date(a.due_date).toLocaleDateString('en-CA', { month: 'long', day: 'numeric', timeZone: 'UTC' })}.` : '';
      parts.push(`${actions.length === 1 ? 'One task' : `${actions.length} tasks`}: ${lc(a.instruction ?? 'see the record')}${a.asset_tag ? ` on ${a.asset_tag}` : ''}.${due}`);
    }
    return { speak: parts.join(' '), display: short(requests.length ? `Photo requested · ${requests[0].instruction}` : `${actions.length} task · ${actions[0].asset_tag ?? ''}`) };
  },
  unknownQuestion(): Message {
    return { speak: 'You can ask: what is still open here, or what do I need to do here.', display: 'Ask: open items · my tasks' };
  },
};
