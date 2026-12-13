import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('SettingsDialog panels scroll cleanly and checkboxes keep compact alignment', async () => {
  const [dialogTsx, settingsCss, styleCss, nativeAudioTsx, routingTsx] = await Promise.all([
    readFile('src/SettingsDialog.tsx', 'utf8'),
    readFile('src/settings-dialog.css', 'utf8'),
    readFile('src/style.css', 'utf8'),
    readFile('src/NativeAudioSettings.tsx', 'utf8'),
    readFile('src/ProviderRouting.tsx', 'utf8'),
  ]);

  assert.match(dialogTsx, /className="settings-panel"\s+role="tabpanel"/);

  assert.match(settingsCss, /\.settings-body\{[^}]*min-height:0[^}]*overflow:hidden/);
  assert.match(
    settingsCss,
    /\.settings-panel\{[^}]*min-height:0[^}]*(?:overflow-y:\s*auto|overflow:\s*auto)/,
  );
  assert.match(settingsCss, /\.settings-panel\s+\.set-check\{[^}]*display:\s*flex/);
  assert.match(
    settingsCss,
    /\.settings-panel\s+\.set-check\s*>\s*input\[type=checkbox\]\{[^}]*width:\s*16px[^}]*padding:\s*0/,
  );
  assert.match(settingsCss, /\.routing-card\s*>\s*label\.set-check\{[^}]*display:\s*flex/);

  assert.match(styleCss, /input:not\(\[type='checkbox'\]\):not\(\[type='radio'\]\),\s*textarea,\s*select\s*\{/);
  assert.match(
    styleCss,
    /input\[type='checkbox'\],\s*input\[type='radio'\]\s*\{[^}]*width:\s*16px;[^}]*padding:\s*0;/,
  );

  assert.match(nativeAudioTsx, /<label className="set-check">/);
  assert.match(routingTsx, /<label className="set-check">/);
});
