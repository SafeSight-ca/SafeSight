/**
 * Splits document text into search passages, the way site documents are read:
 * one door (or other tagged asset) per passage when the text is about one, and
 * short headings start a new passage. A passage about one asset is tagged with it
 * (and its room), so the agent only sees it while working on that door or room.
 */
export interface ChunkAsset { id: string; tag: string; location_id: string }
export interface ChunkLocation { id: string; name: string }
export interface Chunk { content: string; page: number; assetId: string | null; locationId: string | null }

const MAX = 900;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const finder = (names: string[]) => {
  const res = names.map((n) => ({ n, re: new RegExp(`(^|[^A-Za-z0-9])${escape(n)}(?![A-Za-z0-9])`, 'i') }));
  return (text: string) => res.filter(({ re }) => re.test(text)).map(({ n }) => n);
};

export function chunkPages(pages: string[], assets: ChunkAsset[], locations: ChunkLocation[]): Chunk[] {
  const byTag = new Map(assets.map((a) => [a.tag.toLowerCase(), a]));
  const tagsIn = finder(assets.map((a) => a.tag));
  // Longer names first, so "Room 214" is not also counted as a shorter name inside it.
  const placesIn = finder([...locations].sort((a, b) => b.name.length - a.name.length).map((l) => l.name));
  const placeByName = new Map(locations.map((l) => [l.name.toLowerCase(), l]));

  const out: Chunk[] = [];
  let lines: string[] = [];
  let tag: string | null = null;
  /** The passage has a line that is not a heading. */
  let body = false;
  let page = 1;

  const flush = () => {
    const content = lines.join('\n').trim();
    if (content) {
      const tags = [...new Set(tagsIn(content).map((t) => t.toLowerCase()))];
      const asset = tags.length === 1 ? byTag.get(tags[0])! : null;
      let locationId = asset?.location_id ?? null;
      if (!asset && tags.length === 0) {
        const places = [...new Set(placesIn(content).map((p) => p.toLowerCase()))];
        if (places.length === 1) locationId = placeByName.get(places[0])!.id;
      }
      out.push({ content, page, assetId: asset?.id ?? null, locationId });
    }
    lines = [];
    tag = null;
    body = false;
  };

  pages.forEach((text, i) => {
    flush();
    page = i + 1;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.replace(/\s+/g, ' ').trim();
      if (!line) continue;
      const lineTags = [...new Set(tagsIn(line).map((t) => t.toLowerCase()))];
      const heading = line.length <= 40 && !/[.:;,]$/.test(line) && !line.includes(':') && lineTags.length === 0;
      const newSubject = lineTags.length === 1 && tag !== null && lineTags[0] !== tag;
      // A line about one asset after untagged lines (a title, notes) starts that asset's passage.
      const startsSubject = lineTags.length === 1 && tag === null && lines.length > 0;
      // A heading starts a new passage after a door's lines, or after a section that has text under its own heading.
      if ((heading && lines.length > 0 && (tag !== null || body)) || newSubject || startsSubject || lines.join('\n').length + line.length > MAX) flush();
      lines.push(line);
      if (!heading) body = true;
      if (lineTags.length === 1 && tag === null) tag = lineTags[0];
    }
  });
  flush();
  return out;
}
