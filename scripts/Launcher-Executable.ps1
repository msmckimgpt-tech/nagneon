function Build-NagneonGuiLauncher {
    param(
        [Parameter(Mandatory=$true)][string]$OutputPath,
        [string]$Version = '0.1.18',
        [string]$IconPath
    )
    $ErrorActionPreference = 'Stop'
    $csc = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
    if (-not (Test-Path -LiteralPath $csc -PathType Leaf)) {
        throw 'Windows .NET Framework 64-bit C# compiler (csc.exe) was not found.'
    }
    if (-not $IconPath) {
        $IconPath = Join-Path (Split-Path $PSScriptRoot -Parent) 'branding/nagneon.ico'
    }
    $resolvedVersion = if ($Version -match '^(\d+\.\d+\.\d+)') { $Matches[1] + '.0' } else { '0.1.18.0' }
    $source = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32.SafeHandles;

[assembly: AssemblyTitle("Nagneon")]
[assembly: AssemblyProduct("Nagneon")]
[assembly: AssemblyDescription("Nagneon Windows GUI Launcher")]
[assembly: AssemblyVersion("__ASSEMBLY_VERSION__")]
[assembly: AssemblyFileVersion("__ASSEMBLY_VERSION__")]

namespace NagneonLauncher {
    internal static class NativeMethods {
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        internal static extern uint GetFinalPathNameByHandle(
            SafeFileHandle handle,
            StringBuilder path,
            uint size,
            uint flags);
    }

    internal sealed class PackageCapability {
        public string AppVersion;
        public long ProfileReader;
        public string ExeSha256;
        public string AsarSha256;
        public string ReceiptSha256;
    }

    internal static class Program {
        private const string PreserveRecordsSuffix =
            "\r\n\r\n기존 저장 기록은 임의로 변경하거나 초기화하지 않았습니다. 프로필과 설치 백업(backups)을 보존한 상태로 확인해 주세요.";

        [STAThread]
        private static int Main(string[] args) {
            bool inspect = false;
            bool checkOnly = false;
            bool noDialog = Environment.GetEnvironmentVariable("NAGNEON_LAUNCHER_NO_DIALOG") == "1";
            string explicitInstallRoot = null;
            string inspectOut = null;
            string errorOut = null;
            List<string> forwardArgs = new List<string>();

            foreach (string raw in args) {
                string arg = raw ?? string.Empty;
                if (arg == "--inspect") {
                    inspect = true;
                } else if (arg == "--check-only") {
                    checkOnly = true;
                } else if (arg == "--no-dialog") {
                    noDialog = true;
                } else if (arg.StartsWith("--install-root=", StringComparison.Ordinal)) {
                    explicitInstallRoot = arg.Substring("--install-root=".Length);
                } else if (arg.StartsWith("--inspect-out=", StringComparison.Ordinal)) {
                    inspectOut = arg.Substring("--inspect-out=".Length);
                } else if (arg.StartsWith("--error-out=", StringComparison.Ordinal)) {
                    errorOut = arg.Substring("--error-out=".Length);
                } else {
                    forwardArgs.Add(arg);
                }
            }

            try {
                string localAppData = ResolveEnvFolder("LOCALAPPDATA", Environment.SpecialFolder.LocalApplicationData);
                string appData = ResolveEnvFolder("APPDATA", Environment.SpecialFolder.ApplicationData);

                string installRoot = ResolveInstallRoot(explicitInstallRoot, localAppData);
                string configPath = Path.Combine(installRoot, "current.json");
                if (!File.Exists(configPath)) {
                    throw new InvalidOperationException("설치 구성 파일(current.json)을 찾을 수 없거나 읽을 수 없습니다. 검증된 릴리즈로 다시 설치해 주세요.");
                }

                Dictionary<string, object> config;
                try {
                    config = ReadJsonObjectFile(configPath, 1048576);
                } catch {
                    throw new InvalidOperationException("설치 구성 파일(current.json)이 손상되었거나 JSON 형식이 올바르지 않습니다. 검증된 릴리즈로 다시 설치해 주세요.");
                }

                string relExe = GetRequiredString(config, "executable", "설치 구성 파일(current.json)에 실행 파일 경로가 없습니다.");
                string configExeSha = GetRequiredString(config, "exeSha256", "설치 구성 파일(current.json)에 실행 파일 해시(exeSha256)가 없습니다.");
                if (!Regex.IsMatch(configExeSha, "^[a-fA-F0-9]{64}$")) {
                    throw new InvalidOperationException("설치 구성 파일(current.json)의 해시 형식이 올바르지 않습니다.");
                }
                string configVersion = GetOptionalString(config, "version");
                if (!string.IsNullOrEmpty(configVersion)) {
                    AssertVersionString(configVersion);
                }

                string installPrefix = EnsureTrailingSeparator(installRoot);
                string exePath = Path.GetFullPath(Path.Combine(installRoot, relExe));
                if (!exePath.StartsWith(installPrefix, StringComparison.OrdinalIgnoreCase)) {
                    throw new InvalidOperationException("설치 구성의 실행 파일 경로가 설치 폴더를 벗어났습니다.");
                }
                if (!IsRegularNonReparseFile(exePath)) {
                    throw new InvalidOperationException("설치된 본체 실행 파일(Nagneon.exe)이 없거나 연결 링크입니다. 릴리즈를 다시 적용해 주세요.");
                }

                string packageFolder = Path.GetDirectoryName(exePath);
                string configCapSha = GetOptionalString(config, "packageCapabilitySha256");
                string configAsarSha = GetOptionalString(config, "asarSha256");
                string receiptPath = Path.Combine(packageFolder, "nagneon-package.json");
                PackageCapability capability = null;

                if (!string.IsNullOrEmpty(configCapSha) || File.Exists(receiptPath)) {
                    if (!Regex.IsMatch(configCapSha ?? string.Empty, "^[a-f0-9]{64}$") ||
                        !Regex.IsMatch(configAsarSha ?? string.Empty, "^[a-f0-9]{64}$")) {
                        throw new InvalidOperationException("설치된 패키지 무결성 정보(current.json)가 불완전합니다. 검증된 릴리즈로 다시 설치해 주세요.");
                    }
                    capability = ReadAndVerifyPackageCapabilities(packageFolder, configVersion, configCapSha);
                    if (!string.Equals(capability.AsarSha256, configAsarSha, StringComparison.Ordinal) ||
                        !string.Equals(capability.ExeSha256, configExeSha, StringComparison.OrdinalIgnoreCase)) {
                        throw new InvalidOperationException("설치된 패키지 무결성(ASAR/EXE)이 구성 파일과 일치하지 않습니다.");
                    }
                }

                bool exeVerifiedByCapability = capability != null &&
                    string.Equals(exePath, Path.Combine(packageFolder, "Nagneon.exe"), StringComparison.OrdinalIgnoreCase);
                if (!exeVerifiedByCapability) {
                    string actualExeDigest = GetFileSha256Lower(exePath);
                    if (!string.Equals(actualExeDigest, configExeSha, StringComparison.OrdinalIgnoreCase)) {
                        throw new InvalidOperationException("설치된 본체 실행 파일의 SHA-256 해시가 일치하지 않습니다. 파일이 변조되었거나 손상되었습니다.");
                    }
                }

                string productVersion = ResolveProductVersion(exePath, capability, configVersion);
                Version parsedAppVersion = new Version(productVersion);
                bool inAppRecovery = parsedAppVersion >= new Version("0.1.6");

                string savedProfile = GetOptionalString(config, "profile");
                if (inAppRecovery) {
                    string currentStorageFile = Path.Combine(appData, "Nagneon", "storage.json");
                    if (File.Exists(currentStorageFile)) {
                        savedProfile = ReadSavedProfileFromStorage(currentStorageFile);
                    } else if (string.IsNullOrEmpty(savedProfile) || !Path.IsPathRooted(savedProfile)) {
                        savedProfile = Path.Combine(appData, "backseat-studio");
                    }
                } else {
                    string storageFile = Path.Combine(appData, "Nagneon", "storage.json");
                    if (File.Exists(storageFile)) {
                        savedProfile = ReadSavedProfileFromStorage(storageFile);
                    }
                    if (string.IsNullOrEmpty(savedProfile) || !Path.IsPathRooted(savedProfile)) {
                        throw new InvalidOperationException("저장된 프로필 경로가 올바르지 않습니다. 저장소 설정을 복구해 주세요.");
                    }
                    if (!Directory.Exists(Path.Combine(savedProfile, "data"))) {
                        throw new InvalidOperationException("저장 프로필 데이터 폴더를 찾을 수 없습니다: " + Path.Combine(savedProfile, "data"));
                    }
                }

                AssertProfileCompatibility(savedProfile, productVersion, capability);

                if (inspect) {
                    Dictionary<string, object> result = new Dictionary<string, object>();
                    result["executable"] = exePath;
                    result["profile"] = savedProfile;
                    result["version"] = configVersion ?? productVersion;
                    JavaScriptSerializer serializer = new JavaScriptSerializer();
                    string jsonOut = serializer.Serialize(result);
                    if (!string.IsNullOrEmpty(inspectOut)) {
                        File.WriteAllText(inspectOut, jsonOut, new UTF8Encoding(false));
                    } else {
                        Console.WriteLine(jsonOut);
                    }
                    return 0;
                }

                if (checkOnly) {
                    return 0;
                }

                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = exePath;
                psi.WorkingDirectory = packageFolder;
                psi.UseShellExecute = false;
                if (forwardArgs.Count > 0) {
                    psi.Arguments = BuildCommandLineArguments(forwardArgs);
                }
                Process started = Process.Start(psi);
                if (started == null) {
                    throw new InvalidOperationException("Nagneon 본체 프로세스를 시작하지 못했습니다.");
                }
                return 0;
            } catch (Exception ex) {
                string fullMessage = "Nagneon을 안전하게 시작할 수 없습니다.\r\n\r\n" + ex.Message + PreserveRecordsSuffix;
                if (!string.IsNullOrEmpty(errorOut)) {
                    try {
                        string dir = Path.GetDirectoryName(Path.GetFullPath(errorOut));
                        if (!string.IsNullOrEmpty(dir)) {
                            Directory.CreateDirectory(dir);
                        }
                        File.WriteAllText(errorOut, fullMessage, new UTF8Encoding(false));
                    } catch {
                    }
                }
                if (noDialog || inspect || checkOnly) {
                    Console.Error.WriteLine(fullMessage);
                } else {
                    Application.EnableVisualStyles();
                    MessageBox.Show(fullMessage, "Nagneon · 시작 확인", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                }
                return 1;
            }
        }

        private static string ResolveEnvFolder(string envName, Environment.SpecialFolder fallback) {
            string envVal = Environment.GetEnvironmentVariable(envName);
            if (!string.IsNullOrEmpty(envVal)) {
                return envVal;
            }
            return Environment.GetFolderPath(fallback);
        }

        private static string ResolveInstallRoot(string explicitInstallRoot, string localAppData) {
            if (!string.IsNullOrEmpty(explicitInstallRoot)) {
                if (!Path.IsPathRooted(explicitInstallRoot)) {
                    throw new InvalidOperationException("지정된 설치 경로가 절대 경로가 아닙니다.");
                }
                return Path.GetFullPath(explicitInstallRoot);
            }

            string baseDir = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/'));
            if (File.Exists(Path.Combine(baseDir, "current.json"))) {
                return baseDir;
            }

            string pointer = Path.Combine(localAppData, "Nagneon", "installation.json");
            if (!File.Exists(pointer)) {
                throw new InvalidOperationException("설치 등록 정보(installation.json)를 찾을 수 없습니다. 고정 설치 폴더의 Nagneon.exe를 실행하거나 설치를 다시 등록해 주세요.");
            }
            Dictionary<string, object> obj;
            try {
                obj = ReadJsonObjectFile(pointer, 65536);
            } catch {
                throw new InvalidOperationException("설치 등록 정보(installation.json)를 읽을 수 없습니다. 고정 설치를 다시 등록해 주세요.");
            }
            string root = GetOptionalString(obj, "installRoot");
            if (string.IsNullOrEmpty(root) || !Path.IsPathRooted(root)) {
                throw new InvalidOperationException("등록된 설치 폴더 경로가 올바르지 않습니다.");
            }
            return Path.GetFullPath(root);
        }

        private static string ReadSavedProfileFromStorage(string storageFile) {
            Dictionary<string, object> storageObj;
            try {
                storageObj = ReadJsonObjectFile(storageFile, 65536);
            } catch {
                throw new InvalidOperationException("저장 위치 설정(storage.json)을 읽을 수 없습니다. 기존 기록 복구를 위해 설정 파일을 유지해 주세요.");
            }
            string profile = GetOptionalString(storageObj, "profile");
            if (string.IsNullOrEmpty(profile) || !Path.IsPathRooted(profile)) {
                throw new InvalidOperationException("저장된 프로필 경로가 올바르지 않습니다. 저장 장치 연결 또는 storage.json을 확인해 주세요.");
            }
            return profile;
        }

        private static PackageCapability ReadAndVerifyPackageCapabilities(
            string packageFolder,
            string expectedVersion,
            string expectedReceiptSha256) {
            string receiptFile = Path.Combine(packageFolder, "nagneon-package.json");
            string exeFile = Path.Combine(packageFolder, "Nagneon.exe");
            string asarFile = Path.Combine(packageFolder, "resources", "app.asar");

            if (!IsRegularNonReparseFile(receiptFile) ||
                !IsRegularNonReparseFile(exeFile) ||
                !IsRegularNonReparseFile(asarFile)) {
                throw new InvalidOperationException("패키지 무결성 파일(nagneon-package.json / Nagneon.exe / app.asar)이 없거나 연결 링크입니다.");
            }
            FileInfo receiptInfo = new FileInfo(receiptFile);
            if (receiptInfo.Length > 65536) {
                throw new InvalidOperationException("패키지 무결성 명세 파일 크기가 비정상적으로 큽니다.");
            }
            string receiptSha = GetFileSha256Lower(receiptFile);
            if (!string.IsNullOrEmpty(expectedReceiptSha256) &&
                (!Regex.IsMatch(expectedReceiptSha256, "^[a-f0-9]{64}$") ||
                 !string.Equals(receiptSha, expectedReceiptSha256, StringComparison.Ordinal))) {
                throw new InvalidOperationException("패키지 무결성 명세(nagneon-package.json)의 해시가 변경되었습니다.");
            }

            Dictionary<string, object> receipt = ReadJsonObjectFile(receiptFile, 65536);
            List<string> keys = new List<string>(receipt.Keys);
            keys.Sort(StringComparer.Ordinal);
            if (string.Join("|", keys.ToArray()) != "appVersion|asarSha256|exeSha256|profileReader|schema" ||
                GetOptionalString(receipt, "schema") != "nagneon.package-capabilities/1") {
                throw new InvalidOperationException("패키지 무결성 명세 스키마가 올바르지 않습니다.");
            }

            string receiptExeSha = GetRequiredString(receipt, "exeSha256", "패키지 명세에 exeSha256이 없습니다.");
            string receiptAsarSha = GetRequiredString(receipt, "asarSha256", "패키지 명세에 asarSha256이 없습니다.");
            if (!Regex.IsMatch(receiptExeSha, "^[a-f0-9]{64}$") ||
                !Regex.IsMatch(receiptAsarSha, "^[a-f0-9]{64}$")) {
                throw new InvalidOperationException("패키지 명세의 SHA-256 형식이 올바르지 않습니다.");
            }
            long profileReader = AssertSafeInteger(receipt["profileReader"], 1, "패키지의 프로필 reader 번호가 올바르지 않습니다.");
            string appVersion = GetRequiredString(receipt, "appVersion", "패키지 명세에 앱 버전이 없습니다.");
            AssertVersionString(appVersion);

            if (!string.Equals(GetFileSha256Lower(exeFile), receiptExeSha, StringComparison.Ordinal) ||
                !string.Equals(GetFileSha256Lower(asarFile), receiptAsarSha, StringComparison.Ordinal)) {
                throw new InvalidOperationException("패키지 실행 파일 또는 아카이브(app.asar)의 해시가 일치하지 않습니다.");
            }

            Dictionary<string, object> embedded = ReadAsarJsonObject(asarFile, "shared/profile-reader.json");
            List<string> embeddedKeys = new List<string>(embedded.Keys);
            embeddedKeys.Sort(StringComparer.Ordinal);
            if (string.Join("|", embeddedKeys.ToArray()) != "reader|schema" ||
                GetOptionalString(embedded, "schema") != "nagneon.profile-reader/1") {
                throw new InvalidOperationException("아카이브 내부 profile-reader.json 형식이 올바르지 않습니다.");
            }
            long embeddedReader = AssertSafeInteger(embedded["reader"], 1, "아카이브 내부 reader 번호가 올바르지 않습니다.");
            if (profileReader != embeddedReader) {
                throw new InvalidOperationException("패키지 명세의 reader 번호가 내장 런타임과 일치하지 않습니다.");
            }

            Dictionary<string, object> embeddedPkg = ReadAsarJsonObject(asarFile, "package.json");
            if (!embeddedPkg.ContainsKey("version")) {
                throw new InvalidOperationException("아카이브 내부 package.json에 버전 정보가 없습니다.");
            }
            string embeddedVersion = embeddedPkg["version"] as string;
            AssertVersionString(embeddedVersion);

            string exeVersion = ResolveExecutableProductVersion(exeFile);
            if (string.IsNullOrEmpty(exeVersion)) {
                throw new InvalidOperationException("패키지 실행 파일의 버전 정보를 식별할 수 없습니다.");
            }
            if (!string.Equals(embeddedVersion, appVersion, StringComparison.Ordinal) ||
                !string.Equals(exeVersion, appVersion, StringComparison.Ordinal) ||
                (!string.IsNullOrEmpty(expectedVersion) && !string.Equals(expectedVersion, appVersion, StringComparison.Ordinal))) {
                throw new InvalidOperationException("패키지 내부 앱 버전이 일치하지 않습니다.");
            }

            PackageCapability cap = new PackageCapability();
            cap.AppVersion = appVersion;
            cap.ProfileReader = profileReader;
            cap.ExeSha256 = receiptExeSha;
            cap.AsarSha256 = receiptAsarSha;
            cap.ReceiptSha256 = receiptSha;
            return cap;
        }

        private static Dictionary<string, object> ReadAsarJsonObject(string archivePath, string entryPath) {
            using (FileStream stream = File.OpenRead(archivePath))
            using (BinaryReader reader = new BinaryReader(stream)) {
                if (stream.Length < 16 || reader.ReadUInt32() != 4U) {
                    throw new InvalidOperationException("app.asar 헤더 형식이 올바르지 않습니다.");
                }
                long headerSize = reader.ReadUInt32();
                if (headerSize < 8 || headerSize > 16777216 || headerSize > stream.Length - 8) {
                    throw new InvalidOperationException("app.asar 헤더 크기가 올바르지 않습니다.");
                }
                if (reader.ReadUInt32() != (uint)(headerSize - 4)) {
                    throw new InvalidOperationException("app.asar 헤더 페이로드 길이가 올바르지 않습니다.");
                }
                long jsonSize = reader.ReadUInt32();
                if (jsonSize < 2 || jsonSize > headerSize - 8 ||
                    (8 + 4 * (long)Math.Ceiling(jsonSize / 4.0)) != headerSize) {
                    throw new InvalidOperationException("app.asar 헤더 JSON 경계가 올바르지 않습니다.");
                }
                UTF8Encoding strictUtf8 = new UTF8Encoding(false, true);
                byte[] headerBytes = reader.ReadBytes((int)jsonSize);
                if (headerBytes.Length != jsonSize) {
                    throw new InvalidOperationException("app.asar 헤더를 끝까지 읽지 못했습니다.");
                }
                string headerJson = strictUtf8.GetString(headerBytes);
                Dictionary<string, object> node = DeserializeJsonObject(headerJson, "app.asar 헤더가 JSON 객체가 아닙니다.");
                string[] parts = entryPath.Split('/');
                foreach (string part in parts) {
                    if (node.ContainsKey("link") || IsTruthy(node, "unpacked") || !node.ContainsKey("files")) {
                        throw new InvalidOperationException("런타임 호환성 파일은 app.asar 내부에 패킹되어 있어야 합니다: " + entryPath);
                    }
                    Dictionary<string, object> files = node["files"] as Dictionary<string, object>;
                    if (files == null || !files.ContainsKey(part)) {
                        throw new InvalidOperationException("app.asar 내부 항목을 찾을 수 없습니다: " + entryPath);
                    }
                    node = files[part] as Dictionary<string, object>;
                    if (node == null) {
                        throw new InvalidOperationException("app.asar 내부 항목 구조가 잘못되었습니다: " + entryPath);
                    }
                }
                if (node.ContainsKey("link") || IsTruthy(node, "unpacked") || node.ContainsKey("files") || !node.ContainsKey("offset") || !node.ContainsKey("size")) {
                    throw new InvalidOperationException("app.asar 내부 항목이 패킹된 파일이 아닙니다: " + entryPath);
                }
                string offsetStr = node["offset"] as string;
                if (string.IsNullOrEmpty(offsetStr) || !Regex.IsMatch(offsetStr, "^\\d+$")) {
                    throw new InvalidOperationException("app.asar 항목 오프셋 형식이 올바르지 않습니다.");
                }
                long size = AssertSafeInteger(node["size"], 0, "app.asar 항목 크기가 올바르지 않습니다.");
                long offset;
                if (size > 1048576 || !long.TryParse(offsetStr, out offset) || offset > stream.Length - 8 - headerSize - size) {
                    throw new InvalidOperationException("app.asar 항목 범위가 파일 크기를 벗어났습니다.");
                }
                stream.Position = 8 + headerSize + offset;
                byte[] entryBytes = reader.ReadBytes((int)size);
                if (entryBytes.Length != size) {
                    throw new InvalidOperationException("app.asar 내부 데이터를 끝까지 읽지 못했습니다.");
                }
                string entryJson = strictUtf8.GetString(entryBytes);
                return DeserializeJsonObject(entryJson, "app.asar 내부 항목이 JSON 객체가 아닙니다: " + entryPath);
            }
        }

        private static void AssertProfileCompatibility(string profile, string appVersion, PackageCapability capability) {
            AssertNativeStorageView(profile);
            AssertVersionString(appVersion);
            Version targetVersion = new Version(appVersion);

            string formatFile = Path.Combine(profile, "data", "profile-format.json");
            if (Directory.Exists(formatFile) && !File.Exists(formatFile)) {
                throw new InvalidOperationException("프로필 형식 마커(profile-format.json)가 올바른 파일이 아닙니다.");
            }
            if (File.Exists(formatFile)) {
                FileInfo info = new FileInfo(formatFile);
                if (!IsRegularNonReparseFile(formatFile) || info.Length > 65536) {
                    throw new InvalidOperationException("프로필 형식 마커(profile-format.json)가 손상되었거나 연결 링크입니다.");
                }
                Dictionary<string, object> format = ReadJsonObjectFile(formatFile, 65536);
                if (!format.ContainsKey("minReader") || !format.ContainsKey("minAppVersion")) {
                    throw new InvalidOperationException("프로필 형식 마커(profile-format.json)에 필수 필드가 없습니다.");
                }
                long minReader = AssertSafeInteger(format["minReader"], 2, "프로필의 minReader 번호가 올바르지 않습니다.");
                string minAppVersion = format["minAppVersion"] as string;
                AssertVersionString(minAppVersion);
                if (targetVersion < new Version(minAppVersion)) {
                    throw new InvalidOperationException(
                        string.Format("현재 프로필은 Nagneon {0} 이상에서만 열 수 있습니다 (설치된 버전: {1}).", minAppVersion, appVersion));
                }
                if (capability == null) {
                    throw new InvalidOperationException("패키지의 프로필 reader 지원 정보를 확인할 수 없습니다.");
                }
                if (minReader > capability.ProfileReader) {
                    throw new InvalidOperationException(
                        string.Format("현재 프로필은 reader {0}을(를) 요구하지만 설치된 패키지는 reader {1}까지만 지원합니다.", minReader, capability.ProfileReader));
                }
            }
        }

        private static void AssertNativeStorageView(string profile) {
            string parent = Path.GetFullPath(profile);
            while (!Directory.Exists(parent)) {
                string next = Path.GetDirectoryName(parent);
                if (string.IsNullOrEmpty(next)) {
                    throw new InvalidOperationException("저장 폴더의 상위 디렉터리를 찾을 수 없습니다.");
                }
                parent = next;
            }
            string probe = Path.Combine(parent, ".nagneon-storage-probe-" + Guid.NewGuid().ToString("N") + ".tmp");
            using (FileStream fs = new FileStream(probe, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.None, 4096, FileOptions.DeleteOnClose)) {
                StringBuilder sb = new StringBuilder(32768);
                uint len = NativeMethods.GetFinalPathNameByHandle(fs.SafeFileHandle, sb, 32768, 0);
                if (len == 0 || len >= 32768) {
                    throw new InvalidOperationException("실제 물리 저장 위치를 확인할 수 없습니다.");
                }
                string resolved = sb.ToString();
                if (resolved.StartsWith("\\\\?\\UNC\\", StringComparison.Ordinal)) {
                    resolved = "\\\\" + resolved.Substring(8);
                } else if (resolved.StartsWith("\\\\?\\", StringComparison.Ordinal)) {
                    resolved = resolved.Substring(4);
                }
                if (!string.Equals(Path.GetFullPath(probe), Path.GetFullPath(resolved), StringComparison.OrdinalIgnoreCase)) {
                    throw new InvalidOperationException(
                        string.Format("현재 프로세스의 저장 경로가 가상화/리디렉션되었습니다 ({0} -> {1}). 일반 Windows 탐색기에서 실행해 주세요.", probe, resolved));
                }
            }
        }

        private static string ResolveProductVersion(string exePath, PackageCapability capability, string configVersion) {
            if (capability != null) {
                return capability.AppVersion;
            }
            string exeVer = ResolveExecutableProductVersion(exePath);
            if (!string.IsNullOrEmpty(exeVer)) {
                return exeVer;
            }
            if (!string.IsNullOrEmpty(configVersion)) {
                return configVersion;
            }
            throw new InvalidOperationException("설치된 앱의 버전을 확인할 수 없습니다.");
        }

        private static string ResolveExecutableProductVersion(string exePath) {
            string pv = FileVersionInfo.GetVersionInfo(exePath).ProductVersion;
            if (string.IsNullOrEmpty(pv)) {
                return null;
            }
            Match m = Regex.Match(pv.Trim(), "^(\\d+\\.\\d+\\.\\d+)(?:\\.0)?$");
            return m.Success ? m.Groups[1].Value : null;
        }

        private static bool IsRegularNonReparseFile(string path) {
            if (!File.Exists(path)) {
                return false;
            }
            FileAttributes attrs = File.GetAttributes(path);
            return (attrs & FileAttributes.ReparsePoint) == 0 && (attrs & FileAttributes.Directory) == 0;
        }

        private static Dictionary<string, object> ReadJsonObjectFile(string path, int maxBytes) {
            FileInfo info = new FileInfo(path);
            if (info.Length > maxBytes) {
                throw new InvalidOperationException("JSON 파일 크기가 허용 범위를 초과했습니다.");
            }
            string text = File.ReadAllText(path, new UTF8Encoding(false, true));
            return DeserializeJsonObject(text, "JSON 형식이 객체가 아닙니다.");
        }

        private static Dictionary<string, object> DeserializeJsonObject(string jsonText, string errorMessage) {
            if (string.IsNullOrEmpty(jsonText) || !jsonText.TrimStart().StartsWith("{", StringComparison.Ordinal)) {
                throw new InvalidOperationException(errorMessage);
            }
            JavaScriptSerializer serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = 16777216;
            Dictionary<string, object> dict = serializer.DeserializeObject(jsonText) as Dictionary<string, object>;
            if (dict == null) {
                throw new InvalidOperationException(errorMessage);
            }
            return dict;
        }

        private static string GetRequiredString(Dictionary<string, object> dict, string key, string message) {
            string val = GetOptionalString(dict, key);
            if (string.IsNullOrEmpty(val)) {
                throw new InvalidOperationException(message);
            }
            return val;
        }

        private static string GetOptionalString(Dictionary<string, object> dict, string key) {
            object val;
            if (dict != null && dict.TryGetValue(key, out val)) {
                return val as string;
            }
            return null;
        }

        private static bool IsTruthy(Dictionary<string, object> dict, string key) {
            object val;
            if (dict != null && dict.TryGetValue(key, out val) && val is bool) {
                return (bool)val;
            }
            return false;
        }

        private static long AssertSafeInteger(object val, long minimum, string message) {
            long num;
            if (val is int) {
                num = (int)val;
            } else if (val is long) {
                num = (long)val;
            } else if (val is decimal) {
                decimal d = (decimal)val;
                if (decimal.Truncate(d) != d || d < minimum || d > 9007199254740991m) {
                    throw new InvalidOperationException(message);
                }
                num = (long)d;
            } else if (val is double) {
                double dbl = (double)val;
                if (double.IsNaN(dbl) || double.IsInfinity(dbl) || Math.Truncate(dbl) != dbl || dbl < minimum || dbl > 9007199254740991.0) {
                    throw new InvalidOperationException(message);
                }
                num = (long)dbl;
            } else {
                throw new InvalidOperationException(message);
            }
            if (num < minimum || num > 9007199254740991L) {
                throw new InvalidOperationException(message);
            }
            return num;
        }

        private static void AssertVersionString(string value) {
            if (string.IsNullOrEmpty(value) || !Regex.IsMatch(value, "^\\d+\\.\\d+\\.\\d+$")) {
                throw new InvalidOperationException("앱 버전 문자열 형식이 올바르지 않습니다.");
            }
            string[] parts = value.Split('.');
            foreach (string part in parts) {
                long n;
                if (!long.TryParse(part, out n) || n > 2147483647L) {
                    throw new InvalidOperationException("앱 버전 숫자가 허용 범위를 벗어났습니다.");
                }
            }
        }

        private static string GetFileSha256Lower(string path) {
            using (FileStream fs = File.OpenRead(path))
            using (SHA256 sha = SHA256.Create()) {
                byte[] hash = sha.ComputeHash(fs);
                return BitConverter.ToString(hash).Replace("-", string.Empty).ToLowerInvariant();
            }
        }

        private static string EnsureTrailingSeparator(string path) {
            string full = Path.GetFullPath(path).TrimEnd('\\', '/');
            return full + "\\";
        }

        private static string BuildCommandLineArguments(List<string> args) {
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < args.Count; i++) {
                if (i > 0) sb.Append(' ');
                sb.Append(QuoteArgument(args[i]));
            }
            return sb.ToString();
        }

        private static string QuoteArgument(string arg) {
            if (string.IsNullOrEmpty(arg)) {
                return "\"\"";
            }
            if (arg.IndexOfAny(new char[] { ' ', '\t', '\n', '\v', '"' }) < 0) {
                return arg;
            }
            StringBuilder sb = new StringBuilder();
            sb.Append('"');
            int backslashes = 0;
            foreach (char ch in arg) {
                if (ch == '\\') {
                    backslashes++;
                } else if (ch == '"') {
                    sb.Append('\\', backslashes * 2 + 1);
                    sb.Append('"');
                    backslashes = 0;
                } else {
                    if (backslashes > 0) {
                        sb.Append('\\', backslashes);
                        backslashes = 0;
                    }
                    sb.Append(ch);
                }
            }
            if (backslashes > 0) {
                sb.Append('\\', backslashes * 2);
            }
            sb.Append('"');
            return sb.ToString();
        }
    }
}
'@
    $source = $source.Replace('__ASSEMBLY_VERSION__', $resolvedVersion)
    $tempRoot = Join-Path ([IO.Path]::GetTempPath()) ('nagneon-gui-launcher-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tempRoot -Force | Out-Null
    $csPath = Join-Path $tempRoot 'NagneonLauncher.cs'
    $tempExe = Join-Path $tempRoot 'Nagneon.exe'
    try {
        [IO.File]::WriteAllText($csPath, $source, (New-Object Text.UTF8Encoding($true)))
        $compilerArgs = @(
            '/nologo',
            '/target:winexe',
            '/platform:x64',
            '/optimize+',
            '/utf8output',
            '/r:System.dll',
            '/r:System.Core.dll',
            '/r:System.Web.Extensions.dll',
            '/r:System.Windows.Forms.dll',
            ('/out:' + $tempExe)
        )
        if ($IconPath -and (Test-Path -LiteralPath $IconPath -PathType Leaf)) {
            $compilerArgs += ('/win32icon:' + $IconPath)
        }
        $compilerArgs += $csPath
        $output = & $csc @compilerArgs 2>&1
        if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $tempExe -PathType Leaf)) {
            throw ("Failed to build Nagneon GUI launcher: " + (($output | Out-String).Trim()))
        }
        $targetFull = [IO.Path]::GetFullPath($OutputPath)
        $targetDir = [IO.Path]::GetDirectoryName($targetFull)
        if ($targetDir) {
            New-Item -ItemType Directory -Path $targetDir -Force | Out-Null
        }
        $stageExe = $targetFull + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
        [IO.File]::WriteAllBytes($stageExe, [IO.File]::ReadAllBytes($tempExe))
        if (Test-Path -LiteralPath $targetFull -PathType Leaf) {
            $replaceBackup = $targetFull + '.' + [guid]::NewGuid().ToString('N') + '.bak'
            try {
                [IO.File]::Replace($stageExe, $targetFull, $replaceBackup)
            } finally {
                if (Test-Path -LiteralPath $replaceBackup -PathType Leaf) {
                    Remove-Item -LiteralPath $replaceBackup -Force -ErrorAction SilentlyContinue
                }
            }
        } else {
            [IO.File]::Move($stageExe, $targetFull)
        }
    } finally {
        Remove-Item -LiteralPath $tempRoot -Recurse -Force -ErrorAction SilentlyContinue
    }
}
