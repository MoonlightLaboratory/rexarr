import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sweepSkipsFolder } from './arrImport.js';
import type { DiscRip } from '../../../shared/types.js';

const rip = (deliver: boolean) => ({ options: { transcode: true, deliver, eject: false, keepRaw: false } }) as DiscRip;

/**
 * https://github.com/MoonlightLaboratory/rexarr/issues/7 - a disc ripped with "Import into Sonarr" unticked was
 * imported anyway, ten minutes later, by the sweep that picks up whatever is left in the rip folder. The rip
 * itself honoured the box; the sweep had never heard of it.
 */
test('the automatic sweep leaves a rip that was told not to import', () => {
  assert.equal(sweepSkipsFolder(rip(false), true), true);
});

test('the automatic sweep still retries a rip that meant to import and could not', () => {
  // this is what the sweep is for: an import that failed, or that finished while Sonarr was down
  assert.equal(sweepSkipsFolder(rip(true), true), false);
});

test('a folder no rip owns is still imported - files put there by hand are the other half of the feature', () => {
  assert.equal(sweepSkipsFolder(undefined, true), false);
});

test('pressing Import now imports everything, including what was told not to', () => {
  // the sweep must not override the tickbox; a person pressing the button is a new instruction, not the old one
  assert.equal(sweepSkipsFolder(rip(false), false), false);
  assert.equal(sweepSkipsFolder(rip(true), false), false);
  assert.equal(sweepSkipsFolder(undefined, false), false);
});
