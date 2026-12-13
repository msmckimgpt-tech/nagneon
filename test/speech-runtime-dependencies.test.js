import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validatePackageCatalog } from '../scripts/lib/package-layout.mjs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const normalize = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');

function pins(path) {
  const result = new Map();
  for (const line of read(path).split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const match = /^([\w.-]+)==([\w.+-]+)$/.exec(line);
    assert.ok(match, 'Expected an exact dependency pin in ' + path);
    const key = normalize(match[1]);
    assert.ok(!result.has(key), 'Duplicate dependency ' + key);
    result.set(key, match[2]);
  }
  return result;
}

test('the downloadable audio pack contains the same versions as both Windows speech locks', () => {
  const expected = pins('requirements-speech.txt');
  assert.deepEqual(pins('scripts/speech-requirements.txt'), expected);
  const catalog = validatePackageCatalog(JSON.parse(read('shared/runtime-catalog.json')));
  const audio = catalog.components.find((c) => c.id === 'audio');
  const installed = new Map();
  for (const { path } of audio.files) {
    const match =
      /^resources\/speech\/python\/Lib\/site-packages\/([^/]+)-([^/-]+)\.dist-info\/METADATA$/.exec(
        path,
      );
    if (!match) continue;
    const key = normalize(match[1]);
    assert.ok(!installed.has(key), 'Multiple versions of ' + key);
    installed.set(key, match[2]);
  }
  assert.deepEqual(installed, expected);
  for (const dependency of ['av', 'certifi', 'filelock']) assert.ok(installed.has(dependency));
  assert.equal(audio.archive.name, 'audio-' + audio.contentId + '.ngpack');
  assert.ok(new URL(audio.archive.url).pathname.endsWith('/' + audio.archive.name));
});
