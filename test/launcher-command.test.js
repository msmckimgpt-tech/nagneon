import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, readFile, copyFile, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { createPackageWithOptions } from '@electron/asar';
import { writePackageCapabilities } from '../scripts/lib/package-capabilities.mjs';

test('stable launchers never change script policy or search the current directory for a runtime', async () => {
  for (const file of ['Start-Nagneon.cmd', 'scripts/Launcher-Command.ps1', 'scripts/Launcher-Executable.ps1', 'scripts/Install-NagneonRelease.ps1']) {
    const text = await readFile(file, 'utf8');
    assert.doesNotMatch(text, /ExecutionPolicy|Set-ExecutionPolicy|Unblock-File|EncodedCommand/i, file);
  }
  const installer = await readFile('scripts/Install-NagneonRelease.ps1', 'utf8');
  assert.match(installer, /Build-NagneonGuiLauncher/);
  assert.doesNotMatch(installer, /Get-NagneonLauncherCommand/);
});

test('real CMD entrypoints select once, quote paths and preserve failures without retry', {
  skip: process.platform !== 'win32',
}, async () => {
  await mkdir('artifacts/launcher-command-tests', { recursive: true });
  const root = await mkdtemp(resolve('artifacts/launcher-command-tests/run-'));
  const script = join(root, 'generate.ps1');
  await writeFile(script, `param([string]$Helper,[string]$Output)
$ErrorActionPreference = 'Stop'
. $Helper
[IO.File]::WriteAllText((Join-Path $Output 'repository.cmd'), (Get-NagneonLauncherCommand), [Text.Encoding]::ASCII)
[IO.File]::WriteAllText((Join-Path $Output 'installed.cmd'), (Get-NagneonLauncherCommand -Installed), [Text.Encoding]::ASCII)
`);
  const standard = join(process.env.ProgramFiles, 'PowerShell/7/pwsh.exe');
  const store = join(process.env.LOCALAPPDATA, 'Microsoft/WindowsApps/pwsh.exe');
  const legacy = join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  // Packaged development hosts can see a redirected WindowsApps directory.
  // An explicitly configured test host avoids conflating that view with the
  // native launcher. Never retry a rejected script with another engine.
  const engine = process.env.NAGNEON_TEST_POWERSHELL ||
    (existsSync(standard) ? standard : existsSync(store) ? store : legacy);
  const generated = spawnSync(engine, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', script,
    '-Helper', resolve('scripts/Launcher-Command.ps1'), '-Output', root], {
    encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  assert.equal(generated.status, 0, generated.stderr || generated.error?.message);
  assert.equal((await readFile(join(root, 'repository.cmd'), 'utf8')).replaceAll('\r\n', '\n'),
    (await readFile('Start-Nagneon.cmd', 'utf8')).replaceAll('\r\n', '\n'));

  // An executable fixture records actual Windows argument parsing and selection.
  // It cannot execute PowerShell, launch the app or access a real profile.
  const source = join(root, 'Recorder.cs');
  const recorder = join(root, 'recorder.exe');
  await writeFile(source, `using System; using System.IO; using System.Reflection; using System.Text;
class Recorder {
  static int Main(string[] args) {
    var values = new string[args.Length + 1];
    values[0] = Assembly.GetExecutingAssembly().Location;
    Array.Copy(args, 0, values, 1, args.Length);
    for (int i = 0; i < values.Length; i++) values[i] = Convert.ToBase64String(Encoding.UTF8.GetBytes(values[i]));
    File.AppendAllText(Environment.GetEnvironmentVariable("NAGNEON_FIXTURE_OUTPUT"), String.Join(",", values) + "\\n");
    return int.Parse(Environment.GetEnvironmentVariable("NAGNEON_FIXTURE_EXIT"));
  }
}`);
  const compiler = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const compiled = spawnSync(compiler, ['/nologo', '/target:exe', '/platform:x64',
    `/out:${recorder}`, source], {
    encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  assert.equal(compiled.status, 0, compiled.stdout + compiled.stderr);
  const observations = [];
  for (const installed of [false, true]) {
    for (const variant of ['standard', 'store', 'legacy', 'failure']) {
      const home = join(root, `${installed ? 'installed' : 'repository'} ${variant} ! & 한글`);
      const paths = {
        standard: join(home, 'program files/PowerShell/7/pwsh.exe'),
        store: join(home, 'local/Microsoft/WindowsApps/pwsh.exe'),
        legacy: join(home, 'windows/System32/WindowsPowerShell/v1.0/powershell.exe'),
      };
      const available = variant === 'standard' || variant === 'failure'
        ? ['standard', 'store', 'legacy'] : variant === 'store' ? ['store', 'legacy'] : ['legacy'];
      for (const key of available) {
        await mkdir(dirname(paths[key]), { recursive: true });
        await copyFile(recorder, paths[key]);
      }
      const entry = join(home, 'Start-Nagneon.cmd');
      await copyFile(join(root, installed ? 'installed.cmd' : 'repository.cmd'), entry);
      const output = join(home, 'calls.jsonl');
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
        !['programfiles', 'localappdata', 'systemroot'].includes(key.toLowerCase())));
      Object.assign(env, {
        ProgramFiles: join(home, 'program files'), LOCALAPPDATA: join(home, 'local'),
        SystemRoot: join(home, 'windows'), NAGNEON_FIXTURE_OUTPUT: output,
        NAGNEON_FIXTURE_EXIT: variant === 'failure' ? '37' : '0',
      });
      // Windows reconstructs ProgramFiles when starting cmd.exe. Set the
      // synthetic directories inside the owning CMD, before calling the entry.
      const driver = join(home, 'fixture-driver.cmd');
      await writeFile(driver, ['@echo off', 'setlocal DisableDelayedExpansion',
        'set "ProgramFiles=%~dp0program files"',
        'set "LOCALAPPDATA=%~dp0local"',
        'set "SystemRoot=%~dp0windows"',
        // The product intentionally pauses on failure. A synthetic caller must
        // supply deterministic EOF, rather than racing a pre-fed console key.
        'call "%~dp0Start-Nagneon.cmd" <nul', 'exit /b %errorlevel%', ''].join('\r\n'), 'ascii');
      const run = spawnSync(join(process.env.SystemRoot, 'System32/cmd.exe'),
        ['/d', '/s', '/c', `""${driver}""`], {
          encoding: 'utf8', windowsHide: true, windowsVerbatimArguments: true,
          timeout: 10000, input: '\r\n', env,
        });
      await writeFile(join(home, 'process.json'), JSON.stringify({ status: run.status,
        stdout: run.stdout, stderr: run.stderr, error: run.error?.message }, null, 2));
      assert.equal(run.status, variant === 'failure' ? 37 : 0, run.stdout + run.stderr || run.error?.message);
      const calls = (await readFile(output, 'utf8')).trim().split('\n').map(line => {
        const [executable, ...args] = line.split(',').map(value => Buffer.from(value, 'base64').toString('utf8'));
        return { executable, args };
      });
      observations.push({ installed, variant, status: run.status, calls });
      assert.equal(calls.length, 1, 'A failed engine must never invoke another runtime');
      assert.equal(calls[0].executable, paths[variant === 'failure' ? 'standard' : variant]);
      assert.deepEqual(calls[0].args, ['-NoLogo', '-NoProfile', '-File',
        join(home, installed ? 'Start-InstalledNagneon.ps1' : 'scripts/Start-InstalledNagneon.ps1'),
        ...(installed ? ['-InstallRoot', home + '\\.'] : [])]);
    }
  }
  await writeFile(join(root, 'result.json'), JSON.stringify({ passed: true, engine, observations }, null, 2));
});

test(
  'native Windows GUI launcher uses WinExe subsystem, verifies integrity and exits without console',
  { skip: process.platform !== 'win32' },
  async () => {
    await mkdir('artifacts/gui-launcher-tests', { recursive: true });
    const root = await mkdtemp(resolve('artifacts/gui-launcher-tests/run-'));
    const install = join(root, 'install ! & 한글');
    const pkgDir = join(install, 'versions/0.1.18-test');
    const appSrc = join(root, 'app-src');
    const roaming = join(root, 'roaming');
    const local = join(root, 'local');
    const profile = join(roaming, 'backseat-studio');
    await mkdir(join(pkgDir, 'resources'), { recursive: true });
    await mkdir(join(appSrc, 'shared'), { recursive: true });
    await mkdir(join(profile, 'data'), { recursive: true });
    await mkdir(local, { recursive: true });

    const compiler = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
    const childCs = join(root, 'ChildApp.cs');
    const targetExe = join(pkgDir, 'Nagneon.exe');
    await writeFile(
      childCs,
      `using System;
using System.IO;
using System.Reflection;
using System.Text;
using System.Threading;
[assembly: AssemblyVersion("0.1.18.0")]
[assembly: AssemblyFileVersion("0.1.18.0")]
[assembly: AssemblyInformationalVersion("0.1.18")]
class ChildApp {
  static int Main(string[] args) {
    Thread.Sleep(1200);
    string marker = Environment.GetEnvironmentVariable("NAGNEON_TEST_MARKER");
    if (!string.IsNullOrEmpty(marker)) {
      string payload = Directory.GetCurrentDirectory() + "\\n" + string.Join("|", args);
      File.WriteAllText(marker, payload, new UTF8Encoding(false));
    }
    return 0;
  }
}`,
    );
    const compiledChild = spawnSync(
      compiler,
      ['/nologo', '/target:winexe', '/platform:x64', `/out:${targetExe}`, childCs],
      { encoding: 'utf8', windowsHide: true, timeout: 30000 },
    );
    assert.equal(compiledChild.status, 0, compiledChild.stdout + compiledChild.stderr);

    await writeFile(join(appSrc, 'package.json'), JSON.stringify({ version: '0.1.18' }));
    await writeFile(
      join(appSrc, 'shared/profile-reader.json'),
      JSON.stringify({ schema: 'nagneon.profile-reader/1', reader: 5 }),
    );
    await createPackageWithOptions(appSrc, join(pkgDir, 'resources/app.asar'), {});
    const cap = await writePackageCapabilities(pkgDir);
    const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
    const receiptSha = sha256(await readFile(join(pkgDir, 'nagneon-package.json')));

    await writeFile(
      join(profile, 'data/profile-format.json'),
      JSON.stringify({ minReader: 5, minAppVersion: '0.1.18' }),
    );
    await writeFile(
      join(install, 'current.json'),
      JSON.stringify({
        version: '0.1.18',
        executable: 'versions/0.1.18-test/Nagneon.exe',
        profile,
        exeSha256: cap.exeSha256,
        asarSha256: cap.asarSha256,
        packageCapabilitySha256: receiptSha,
      }),
    );

    const standard = join(process.env.ProgramFiles || '', 'PowerShell/7/pwsh.exe');
    const psEngine =
      process.env.NAGNEON_TEST_POWERSHELL ||
      (existsSync(standard) ? standard : join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'));
    const launcherExe = join(install, 'Nagneon.exe');
    const buildScript = join(root, 'build-launcher.ps1');
    await writeFile(
      buildScript,
      `param([string]$Helper,[string]$Out,[string]$Version)\n$ErrorActionPreference='Stop'\n. $Helper\nBuild-NagneonGuiLauncher -OutputPath $Out -Version $Version\n`,
    );
    const built = spawnSync(
      psEngine,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-File',
        buildScript,
        '-Helper',
        resolve('scripts/Launcher-Executable.ps1'),
        '-Out',
        launcherExe,
        '-Version',
        '0.1.18',
      ],
      { encoding: 'utf8', windowsHide: true, timeout: 30000 },
    );
    assert.equal(built.status, 0, built.stdout + built.stderr);

    const peBytes = await readFile(launcherExe);
    const peOffset = peBytes.readInt32LE(0x3c);
    assert.equal(peBytes.readUInt16LE(peOffset + 0x5c), 2, 'Launcher PE subsystem must be IMAGE_SUBSYSTEM_WINDOWS_GUI (2)');

    const env = { ...process.env, APPDATA: roaming, LOCALAPPDATA: local };
    const inspectOut = join(root, 'inspect.json');
    const inspected = spawnSync(launcherExe, ['--inspect', `--inspect-out=${inspectOut}`], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
      env,
    });
    assert.equal(inspected.status, 0, inspected.stderr);
    const inspectedJson = JSON.parse(await readFile(inspectOut, 'utf8'));
    assert.equal(inspectedJson.executable.toLowerCase(), targetExe.toLowerCase());
    assert.equal(inspectedJson.profile.toLowerCase(), profile.toLowerCase());
    assert.equal(inspectedJson.version, '0.1.18');

    const checked = spawnSync(launcherExe, ['--check-only'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
      env,
    });
    assert.equal(checked.status, 0, checked.stderr);

    const marker = join(root, 'child-launched.txt');
    const launchStart = Date.now();
    const launchResult = await new Promise((resolveRun, rejectRun) => {
      const child = spawn(launcherExe, ['--extra-flag=한글확인'], {
        cwd: install,
        windowsHide: true,
        env: { ...env, NAGNEON_TEST_MARKER: marker },
      });
      child.on('error', rejectRun);
      child.on('exit', (code) => resolveRun({ code, elapsedMs: Date.now() - launchStart }));
    });
    assert.equal(launchResult.code, 0);
    assert.ok(launchResult.elapsedMs < 950, `Launcher must exit immediately without waiting for child (${launchResult.elapsedMs}ms)`);

    let markerText = '';
    for (let i = 0; i < 40; i++) {
      if (existsSync(marker)) {
        markerText = await readFile(marker, 'utf8');
        if (markerText) break;
      }
      await new Promise((r) => setTimeout(r, 120));
    }
    assert.ok(markerText.length > 0, 'Target child executable did not finish launching');
    const [childCwd, childArgs] = markerText.split('\n');
    assert.equal(childCwd.toLowerCase(), pkgDir.toLowerCase());
    assert.equal(childArgs, '--extra-flag=한글확인');

    // Incompatible minReader must block launch with Korean message and preserve records
    await unlink(marker);
    await writeFile(
      join(profile, 'data/profile-format.json'),
      JSON.stringify({ minReader: 6, minAppVersion: '0.1.18' }),
    );
    const readerErr = join(root, 'reader-err.txt');
    const blockedReader = spawnSync(launcherExe, ['--no-dialog', `--error-out=${readerErr}`], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
      env: { ...env, NAGNEON_TEST_MARKER: marker },
    });
    assert.equal(blockedReader.status, 1);
    const readerErrText = await readFile(readerErr, 'utf8');
    assert.match(readerErrText, /reader 6/);
    assert.match(readerErrText, /기존 저장 기록/);
    assert.equal(existsSync(marker), false);

    // Tampered archive must block launch before spawning child
    await writeFile(
      join(profile, 'data/profile-format.json'),
      JSON.stringify({ minReader: 5, minAppVersion: '0.1.18' }),
    );
    const origAsar = await readFile(join(pkgDir, 'resources/app.asar'));
    await writeFile(join(pkgDir, 'resources/app.asar'), 'tampered-asar-bytes');
    const hashErr = join(root, 'hash-err.txt');
    const blockedTamper = spawnSync(launcherExe, ['--no-dialog', `--error-out=${hashErr}`], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
      env: { ...env, NAGNEON_TEST_MARKER: marker },
    });
    assert.equal(blockedTamper.status, 1);
    assert.match(await readFile(hashErr, 'utf8'), /해시/);
    assert.equal(existsSync(marker), false);

    // Restoring archive makes launcher valid again
    await writeFile(join(pkgDir, 'resources/app.asar'), origAsar);
    const recovered = spawnSync(launcherExe, ['--check-only'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
      env,
    });
    assert.equal(recovered.status, 0);
  },
);
