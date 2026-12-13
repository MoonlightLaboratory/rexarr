import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalMapping,
  describesDisc,
  discMatches,
  discPageUrl,
  discSlugOrder,
  episodeRanges,
  parseDiscDbUrl,
  parseDuration,
  parseSummary,
  seriesFolder,
  slugify,
  summaryFromJson,
  summaryToTitles,
} from './thediscdb.js';
import type { DiscTitle } from '../../../shared/types.js';

// a real disc summary from TheDiscDb, trimmed: data/series/1883 (2021)/2022-4k/disc01-summary.txt
const SUMMARY = `Name: 1883
Source file name: 00800.mpls
Duration: 1:06:55
Chapters count: 7
Size: 12.1 GB
Segment count: 1
Segment map: 1065
Type: Episode
Season: 1
Episode: 1
File name: 1883.S01.E01.1883.mkv

Name: Behind Us, A Cliff
Source file name: 00801.mpls
Duration: 0:59:12
Segment map: 1066
Type: Episode
Season: 1
Episode: 2

Name: Making 1883
Source file name: 01085.m2ts
Duration: 0:12:30
Type: Featurette
`;

const title = (id: number, sourceFile: string, durationSeconds: number): DiscTitle =>
  ({ id, name: `Title ${id}`, durationSeconds, sourceFile, sizeBytes: 0, chapters: 0, fileName: '', audio: [], subtitles: [] }) as DiscTitle;

test('a disc summary is read as what each title is', () => {
  const s = parseSummary(SUMMARY);
  assert.equal(s.length, 3);
  assert.deepEqual(s[0], { name: '1883', sourceFile: '00800.mpls', segmentMap: '1065', durationSeconds: 4015, type: 'Episode', season: 1, episode: 1, episodeLabel: '1' });
  assert.equal(s[2].type, 'Featurette');
  assert.equal(s[2].season, undefined, 'an extra has no episode number to take');

  // hours are not padded, and a block without a source file has nothing to match on
  assert.equal(parseDuration('1:06:55'), 4015);
  assert.equal(parseDuration('0:12:30'), 750);
  assert.equal(parseSummary('Name: Nothing\nDuration: 0:01:00\n').length, 0);
});

test('the summary becomes the mapping Rexarr already applies', () => {
  assert.deepEqual(summaryToTitles(parseSummary(SUMMARY)), {
    '00800.mpls': 'S01E01',
    '00801.mpls': 'S01E02',
    '01085.m2ts': 'extra:featurette',
  });
});

test('a disc is matched on its shape, not its label', () => {
  const theirs = parseSummary(SUMMARY);
  const ours = [title(0, '00800.mpls', 4015), title(1, '00801.mpls', 3552), title(2, '01085.m2ts', 750)];
  assert.equal(discMatches(ours, theirs), true);

  // MakeMKV rounds, and a re-authoring moves a second or two
  assert.equal(discMatches(ours.map((t) => ({ ...t, durationSeconds: t.durationSeconds + 3 })), theirs), true);
});

test('two discs of one season are not the same disc', () => {
  // This is the case that makes duration necessary rather than nice: 1883 disc 1 and disc 2 are pressed from
  // the same template and hold the very same playlist numbers. On playlists alone, disc 2 would be numbered as
  // disc 1 and nobody would be told.
  const theirs = parseSummary(SUMMARY);
  const sameNamesDifferentShow = [title(0, '00800.mpls', 2800), title(1, '00801.mpls', 2750), title(2, '01085.m2ts', 600)];
  assert.equal(discMatches(sameNamesDifferentShow, theirs), false);

  // and a disc that shares nothing is plainly not it
  assert.equal(discMatches([title(0, '00100.mpls', 4015), title(1, '00101.mpls', 3552)], theirs), false);
});

test('too little to compare is not a match', () => {
  const theirs = parseSummary(SUMMARY);
  assert.equal(discMatches([title(0, '00800.mpls', 4015)], theirs), false, 'one title in common is a coincidence');
  assert.equal(discMatches([], theirs), false);
  assert.equal(discMatches([title(0, '00800.mpls', 4015), title(1, '00801.mpls', 3552)], []), false);
});

test('a series is found where TheDiscDb files it', () => {
  assert.equal(seriesFolder('Breaking Bad', 2008), 'Breaking Bad (2008)');
  assert.equal(seriesFolder('1883', 2021), '1883 (2021)');
  assert.equal(seriesFolder('Firefly'), 'Firefly');
  assert.equal(slugify('Breaking Bad (2008)'), 'breaking-bad-2008');
  assert.equal(slugify('1883 (2021)'), '1883-2021');
});

// ---- being told which disc this is ---------------------------------------------------------------

test('a disc address is read down to the disc', () => {
  assert.deepEqual(parseDiscDbUrl('https://thediscdb.com/series/supernatural-2005/releases/2021-complete-series-blu-ray/discs/s08d01'), {
    kind: 'series',
    slug: 'supernatural-2005',
    release: '2021-complete-series-blu-ray',
    disc: 's08d01',
  });
  // typed without a scheme, pasted with a fragment, copied with a trailing slash, shouted
  assert.deepEqual(parseDiscDbUrl('  www.thediscdb.com/series/supernatural-2005/releases/2021-complete-series-blu-ray/discs/S08D01/?x=1#t  '), {
    kind: 'series',
    slug: 'supernatural-2005',
    release: '2021-complete-series-blu-ray',
    disc: 's08d01',
  });
});

test('an address that stops short still says where to look', () => {
  assert.deepEqual(parseDiscDbUrl('https://thediscdb.com/series/1883-2021'), { kind: 'series', slug: '1883-2021' });
  assert.deepEqual(parseDiscDbUrl('https://thediscdb.com/series/1883-2021/releases/2022-4k'), {
    kind: 'series',
    slug: '1883-2021',
    release: '2022-4k',
  });
  assert.equal(parseDiscDbUrl('https://thediscdb.com/movie/heat-1995')?.kind, 'movie');
});

test('anything that is not a disc page on their site is refused', () => {
  for (const bad of [
    '',
    '   ',
    'not a url',
    'https://thediscdb.com',
    'https://thediscdb.com/series',
    'https://thediscdb.com/contribute',
    'https://thediscdb.com.example.com/series/supernatural-2005',
    'https://example.com/series/supernatural-2005',
    'javascript:alert(1)//thediscdb.com/series/x',
  ]) {
    assert.equal(parseDiscDbUrl(bad), null, bad);
  }
});

test('the address an answer came from is the address it is shown with', () => {
  const ref = parseDiscDbUrl('thediscdb.com/series/supernatural-2005/releases/2021-complete-series-blu-ray/discs/s08d01')!;
  assert.equal(discPageUrl(ref), 'https://thediscdb.com/series/supernatural-2005/releases/2021-complete-series-blu-ray/discs/s08d01');
  assert.equal(discPageUrl({ kind: 'series', slug: '1883-2021' }), 'https://thediscdb.com/series/1883-2021');
});

test('disc slugs sort by season and then by disc', () => {
  assert.deepEqual(discSlugOrder('s08d01'), [8, 1]);
  assert.deepEqual(discSlugOrder('S14D03'), [14, 3]);
  assert.equal(discSlugOrder('bonus-disc'), null);
  // the order a bisect relies on: 2 before 10, not after it
  const slugs = ['s01d01', 's02d01', 's10d01'].map((s) => discSlugOrder(s)!);
  assert.deepEqual([...slugs].sort((a, b) => a[0] - b[0] || a[1] - b[1]), slugs);
});

// data/series/Supernatural (2005)/2021-complete-series-blu-ray/disc29.json, trimmed
const DISC_JSON = {
  Index: 29,
  Slug: 'S08D02',
  Name: 'Season 8, Disc 2',
  Titles: [
    { SourceFile: '00054.mpls', SegmentMap: '54', Duration: '0:42:29', Item: { Title: 'Torn and Frayed', Type: 'Episode', Season: '8', Episode: '10' } },
    { SourceFile: '00202.mpls', Duration: '0:01:22', Item: { Title: 'Deleted Scenes', Type: 'DeletedScene', Season: '8' } },
    { SourceFile: '00101.mpls', Duration: '4:20:33', Item: null },
  ],
};

test('a disc read as JSON says the same thing as its summary', () => {
  const titles = summaryFromJson(DISC_JSON);
  assert.deepEqual(titles[0], {
    name: 'Torn and Frayed',
    sourceFile: '00054.mpls',
    segmentMap: '54',
    durationSeconds: 42 * 60 + 29,
    type: 'Episode',
    season: 8,
    episode: 10,
    episodeLabel: '10',
  });
  // a title nobody has said anything about is still part of the disc's shape
  assert.equal(titles.length, 3);
  assert.equal(titles[2].type, '');
  assert.deepEqual(summaryToTitles(titles), { '00054.mpls': 'S08E10', '00202.mpls': 'extra' });
  assert.deepEqual(summaryFromJson(null), []);
});

test('one playlist holding six episodes is reported, not dropped', () => {
  // the shape the early discs of a complete-series box take: "Episode: 1-6"
  const titles = summaryFromJson({
    Titles: [{ SourceFile: '00100.mpls', Duration: '4:20:33', Item: { Title: 'Season 1 Episodes 1-6', Type: 'Episode', Season: '1', Episode: '1-6' } }],
  });
  assert.equal(titles[0].episode, undefined);
  assert.equal(titles[0].episodeLabel, '1-6');
  // nothing is mapped, because Rexarr cannot name one file as six episodes - but it can say so
  assert.deepEqual(summaryToTitles(titles), {});
  assert.deepEqual(episodeRanges(titles), ['S01E1-6']);
  assert.deepEqual(episodeRanges(parseSummary(SUMMARY)), []);
});

test('a disc described in part is still that disc', () => {
  // The case that sent somebody to the issue tracker: a season disc of a complete-series box. TheDiscDB
  // describes the six episodes and two extras; the disc itself holds thirty-five playlists, and MakeMKV lists
  // a dozen of them. Asking for most of the disc to be described fails every disc of this shape.
  const theirs = summaryFromJson({
    Titles: [
      { SourceFile: '00051.mpls', Duration: '0:42:27', Item: { Type: 'Episode', Season: '8', Episode: '7' } },
      { SourceFile: '00057.mpls', Duration: '0:42:25', Item: { Type: 'Episode', Season: '8', Episode: '8' } },
      { SourceFile: '00053.mpls', Duration: '0:42:25', Item: { Type: 'Episode', Season: '8', Episode: '9' } },
      { SourceFile: '00054.mpls', Duration: '0:42:29', Item: { Type: 'Episode', Season: '8', Episode: '10' } },
      { SourceFile: '00055.mpls', Duration: '0:42:29', Item: { Type: 'Episode', Season: '8', Episode: '11' } },
      { SourceFile: '00058.mpls', Duration: '0:42:19', Item: { Type: 'Episode', Season: '8', Episode: '12' } },
      // on the disc, described by nobody
      { SourceFile: '00000.mpls', Duration: '0:00:30', Item: null },
      { SourceFile: '00101.mpls', Duration: '4:20:33', Item: null },
    ],
  });
  const ours = [
    title(0, '00051.mpls', 2547),
    title(1, '00057.mpls', 2545),
    title(2, '00053.mpls', 2545),
    title(3, '00054.mpls', 2549),
    title(4, '00055.mpls', 2549),
    title(5, '00058.mpls', 2539),
    // the rest of what MakeMKV lists, which nobody has catalogued
    title(6, '00071.mpls', 2540),
    title(7, '00075.mpls', 2547),
    title(8, '00402.mpls', 300),
    title(9, '00101.mpls', 15633),
  ];
  assert.equal(discMatches(ours, theirs), true);
  assert.deepEqual(describesDisc(ours, theirs), { named: 6, hit: 6 });

  // A disc described in some depth may miss one - a re-authoring, or a playlist MakeMKV passed over - but not
  // two, and the next disc of the same season misses four: it reuses three playlist numbers at episode length
  // and nothing else.
  const without = (...files: string[]) => ours.filter((t) => !files.includes(t.sourceFile!));
  assert.equal(discMatches(without('00051.mpls'), theirs), true, 'five of six described');
  assert.equal(discMatches(without('00051.mpls', '00057.mpls'), theirs), false, 'four of six described');
  assert.equal(discMatches(without('00051.mpls', '00057.mpls', '00058.mpls'), theirs), false);
});

test('a disc described by two titles has to agree on both', () => {
  const sparse = summaryFromJson({
    Titles: [
      { SourceFile: '00800.mpls', Duration: '1:06:55', Item: { Type: 'Episode', Season: '1', Episode: '1' } },
      { SourceFile: '00801.mpls', Duration: '0:59:12', Item: { Type: 'Episode', Season: '1', Episode: '2' } },
    ],
  });
  assert.equal(discMatches([title(0, '00800.mpls', 4015), title(1, '00801.mpls', 3552)], sparse), true);
  // half of two is a coincidence, not a disc
  assert.equal(discMatches([title(0, '00800.mpls', 4015), title(1, '00999.mpls', 3552)], sparse), false);
});

test('the same answer written in two orders is one answer', () => {
  // a box set and its repackage hold the same disc, catalogued twice, in whatever order the titles came off it
  assert.equal(
    canonicalMapping({ '00054.mpls': 'S08E10', '00051.mpls': 'S08E07' }),
    canonicalMapping({ '00051.MPLS': 'S08E07', '00054.mpls': 'S08E10' }),
  );
  assert.notEqual(canonicalMapping({ '00051.mpls': 'S08E07' }), canonicalMapping({ '00051.mpls': 'S08E08' }));
});
