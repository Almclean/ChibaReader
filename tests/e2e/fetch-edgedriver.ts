// Downloads the Microsoft Edge WebDriver matching the installed WebView2 runtime into
// .tools/msedgedriver/ (git-ignored). tauri-driver uses it to drive the real app on Windows.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") {
  console.log("Edge WebDriver is only needed on Windows (Linux uses WebKitWebDriver).");
  process.exit(0);
}

const root = fileURLToPath(new URL("../..", import.meta.url));
const dir = join(root, ".tools/msedgedriver");
const exe = join(dir, "msedgedriver.exe");

const key = "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\EdgeUpdate\\Clients\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
const query = execFileSync("reg", ["query", key, "/v", "pv"], { encoding: "utf8" });
const version = query.match(/pv\s+REG_SZ\s+([\d.]+)/)?.[1];
if (!version) throw new Error("WebView2 runtime version not found");

const stamp = join(dir, "VERSION");
if (existsSync(exe) && existsSync(stamp) && readFileSync(stamp, "utf8").trim() === version) {
  console.log(`msedgedriver ${version} already present`);
  process.exit(0);
}

const url = `https://msedgedriver.microsoft.com/${version}/edgedriver_win64.zip`;
const res = await fetch(url);
if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
const zip = join(dir, "edgedriver.zip");
writeFileSync(zip, new Uint8Array(await res.arrayBuffer()));
// Windows' bsdtar reads zips; a GNU tar earlier on PATH (Git Bash) would not.
execFileSync(join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe"), ["-xf", zip, "-C", dir]);
rmSync(zip);
writeFileSync(stamp, version);
console.log(`msedgedriver ${version} → ${exe}`);
