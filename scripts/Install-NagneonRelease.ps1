param(
    [Parameter(Mandatory=$true)][string]$PackageFolder,
    [Parameter(Mandatory=$true)][string]$Version,
    [Parameter(Mandatory=$true)][string]$InstallRoot,
    [string]$Profile,
    [switch]$Register
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'Profile-Compatibility.ps1')
. (Join-Path $PSScriptRoot 'Register-NagneonShortcut.ps1')
. (Join-Path $PSScriptRoot 'Launcher-Executable.ps1')
if ($Register) {
    Assert-NagneonNativeStorageView -Profile (Join-Path $env:APPDATA 'Nagneon')
    Assert-NagneonNativeStorageView -Profile (Join-Path $env:LOCALAPPDATA 'Nagneon')
}
function Write-JsonAtomic($Path, $Value) {
    $temp = $Path + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
    $replaceBackup = $Path + '.previous-' + [guid]::NewGuid().ToString('N')
    [IO.File]::WriteAllText($temp, ($Value | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
    try {
        if (Test-Path -LiteralPath $Path) {
            [IO.File]::Replace($temp, $Path, $replaceBackup)
            try { if (Test-Path -LiteralPath $replaceBackup -PathType Leaf) { [IO.File]::Delete($replaceBackup) } } catch {}
        } else {
            [IO.File]::Move($temp, $Path)
        }
    } catch {
        try { if (Test-Path -LiteralPath $temp -PathType Leaf) { [IO.File]::Delete($temp) } } catch {}
        throw
    }
    try {
        $parentDir = [IO.Path]::GetDirectoryName($Path)
        $leaf = [IO.Path]::GetFileName($Path)
        $pattern = '^' + [regex]::Escape($leaf) + '\.previous-[a-f0-9]{32}$'
        if ($parentDir -and [IO.Directory]::Exists($parentDir)) {
            foreach ($oldPrevPath in [IO.Directory]::GetFiles($parentDir, ($leaf + '.previous-*'))) {
                $oldPrevName = [IO.Path]::GetFileName($oldPrevPath)
                if ($oldPrevName -match $pattern) {
                    $attrs = [IO.File]::GetAttributes($oldPrevPath)
                    if (-not ($attrs -band [IO.FileAttributes]::Directory) -and -not ($attrs -band [IO.FileAttributes]::ReparsePoint)) {
                        try { [IO.File]::Delete($oldPrevPath) } catch {}
                    }
                }
            }
        }
    } catch {}
}
function Assert-NagneonInstallOutsideProfileData($SelectedProfile) {
    $dataRoot = [IO.Path]::GetFullPath((Join-Path $SelectedProfile 'data')).TrimEnd('\')
    if ([string]::Equals($InstallRoot.TrimEnd('\'),$dataRoot,[StringComparison]::OrdinalIgnoreCase) -or
        ($InstallRoot.TrimEnd('\') + '\').StartsWith(($dataRoot + '\'),[StringComparison]::OrdinalIgnoreCase)) {
        throw 'Install root must be outside profile data. Existing records were not changed.'
    }
}
$excludedProfileBackupDirs = @('clip-media', 'speech-recovery', 'native-audio', 'broadcast-trace')
function Get-NagneonProfileInventory($DataFolder, [string[]]$ExcludeTopLevelDirs = @()) {
    $root = Get-Item -LiteralPath $DataFolder -Force
    if (-not $root.PSIsContainer -or ($root.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Profile data must be a regular directory.' }
    $prefix = $root.FullName.TrimEnd('\') + '\'
    $files = New-Object 'System.Collections.Generic.List[object]'
    $directories = New-Object 'System.Collections.Generic.List[string]'
    $stack = New-Object 'System.Collections.Generic.Stack[object]'
    foreach ($entry in Get-ChildItem -LiteralPath $DataFolder -Force) {
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Profile links are not supported. Existing records were not changed.' }
        if ($entry.PSIsContainer -and ($ExcludeTopLevelDirs -contains $entry.Name)) { continue }
        $stack.Push($entry)
    }
    while ($stack.Count -gt 0) {
        $entry = $stack.Pop()
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Profile links are not supported. Existing records were not changed.' }
        if (-not $entry.FullName.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) { throw 'Profile inventory escaped its data folder.' }
        $relative = $entry.FullName.Substring($prefix.Length)
        if ($entry.PSIsContainer) {
            $directories.Add($relative)
            foreach ($child in Get-ChildItem -LiteralPath $entry.FullName -Force) { $stack.Push($child) }
        }
        elseif ($entry -is [IO.FileInfo]) { $files.Add([pscustomobject]@{path=$relative;sha256=(Get-NagneonFileDigest $entry.FullName)}) }
        else { throw 'Unsupported profile entry. Existing records were not changed.' }
    }
    return [pscustomobject]@{files=@($files | Sort-Object path);directories=@($directories | Sort-Object)}
}
function Assert-NagneonProfileInventory($DataFolder, $Expected, $Label, [string[]]$ExcludeTopLevelDirs = @()) {
    $observed = Get-NagneonProfileInventory $DataFolder -ExcludeTopLevelDirs $ExcludeTopLevelDirs
    if (($observed | ConvertTo-Json -Depth 6 -Compress) -cne ($Expected | ConvertTo-Json -Depth 6 -Compress)) {
        throw "Profile $Label file list or contents changed during update. Retry with the app closed; keep the existing profile and backups."
    }
}
function Invoke-NagneonRetentionGc([string]$InstallRoot, [string]$ActiveVersionDir, [string]$ActiveBackupDir, [int]$RetainCount = 3) {
    $norm = { param($p) [IO.Path]::GetFullPath($p).TrimEnd('\') }
    $activeVer = & $norm $ActiveVersionDir
    $activeBak = & $norm $ActiveBackupDir
    $pruneContainer = {
        param([string]$ParentDir, [string]$Pattern, [string]$ProtectedPath)
        if (-not (Test-Path -LiteralPath $ParentDir -PathType Container)) { return }
        $managed = @()
        foreach ($dir in Get-ChildItem -LiteralPath $ParentDir -Directory -Force -ErrorAction SilentlyContinue) {
            if ($dir.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
            if ($dir.Name -match $Pattern) {
                $managed += [pscustomobject]@{
                    FullName = & $norm $dir.FullName
                    Stamp = $Matches[1]
                    LastWriteUtc = $dir.LastWriteTimeUtc
                }
            }
        }
        $ordered = @($managed | Sort-Object @{Expression='Stamp';Descending=$true}, @{Expression='LastWriteUtc';Descending=$true})
        $keepSet = New-Object 'System.Collections.Generic.HashSet[string]' ([StringComparer]::OrdinalIgnoreCase)
        if ($ProtectedPath) { $null = $keepSet.Add($ProtectedPath) }
        foreach ($item in $ordered) {
            if ($keepSet.Count -ge $RetainCount) { break }
            $null = $keepSet.Add($item.FullName)
        }
        foreach ($item in $ordered) {
            if ($keepSet.Contains($item.FullName)) { continue }
            try {
                if (Get-ChildItem -LiteralPath $item.FullName -Recurse -Force -ErrorAction SilentlyContinue | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint } | Select-Object -First 1) { continue }
                Remove-Item -LiteralPath $item.FullName -Recurse -Force -ErrorAction Stop
            } catch {}
        }
    }
    & $pruneContainer (Join-Path $InstallRoot 'versions') '-(\d{8}-\d{6})-[a-f0-9]{8}$' $activeVer
    & $pruneContainer (Join-Path $InstallRoot 'backups') '^update-(\d{8}-\d{6})-[a-f0-9]{8}$' $activeBak
}
$PackageFolder = (Resolve-Path -LiteralPath $PackageFolder).Path
$InstallRoot = [IO.Path]::GetFullPath($InstallRoot)
if (($InstallRoot.TrimEnd('\') + '\').StartsWith(($PackageFolder.TrimEnd('\') + '\'),[StringComparison]::OrdinalIgnoreCase)) { throw 'Install root must be outside the source package.' }
foreach ($taskDirectory in @($PackageFolder,$InstallRoot)) {
    for ($taskAncestor = $taskDirectory; $taskAncestor; $taskAncestor = Split-Path $taskAncestor -Parent) {
        if ((Test-Path -LiteralPath $taskAncestor) -and ((Get-Item -LiteralPath $taskAncestor -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Linked installation paths are not supported.' }
    }
}
if (Get-ChildItem -LiteralPath $PackageFolder -Recurse -Force | Where-Object { $_.Attributes -band [IO.FileAttributes]::ReparsePoint }) { throw 'Package links are not supported.' }
if ($Version -notmatch '^[a-zA-Z0-9][a-zA-Z0-9._-]*$') { throw 'Invalid version.' }
foreach ($item in @('Nagneon.exe','resources/app.asar')) {
    if (-not (Test-Path -LiteralPath (Join-Path $PackageFolder $item) -PathType Leaf)) { throw "Incomplete package: $item" }
}
if ($Profile -and [IO.Path]::IsPathRooted($Profile)) { Assert-NagneonInstallOutsideProfileData $Profile }
$packageCapability = Get-NagneonPackageCapabilities $PackageFolder $Version
New-Item -ItemType Directory -Path $InstallRoot -Force | Out-Null
$lock = [IO.File]::Open((Join-Path $InstallRoot 'update.lock'),'OpenOrCreate','ReadWrite','None')
$entrypointBackup = @()
$entrypointWrites = $false
$pointerCommitted = $false
try {
    $configPath = Join-Path $InstallRoot 'current.json'
    $old = if (Test-Path -LiteralPath $configPath) { Get-Content -LiteralPath $configPath -Raw -Encoding UTF8 | ConvertFrom-Json } else { $null }
    $storageFile = Join-Path $env:APPDATA 'Nagneon/storage.json'
    if ($Register -and (Test-Path -LiteralPath $storageFile)) {
        $registeredProfile = (Get-Content -LiteralPath $storageFile -Raw -Encoding UTF8 | ConvertFrom-Json).profile
        if ($Profile -and [IO.Path]::GetFullPath($Profile) -ne $registeredProfile) { throw 'Use app settings to change the registered storage location.' }
        $Profile = $registeredProfile
        if ($old) { $old.profile = $registeredProfile }
    }
    if ($old) {
        if ($Profile -and [IO.Path]::GetFullPath($Profile) -ne $old.profile) { throw 'Updates must preserve the registered profile.' }
        $Profile = $old.profile
    }
    if (-not $Profile) {
        $Profile = Join-Path $env:APPDATA 'backseat-studio'
        Assert-NagneonNativeStorageView -Profile $Profile
        New-Item -ItemType Directory -Path (Join-Path $Profile 'data') -Force | Out-Null
    }
    if (-not [IO.Path]::IsPathRooted($Profile)) { throw 'An absolute profile is required.' }
    $Profile = (Resolve-Path -LiteralPath $Profile).Path
    if (-not (Test-Path -LiteralPath (Join-Path $Profile 'data'))) { throw 'Existing profile data is required.' }
    Assert-NagneonInstallOutsideProfileData $Profile
    Assert-NagneonProfileCompatibility -Profile $Profile -AppVersion $packageCapability.appVersion -PackageCapability $packageCapability
    $active = Get-CimInstance Win32_Process | Where-Object { $_.Name -in @('Nagneon.exe','electron.exe') -and ($_.ExecutablePath -like ($InstallRoot + '\*') -or $_.CommandLine -like ('*' + $Profile + '*')) }
    if ($active) { throw 'Close Nagneon normally before updating. No processes were stopped.' }
    $dataFolder = Join-Path $Profile 'data'
    $profileInventory = Get-NagneonProfileInventory $dataFolder -ExcludeTopLevelDirs $excludedProfileBackupDirs
    $packageInventory = Get-NagneonProfileInventory $PackageFolder
    $pkgFileMap = @{}
    foreach ($pf in $packageInventory.files) { $pkgFileMap[$pf.path.Replace('/','\').ToLowerInvariant()] = $pf.sha256 }
    if ($pkgFileMap['nagneon.exe'] -cne $packageCapability.exeSha256.ToLowerInvariant() -or
        $pkgFileMap['resources\app.asar'] -cne $packageCapability.asarSha256.ToLowerInvariant() -or
        $pkgFileMap['nagneon-package.json'] -cne $packageCapability.receiptSha256.ToLowerInvariant()) {
        throw 'Package capability identity changed.'
    }
    $stamp = (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + [guid]::NewGuid().ToString('N').Substring(0,8)
    $backup = Join-Path $InstallRoot ('backups/update-' + $stamp)
    New-Item -ItemType Directory -Path $backup | Out-Null
    $backupData = Join-Path $backup 'data'
    $hasExcludedProfileDirs = @(Get-ChildItem -LiteralPath $dataFolder -Directory -Force | Where-Object { $excludedProfileBackupDirs -contains $_.Name }).Count -gt 0
    if (-not $hasExcludedProfileDirs) {
        Copy-Item -LiteralPath $dataFolder -Destination $backupData -Recurse -Force
    } else {
        New-Item -ItemType Directory -Path $backupData -Force | Out-Null
        foreach ($item in Get-ChildItem -LiteralPath $dataFolder -Force) {
            if ($item.PSIsContainer -and ($excludedProfileBackupDirs -contains $item.Name)) { continue }
            Copy-Item -LiteralPath $item.FullName -Destination (Join-Path $backupData $item.Name) -Recurse -Force
        }
    }
    Assert-NagneonProfileInventory $dataFolder $profileInventory 'source' -ExcludeTopLevelDirs $excludedProfileBackupDirs
    Assert-NagneonProfileInventory $backupData $profileInventory 'backup' -ExcludeTopLevelDirs $excludedProfileBackupDirs
    Write-JsonAtomic (Join-Path $backup 'profile-inventory.json') $profileInventory
    if ($old) { Copy-Item -LiteralPath $configPath -Destination (Join-Path $backup 'current.json') }
    foreach ($name in @('Nagneon.exe','Start-Nagneon.cmd','Start-InstalledNagneon.ps1','Profile-Compatibility.ps1','Package-Capabilities.ps1')) {
        $previous = Join-Path $InstallRoot $name
        $saved = Join-Path $backup $name
        $existed = Test-Path -LiteralPath $previous -PathType Leaf
        if (Test-Path -LiteralPath $previous) {
            if (-not $existed -or ((Get-Item -LiteralPath $previous -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Installation entrypoints must be regular files.' }
            Copy-Item -LiteralPath $previous -Destination $saved
            if ((Get-NagneonFileDigest $previous) -cne (Get-NagneonFileDigest $saved)) { throw 'Launcher changed during backup. Retry with the app closed.' }
        }
        $entrypointBackup += [pscustomobject]@{path=$previous;saved=$saved;existed=$existed}
    }
    $relativeExe = 'versions/' + $Version + '-' + $stamp + '/Nagneon.exe'
    $destination = Split-Path (Join-Path $InstallRoot $relativeExe)
    New-Item -ItemType Directory -Path $destination -Force | Out-Null
    Get-ChildItem -LiteralPath $PackageFolder -Force | Copy-Item -Destination $destination -Recurse
    Assert-NagneonProfileInventory $PackageFolder $packageInventory 'package source'
    Assert-NagneonProfileInventory $destination $packageInventory 'package copy'
    $copiedCapability = $packageCapability
    Write-JsonAtomic (Join-Path $backup 'package-inventory.json') $packageInventory.files
    Assert-NagneonProfileInventory $dataFolder $profileInventory 'source' -ExcludeTopLevelDirs $excludedProfileBackupDirs
    $entrypointWrites = $true
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Start-InstalledNagneon.ps1') -Destination (Join-Path $InstallRoot 'Start-InstalledNagneon.ps1') -Force
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Profile-Compatibility.ps1') -Destination (Join-Path $InstallRoot 'Profile-Compatibility.ps1') -Force
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Package-Capabilities.ps1') -Destination (Join-Path $InstallRoot 'Package-Capabilities.ps1') -Force
    Build-NagneonGuiLauncher -OutputPath (Join-Path $InstallRoot 'Nagneon.exe') -Version $copiedCapability.appVersion
    $legacyCmd = Join-Path $InstallRoot 'Start-Nagneon.cmd'
    if (Test-Path -LiteralPath $legacyCmd -PathType Leaf) { [IO.File]::Delete($legacyCmd) }
    Assert-NagneonProfileInventory $dataFolder $profileInventory 'source' -ExcludeTopLevelDirs $excludedProfileBackupDirs
    Assert-NagneonProfileInventory $backupData $profileInventory 'backup' -ExcludeTopLevelDirs $excludedProfileBackupDirs
    Assert-NagneonProfileInventory $PackageFolder $packageInventory 'package source'
    Assert-NagneonProfileInventory $destination $packageInventory 'package copy'
    Assert-NagneonProfileCompatibility -Profile $Profile -AppVersion $copiedCapability.appVersion -PackageCapability $copiedCapability
    Write-JsonAtomic $configPath ([ordered]@{version=$Version;executable=$relativeExe;profile=$Profile;exeSha256=$copiedCapability.exeSha256;asarSha256=$copiedCapability.asarSha256;packageCapabilitySha256=$copiedCapability.receiptSha256;backup=$backup})
    $pointerCommitted = $true
    if ($Register) {
        if (-not (Test-Path -LiteralPath $storageFile)) {
            New-Item -ItemType Directory -Path (Split-Path $storageFile) -Force | Out-Null
            Write-JsonAtomic $storageFile @{profile=$Profile}
        }
        $registration = Join-Path $env:LOCALAPPDATA 'Nagneon'
        New-Item -ItemType Directory -Path $registration -Force | Out-Null
        Write-JsonAtomic (Join-Path $registration 'installation.json') @{installRoot=$InstallRoot}
        Register-NagneonShortcut -LinkPath (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Nagneon.lnk') -BackupPath (Join-Path $backup 'Nagneon.lnk') -InstallRoot $InstallRoot -Executable (Join-Path $destination 'Nagneon.exe')
        Register-NagneonShortcut -LinkPath (Join-Path ([Environment]::GetFolderPath('Programs')) 'Nagneon.lnk') -BackupPath (Join-Path $backup 'StartMenu-Nagneon.lnk') -InstallRoot $InstallRoot -Executable (Join-Path $destination 'Nagneon.exe')
    }
    Invoke-NagneonRetentionGc -InstallRoot $InstallRoot -ActiveVersionDir $destination -ActiveBackupDir $backup -RetainCount 3
    Get-Content -LiteralPath $configPath
} catch {
    $updateError = $_
    if ($entrypointWrites -and -not $pointerCommitted) {
        $restorationFailures = @()
        foreach ($entry in $entrypointBackup) {
            try {
                if ($entry.existed) {
                    [IO.File]::WriteAllBytes($entry.path,[IO.File]::ReadAllBytes($entry.saved))
                    if ((Get-NagneonFileDigest $entry.path) -cne (Get-NagneonFileDigest $entry.saved)) { throw 'Restored launcher hash mismatch.' }
                } elseif (Test-Path -LiteralPath $entry.path -PathType Leaf) { [IO.File]::Delete($entry.path) }
            } catch { $restorationFailures += ($entry.path + ': ' + $_.Exception.Message) }
        }
        if ($restorationFailures.Count) { throw ("Update failed: " + $updateError.Exception.Message + ". Unrestored entrypoints: " + ($restorationFailures -join '; ') + '. Preserve the profile and backup; reapply the previous verified launcher.') }
    }
    throw $updateError
} finally { $lock.Dispose() }
