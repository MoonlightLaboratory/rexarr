import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * https://github.com/MoonlightLaboratory/rexarr/issues/6 - the Alpine entrypoint runs the app with HOME set to
 * the data directory and the Debian one did not, so makemkvcon in the MakeMKV image looked for its registration
 * key in a home directory that does not exist and reported itself unregistered.
 *
 * The two scripts are the same script written twice, for two package managers. Anything they must both do is
 * worth checking in both, because the bug was not in either one - it was in the gap between them.
 */
for (const file of ['docker/entrypoint.sh', 'docker/entrypoint-debian.sh']) {
  test(`${file} runs the app with HOME in the data directory`, () => {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    const exec = text.split('\n').find((l) => /^\s*exec (su-exec|gosu)/.test(l));
    assert.ok(exec, 'no line drops privileges and execs the app');
    assert.match(
      exec!,
      /env HOME="\$DATA_DIR"/,
      'makemkvcon, fre:ac and GLib all read HOME; without this they look in a home directory that was never created',
    );
  });
}
