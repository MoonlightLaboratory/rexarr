/**
 * TheDiscDB as the source of which title is which episode.
 *
 * Its data repo holds, for every disc someone has scanned, a summary that says what each title on that disc is:
 *
 *     Source file name: 00800.mpls
 *     Segment map: 1065
 *     Type: Episode
 *     Season: 1
 *     Episode: 1
 *
 * which is exactly the question Rexarr otherwise answers by assuming the titles are in episode order. It is
 * keyed by playlist, and so is Rexarr's own title key, so the two line up without translation.
 *
 * The disc in the drive is matched to one of theirs by its shape - the playlists it holds and how long each one
 * runs - rather than by its label, because a label is a marketing string and the same disc carries different
 * ones in different regions. A disc whose shape does not match is not a disc we know about, and saying nothing
 * is the right answer: a mapping from the wrong disc numbers the episodes wrongly, which is worse than a guess
 * the user was told was a guess.
 *
 * Nothing is sent anywhere. This reads public files from the data repo and caches them.
 */
import { THEDISCDB_SITE } from '../../../shared/types.js';
import type { DiscTitle } from '../../../shared/types.js';
import { titleKey } from './rexdb.js';

const RAW = 'https://raw.githubusercontent.com/TheDiscDb/data/main';
const API = 'https://api.github.com/repos/TheDiscDb/data';

/** One title, as TheDiscDB's disc summary describes it. */
export interface SummaryTitle {
  name: string;
  /** The playlist or VOB the title comes from: "00800.mpls". This is what it is matched on. */
  sourceFile: string;
  segmentMap?: string;
  durationSeconds: number;
  /** "Episode", "Extra", "MainMovie", "Trailer"… */
  type: string;
  season?: number;
  episode?: number;
  /**
   * The episode field exactly as they wrote it, which is not always a number: a disc that holds one playlist
   * per six episodes says "1-6". Kept so that can be reported rather than quietly dropped.
   */
  episodeLabel?: string;
}

/** "1:06:55" and "0:43:31" – hours are not padded. */
export function parseDuration(text: string): number {
  const parts = text.trim().split(':').map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  return parts.reduce((total, n) => total * 60 + n, 0);
}

/**
 * A disc summary, which is blocks of `Key: value` separated by blank lines.
 *
 * Anything without a source file is skipped: without one there is nothing to match a title to, and a summary
 * that has drifted from its disc is better ignored than guessed at.
 */
export function parseSummary(text: string): SummaryTitle[] {
  const out: SummaryTitle[] = [];
  for (const block of text.split(/\n\s*\n/)) {
    const field = (name: string): string | undefined => new RegExp(`^${name}:\\s*(.+)$`, 'im').exec(block)?.[1]?.trim();
    const sourceFile = field('Source file name');
    if (!sourceFile) continue;
    const season = field('Season');
    const episode = field('Episode');
    out.push({
      name: field('Name') ?? '',
      sourceFile,
      segmentMap: field('Segment map'),
      durationSeconds: parseDuration(field('Duration') ?? ''),
      type: field('Type') ?? '',
      season: season !== undefined && /^\d+$/.test(season) ? Number(season) : undefined,
      episode: episode !== undefined && /^\d+$/.test(episode) ? Number(episode) : undefined,
      episodeLabel: episode,
    });
  }
  return out;
}

/**
 * How much of what a summary describes is on the disc in the drive.
 *
 * Playlists alone are not enough - two discs of one season are pressed from the same template and reuse the
 * numbers - so the duration has to agree too. A few seconds of slack covers MakeMKV rounding and the odd
 * re-authoring; anything looser starts matching disc 2 to disc 3.
 *
 * Only titles somebody has described are counted. Their summaries list those alone, while a disc holds every
 * playlist pressed onto it - a season disc of a complete-series box describes eight titles and holds
 * thirty-five - so counting the rest would be counting the difference between a catalogue and a disc.
 */
export function describesDisc(
  ours: DiscTitle[],
  theirs: SummaryTitle[],
  toleranceSeconds = 5,
): { named: number; hit: number } {
  const mine = new Map(ours.filter((t) => !t.short).map((t) => [titleKey(t), Math.trunc(t.durationSeconds)]));
  const named = theirs.filter((t) => t.durationSeconds > 0 && t.type.trim());
  let hit = 0;
  for (const t of named) {
    const seconds = mine.get(t.sourceFile.toLowerCase());
    if (seconds !== undefined && Math.abs(seconds - t.durationSeconds) <= toleranceSeconds) hit++;
  }
  return { named: named.length, hit };
}

/**
 * Is the disc in the drive the disc this summary describes?
 *
 * Nearly everything described has to be here. Two titles agreeing is a coincidence - the same episode length
 * twice over - so a sparsely described disc has to agree on all of them, and only a disc described in some
 * depth is allowed to miss one.
 *
 * What this deliberately does not ask is whether everything on the disc is described: nobody describes the
 * trailers, and a disc is not the wrong disc for holding them.
 */
export function discMatches(ours: DiscTitle[], theirs: SummaryTitle[], toleranceSeconds = 5): boolean {
  const { named, hit } = describesDisc(ours, theirs, toleranceSeconds);
  if (named < 2 || hit < 2) return false;
  return named < 5 ? hit === named : hit / named >= 0.8;
}

/**
 * The summary as the title map Rexarr already knows how to apply, so TheDiscDB and RexDB end up in one code
 * path rather than two that drift apart.
 */
export function summaryToTitles(summary: SummaryTitle[]): Record<string, string> {
  const titles: Record<string, string> = {};
  for (const t of summary) {
    const key = t.sourceFile.toLowerCase();
    if (/episode/i.test(t.type) && t.season !== undefined && t.episode !== undefined) {
      titles[key] = `S${String(t.season).padStart(2, '0')}E${String(t.episode).padStart(2, '0')}`;
    } else if (/trailer/i.test(t.type)) titles[key] = 'extra:trailer';
    else if (/featurette|behind/i.test(t.type)) titles[key] = 'extra:featurette';
    else if (/interview/i.test(t.type)) titles[key] = 'extra:interview';
    else if (/extra|bonus|deleted|promo/i.test(t.type)) titles[key] = 'extra';
  }
  return titles;
}

/** The folder a series lives in: "Breaking Bad (2008)". */
export function seriesFolder(title: string, year?: number): string {
  return year ? `${title} (${year})` : title;
}

// ---- reading the repo ----------------------------------------------------------------------------

const cache = new Map<string, { at: number; value: unknown }>();
const TTL = 6 * 3600_000;

async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL) return hit.value as T;
  const value = await load();
  cache.set(key, { at: Date.now(), value });
  if (cache.size > 300) cache.delete(cache.keys().next().value as string);
  return value;
}

async function json<T>(url: string): Promise<T | null> {
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) }).catch(() => null);
  return res?.ok ? ((await res.json().catch(() => null)) as T | null) : null;
}

async function text(url: string): Promise<string | null> {
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
  return res?.ok ? await res.text().catch(() => null) : null;
}

/** The releases TheDiscDB has for a series, as folder names. */
export async function releasesFor(folder: string): Promise<string[]> {
  return cached(`releases:${folder}`, async () => {
    const body = await json<{ name: string; type: string }[]>(`${API}/contents/${encodeURI(`data/series/${folder}`)}`);
    return Array.isArray(body) ? body.filter((e) => e.type === 'dir').map((e) => e.name) : [];
  });
}

/** Every disc summary in a release, in disc order. */
export async function discSummaries(folder: string, release: string): Promise<{ disc: string; titles: SummaryTitle[] }[]> {
  return cached(`discs:${folder}/${release}`, async () => {
    const body = await json<{ name: string; type: string }[]>(`${API}/contents/${encodeURI(`data/series/${folder}/${release}`)}`);
    const names = (Array.isArray(body) ? body : []).filter((e) => e.type === 'file' && /-summary\.txt$/i.test(e.name)).map((e) => e.name).sort();
    const out: { disc: string; titles: SummaryTitle[] }[] = [];
    // A complete-series box is nearly sixty of these. One at a time that is half a minute of somebody watching
    // a disc sit there, which reads as "it did not find it"; a few at a time is seconds, and still polite.
    for (let i = 0; i < names.length; i += 6) {
      const batch = await Promise.all(
        names.slice(i, i + 6).map(async (name) => ({ name, body: await text(`${RAW}/${encodeURI(`data/series/${folder}/${release}/${name}`)}`) })),
      );
      for (const b of batch) if (b.body) out.push({ disc: b.name.replace(/-summary\.txt$/i, ''), titles: parseSummary(b.body) });
    }
    return out;
  });
}

export interface DiscDbDiscMatch {
  folder: string;
  release: string;
  disc: string;
  titles: Record<string, string>;
  summary: SummaryTitle[];
  url: string;
}

/**
 * The disc in the drive, found in TheDiscDB by its shape.
 *
 * Every release of the series is looked through, because the same season comes as a season set, a complete
 * series box and a steelbook, and which of those is in the drive is not something the label reliably says.
 */
export async function lookupDisc(
  series: { title: string; year?: number },
  ours: DiscTitle[],
  onNote?: (line: string) => void,
): Promise<DiscDbDiscMatch | null> {
  if (!series.title.trim() || ours.length < 2) return null;
  return lookupInFolder(seriesFolder(series.title.trim(), series.year), ours, undefined, onNote);
}

/**
 * The disc in the drive, found by its shape inside one series folder - and, when `release` is given, inside
 * one release of it.
 *
 * Scoping matters for more than speed. A complete-series box is fifty-odd discs across two releases, and
 * narrowing to the release the person says they are holding is the difference between the right disc and the
 * first disc that happens to fit.
 */
export async function lookupInFolder(
  folder: string,
  ours: DiscTitle[],
  release?: string,
  onNote?: (line: string) => void,
): Promise<DiscDbDiscMatch | null> {
  const releases = release ? [release] : await releasesFor(folder);
  // Nothing under that name is a different answer from nothing that matches, and only one of them is the
  // user's to do something about: the folder carries the year, and a series whose year nobody agreed on is
  // looked for somewhere that was never going to hold it.
  if (!releases.length) {
    onNote?.(`TheDiscDB has nothing filed under "${folder}" - if that is the right series, its year may be written differently there`);
    return null;
  }
  const fits: (DiscDbDiscMatch & { score: number })[] = [];
  for (const rel of releases) {
    for (const disc of await discSummaries(folder, rel)) {
      const { named, hit } = describesDisc(ours, disc.titles);
      if (!discMatches(ours, disc.titles)) continue;
      const titles = summaryToTitles(disc.titles);
      if (!Object.keys(titles).length) continue;
      fits.push({
        folder,
        release: rel,
        disc: disc.disc,
        titles,
        summary: disc.titles,
        url: `${THEDISCDB_SITE}/series/${slugify(folder)}`,
        score: hit / named,
      });
    }
  }
  if (!fits.length) return null;

  // More than one disc can fit, and usually that means nothing: a box set and its repackage hold the same
  // disc, and either copy of the answer is the answer. It only matters when the copies disagree - then there
  // is no way to tell which disc is in the drive, and picking the first one found is picking at random.
  // compared by what they say, not by the order they happen to say it in: the same disc catalogued twice is
  // written down in whatever order the titles came off it
  const answers = new Set(fits.map((f) => canonicalMapping(f.titles)));
  if (answers.size > 1) {
    onNote?.(
      `TheDiscDB has ${fits.length} discs that fit this one and they disagree about the episodes (${fits
        .map((f) => `${f.release} · ${f.disc}`)
        .join(', ')}) - open the right one on thediscdb.com and paste its link`,
    );
    return null;
  }
  return fits.sort((a, b) => b.score - a.score)[0];
}

/** A title mapping as one comparable string, so two copies of one answer are one answer. */
export function canonicalMapping(titles: Record<string, string>): string {
  return Object.entries(titles)
    .map(([k, v]) => `${k.toLowerCase()}=${v}`)
    .sort()
    .join(',');
}

/** "Breaking Bad (2008)" → "breaking-bad-2008", the shape the site's own URLs use. */
export function slugify(folder: string): string {
  return folder
    .toLowerCase()
    .replace(/[()]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// ---- a disc somebody pointed at ------------------------------------------------------------------

/**
 * Being told which disc this is.
 *
 * Matching by shape answers most discs, but it cannot answer the ones where Rexarr never gets as far as
 * looking: the series folder is built from the *arr title and year, so a year the two sources disagree about
 * means there is nothing to search. Rather than guess harder, this takes the answer from the person holding
 * the disc - they are looking at its page - and treats it as the ground truth it is.
 */
export interface DiscDbRef {
  kind: 'series' | 'movie';
  /** "supernatural-2005", as the site's own address spells it. */
  slug: string;
  /** "2021-complete-series-blu-ray", which is also the folder name in the data repo. */
  release?: string;
  /** "s08d01": the disc's own slug, which lives inside discNN.json rather than in the file name. */
  disc?: string;
}

/**
 * A thediscdb.com address, as far down as it goes: the series, one of its releases, or one disc.
 *
 * Typed-in addresses arrive without a scheme and with stray whitespace, and copied ones arrive with a query
 * or a fragment on the end, so all of that is tolerated. What is not tolerated is another host: this says
 * where to read, and reading it is a request Rexarr makes on the user's behalf.
 */
export function parseDiscDbUrl(input: string): DiscDbRef | null {
  const raw = (input ?? '').trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  if (!/^https?:$/i.test(url.protocol)) return null;
  if (!/^(www\.)?thediscdb\.com$/i.test(url.hostname)) return null;
  const parts = url.pathname.split('/').filter(Boolean).map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  });
  const kind = parts[0]?.toLowerCase();
  if (kind !== 'series' && kind !== 'movie') return null;
  const slug = parts[1]?.toLowerCase();
  if (!slug) return null;
  const ref: DiscDbRef = { kind, slug };
  if (parts[2]?.toLowerCase() === 'releases' && parts[3]) {
    ref.release = parts[3];
    if (parts[4]?.toLowerCase() === 'discs' && parts[5]) ref.disc = parts[5].toLowerCase();
  }
  return ref;
}

/** The disc page an answer came from, so what is shown links back to what was read. */
export function discPageUrl(ref: DiscDbRef): string {
  const path = [ref.kind, ref.slug, ref.release && 'releases', ref.release, ref.disc && 'discs', ref.disc].filter(Boolean);
  return `${THEDISCDB_SITE}/${path.join('/')}`;
}

/** "s08d01" → season 8, disc 1. Their disc slugs run in that order, which is what makes them searchable. */
export function discSlugOrder(slug: string): [number, number] | null {
  const m = /^s(\d+)d(\d+)$/i.exec(slug.trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** The folder a slug in an address points at. */
export async function folderForSlug(slug: string, hint?: { title?: string; year?: number }): Promise<string | null> {
  // Nearly always the series being ripped, in which case the answer is already in hand and costs nothing.
  if (hint?.title?.trim()) {
    const folder = seriesFolder(hint.title.trim(), hint.year);
    if (slugify(folder) === slug) return folder;
  }
  return cached(`folder:${slug}`, async () => {
    // Otherwise it has to be looked up by listing them, which GitHub caps at a thousand entries - the reason
    // the hint above exists rather than this being the only path.
    const body = await json<{ name: string; type: string }[]>(`${API}/contents/data/series`);
    const dirs = (Array.isArray(body) ? body : []).filter((e) => e.type === 'dir');
    return dirs.find((e) => slugify(e.name) === slug)?.name ?? null;
  });
}

/** One disc as the data repo's JSON has it, which carries the disc's slug and the same titles as the summary. */
export interface DiscJson {
  Slug?: string;
  Name?: string;
  Titles?: {
    SourceFile?: string;
    SegmentMap?: string;
    Duration?: string;
    Item?: { Title?: string; Type?: string; Season?: string | number; Episode?: string | number } | null;
  }[];
}

/**
 * A disc's JSON as the same titles `parseSummary` produces, so a disc read either way ends up in one mapper.
 *
 * Titles with nothing said about them are kept: they are not episodes, but they are part of the disc's shape,
 * and leaving them out would make a disc look unlike itself.
 */
export function summaryFromJson(body: DiscJson | null | undefined): SummaryTitle[] {
  const num = (v: unknown): number | undefined =>
    typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v.trim()) : undefined;
  const out: SummaryTitle[] = [];
  for (const t of body?.Titles ?? []) {
    if (!t?.SourceFile) continue;
    const item = t.Item ?? {};
    const label = item.Episode === undefined || item.Episode === null ? undefined : String(item.Episode).trim() || undefined;
    out.push({
      name: item.Title ?? '',
      sourceFile: t.SourceFile,
      segmentMap: t.SegmentMap ?? undefined,
      durationSeconds: parseDuration(t.Duration ?? ''),
      type: item.Type ?? '',
      season: num(item.Season),
      episode: num(item.Episode),
      episodeLabel: label,
    });
  }
  return out;
}

/**
 * Episodes the disc holds that Rexarr cannot name: one playlist covering several of them, written "1-6".
 *
 * Worth reporting rather than dropping. A disc like that is not a failed lookup - the answer is right there,
 * and it is one file holding six episodes, which is a thing Rexarr does not yet produce.
 */
export function episodeRanges(titles: SummaryTitle[]): string[] {
  return titles
    .filter((t) => /episode/i.test(t.type) && t.episode === undefined && t.episodeLabel && /\d/.test(t.episodeLabel))
    .map((t) => `S${String(t.season ?? 0).padStart(2, '0')}E${t.episodeLabel}`);
}

/** The disc JSONs a release holds, in disc order. */
export async function discFiles(folder: string, release: string): Promise<string[]> {
  return cached(`files:${folder}/${release}`, async () => {
    const body = await json<{ name: string; type: string }[]>(`${API}/contents/${encodeURI(`data/series/${folder}/${release}`)}`);
    return (Array.isArray(body) ? body : [])
      .filter((e) => e.type === 'file' && /^disc\d+\.json$/i.test(e.name))
      .map((e) => e.name.replace(/\.json$/i, ''))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  });
}

async function discJson(folder: string, release: string, name: string): Promise<DiscJson | null> {
  return cached(`disc:${folder}/${release}/${name}`, () =>
    json<DiscJson>(`${RAW}/${encodeURI(`data/series/${folder}/${release}/${name}.json`)}`),
  );
}

/**
 * Which file in a release is the disc with this slug.
 *
 * The slug is inside each file rather than in its name, and a complete-series box is nearly sixty files of a
 * few hundred kilobytes each, so reading them all to find one is rude to a service that owes us nothing.
 * Their slugs run in file order, so this bisects instead - six reads rather than sixty - and only falls back
 * to reading the rest when a disc turns up whose slug is not of that shape and the order cannot be trusted.
 */
export async function findDiscBySlug(
  folder: string,
  release: string,
  files: string[],
  slug: string,
): Promise<{ name: string; json: DiscJson } | null> {
  const want = discSlugOrder(slug);
  const seen = new Set<string>();
  let ordered = Boolean(want);
  let lo = 0;
  let hi = files.length - 1;
  while (want && ordered && lo <= hi) {
    const mid = (lo + hi) >> 1;
    const name = files[mid];
    seen.add(name);
    const body = await discJson(folder, release, name);
    const its = body?.Slug?.trim().toLowerCase();
    if (its === slug && body) return { name, json: body };
    const order = its ? discSlugOrder(its) : null;
    if (!order) {
      ordered = false;
      break;
    }
    if (order[0] - want[0] || order[1] - want[1]) {
      const cmp = order[0] - want[0] || order[1] - want[1];
      if (cmp < 0) lo = mid + 1;
      else hi = mid - 1;
    } else break; // same season and disc, different spelling: not findable by order
  }
  if (ordered) return null;
  const rest = files.filter((f) => !seen.has(f));
  for (let i = 0; i < rest.length; i += 6) {
    const batch = await Promise.all(
      rest.slice(i, i + 6).map(async (name) => ({ name, json: await discJson(folder, release, name) })),
    );
    const hit = batch.find((b) => b.json?.Slug?.trim().toLowerCase() === slug);
    if (hit?.json) return { name: hit.name, json: hit.json };
  }
  return null;
}

export interface DiscDbUrlResult {
  match: DiscDbDiscMatch;
  /**
   * The disc in the drive holds the playlists the named disc holds. False means the link is probably for a
   * different disc - it is applied anyway, because somebody looking at the disc beats a match on durations,
   * but it is the one thing worth saying out loud.
   */
  shapeAgrees: boolean;
  /** Episodes on it that cannot be named, as `episodeRanges` reports them. */
  ranges: string[];
}

/**
 * The disc a thediscdb.com address names, ready to apply.
 *
 * An address that stops at the series or the release still helps: it says where to look, and the disc in the
 * drive is then matched by shape inside that much smaller haystack. An address for one disc skips matching
 * altogether.
 *
 * Failures are messages for a person, not codes: every one of them is something they can act on.
 */
export async function lookupDiscByUrl(
  input: string,
  ours: DiscTitle[],
  hint?: { title?: string; year?: number },
): Promise<DiscDbUrlResult> {
  const ref = parseDiscDbUrl(input);
  if (!ref) throw new Error('That is not a TheDiscDB address. Open the disc on thediscdb.com and copy the link from the address bar.');
  if (ref.kind === 'movie') throw new Error('That link is for a film, and a film has no episodes to map. Use the page for the series.');
  const folder = await folderForSlug(ref.slug, hint);
  if (!folder) throw new Error(`TheDiscDB has no series at /series/${ref.slug}. Check the link, or contribute the disc.`);

  if (!ref.disc) {
    // a reason, when there is one, beats the generic "nothing fits": being told two discs disagree is
    // actionable, and the action is to paste the link for one of them
    let why = '';
    const hit = await lookupInFolder(folder, ours, ref.release, (line) => {
      why = line;
    });
    if (!hit) {
      throw new Error(
        why ||
        (ref.release
          ? `None of the discs in ${folder} · ${ref.release} looks like the one in the drive. Open that disc's own page and copy its link.`
          : `No disc in ${folder} looks like the one in the drive. Open the disc's own page and copy its link.`),
      );
    }
    return { match: hit, shapeAgrees: true, ranges: episodeRanges(hit.summary) };
  }

  const files = await discFiles(folder, ref.release!);
  if (!files.length) throw new Error(`TheDiscDB has no release “${ref.release}” for ${folder}.`);
  const found = await findDiscBySlug(folder, ref.release!, files, ref.disc);
  if (!found) throw new Error(`${folder} · ${ref.release} has no disc “${ref.disc}”.`);
  const summary = summaryFromJson(found.json);
  const titles = summaryToTitles(summary);
  const ranges = episodeRanges(summary);
  if (!Object.keys(titles).length) {
    throw new Error(
      ranges.length
        ? `TheDiscDB has that disc, but it describes one playlist holding ${ranges.join(', ')} rather than an episode each, and Rexarr cannot name a file that way yet.`
        : 'TheDiscDB has that disc, but nothing on it is named yet, so there is nothing to take from it.',
    );
  }
  return {
    match: { folder, release: ref.release!, disc: found.json.Name?.trim() || found.name, titles, summary, url: discPageUrl(ref) },
    shapeAgrees: discMatches(ours, summary),
    ranges,
  };
}
