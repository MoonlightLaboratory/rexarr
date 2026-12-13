import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DiscManager } from './manager.js';
import type { DiscTitle } from '../../../shared/types.js';

const t = (id: number, durationSeconds: number): DiscTitle => ({ id, name: `Title ${id}`, durationSeconds, sizeBytes: 0, chapters: 0, fileName: `t${id}.mkv`, audio: [], subtitles: [] });

test('detects a play-all title that equals the sum of the episodes', () => {
  const titles = [t(0, 4 * 1420), t(1, 1420), t(2, 1420), t(3, 1420), t(4, 1420)];
  assert.deepEqual(DiscManager.playAllTitles(titles), [0]);
});

test('detects play-all even when extras are present', () => {
  const titles = [t(0, 1420), t(1, 1420), t(2, 1420), t(3, 3 * 1420 + 10), t(4, 300)];
  assert.deepEqual(DiscManager.playAllTitles(titles), [3]);
});

test('no play-all on a movie disc', () => {
  assert.deepEqual(DiscManager.playAllTitles([t(0, 7200), t(1, 900), t(2, 600)]), []);
  assert.deepEqual(DiscManager.playAllTitles([t(0, 7200)]), []);
});

// ---- a catalogued disc says what is on it --------------------------------------------------------

const src = (id: number, sourceFile: string): DiscTitle => ({ ...t(id, 2545), sourceFile });

test('titles a catalogued disc does not mention are not ripped as episodes', () => {
  // six episodes, and six more playlists the disc also carries: the same episodes again, an alternate cut, the
  // feature re-chaptered. Numbered in disc order they rip as twelve episodes, half of them named wrongly.
  const rip = {
    titles: [0, 1, 2, 3, 4, 5].map((i) => src(i, `0005${i}.mpls`)).concat([6, 7, 8, 9, 10, 11].map((i) => src(i, `0007${i}.mpls`))),
    selectedTitleIds: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    episodeMap: Object.fromEntries([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => [i, i + 1])),
    titleRoles: {} as Record<string, { kind: 'episode' }>,
  };
  const described = Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [`0005${i}.mpls`, `S08E0${i + 7}`]));
  assert.equal(DiscManager.keepOnlyDescribed(rip, described), 6);
  assert.deepEqual(rip.selectedTitleIds, [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(Object.keys(rip.episodeMap), ['0', '1', '2', '3', '4', '5']);
});

test('a disc nobody described is left exactly as it was', () => {
  const rip = { titles: [src(0, '00050.mpls'), src(1, '00051.mpls')], selectedTitleIds: [0, 1], episodeMap: { 0: 1, 1: 2 } };
  // nothing in the mapping is on this disc: that is a failed lookup, not a disc of no episodes
  assert.equal(DiscManager.keepOnlyDescribed(rip, { '09999.mpls': 'S01E01' }), 0);
  assert.deepEqual(rip.selectedTitleIds, [0, 1]);
  assert.deepEqual(rip.episodeMap, { 0: 1, 1: 2 });
});

test('a title the disc calls an extra keeps no episode number', () => {
  const rip = {
    titles: [src(0, '00050.mpls'), src(1, '00202.mpls')],
    selectedTitleIds: [0, 1],
    episodeMap: { 0: 1, 1: 2 },
    titleRoles: { '1': { kind: 'extra' as const, type: 'extra' as const } },
  };
  DiscManager.keepOnlyDescribed(rip, { '00050.mpls': 'S08E07', '00202.mpls': 'extra' });
  assert.deepEqual(rip.selectedTitleIds, [0, 1], 'the extra is on the disc and stays ticked');
  assert.deepEqual(rip.episodeMap, { 0: 1 }, 'but it is not episode 2');
});
