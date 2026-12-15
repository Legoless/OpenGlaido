import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL_PLATFORMS, assertDraft, assertNewRelease, assertPublishPlatforms, assertSource, parseReleaseArgs, readBuilds, releaseDraftNotes, releaseManifest, releasePublishedNotes, releaseVersion, repositoryApiPath, type BuildReceipt } from "./release";
import { buildPlan } from "./release-build";
import { checkChangelog } from "./check-changelog";
import { formatReleaseNotes, type ChangelogRelease } from "../src/changelog";

test("GitHub repository lookup has no trailing slash while resource paths stay intact", () => {
  expect(repositoryApiPath("")).toBe("repos/Legoless/OpenGlaido");
  expect(repositoryApiPath("git/ref/heads/main")).toBe("repos/Legoless/OpenGlaido/git/ref/heads/main");
});

const version = "0.1.1";
const entry: ChangelogRelease = { version, date: "2026-04-12", changes: ["Keep the start of speech when recording immediately after pressing the shortcut."] };
const repository = "Legoless/OpenGlaido";
const commit = "a".repeat(40);
const macAssets = ["OpenGlaido.app.tar.gz", "OpenGlaido.app.tar.gz.sig", `OpenGlaido_${version}_aarch64.dmg`];
const windowsAssets = [`OpenGlaido_${version}_x64-setup.exe`, `OpenGlaido_${version}_x64-setup.exe.sig`, `OpenGlaido_${version}_x64_en-US.msi`, `OpenGlaido_${version}_x64_en-US.msi.sig`];
const linuxAssets = [`OpenGlaido_${version}_amd64.AppImage`, `OpenGlaido_${version}_amd64.AppImage.sig`, `OpenGlaido_${version}_amd64.deb`, `OpenGlaido_${version}_amd64.deb.sig`];

function withDirectory(check: (directory: string) => void) {
  const directory = mkdtempSync(join(tmpdir(), "openglaido-release-test-"));
  try { check(directory); } finally { rmSync(directory, { recursive: true, force: true }); }
}

function writeAssets(directory: string, names: string[]) {
  mkdirSync(directory, { recursive: true });
  return names.map((name) => {
    const path = join(directory, name);
    writeFileSync(path, name.endsWith(".sig") ? "test-signature\n" : "test-artifact");
    return path;
  });
}

function writeReceipt(directory: string, platform: BuildReceipt["platform"], changes: Partial<BuildReceipt> = {}) {
  const names = platform === "darwin-aarch64" ? macAssets : platform === "windows-x86_64" ? windowsAssets : linuxAssets;
  writeAssets(directory, names);
  const assets = Object.fromEntries(names.map((name) => [name, createHash("sha256").update(name.endsWith(".sig") ? "test-signature\n" : "test-artifact").digest("hex")]));
  const receipt: BuildReceipt = { schema: 1, repository, version, commit, platform, assets, ...changes };
  writeFileSync(join(directory, "release-build.json"), JSON.stringify(receipt));
  return receipt;
}

test("releases require matching stable versions and never reuse a release or tag", () => {
  expect(releaseVersion("0.1.1", "0.1.1", "0.1.1")).toBe("0.1.1");
  for (const invalid of ["0.1.1-beta.1", "v0.1.1", "01.1.1", "0.1"]) {
    expect(() => releaseVersion(invalid, invalid, invalid)).toThrow();
  }
  expect(() => releaseVersion("0.1.1", "0.1.0", "0.1.1")).toThrow();
  expect(() => releaseVersion("0.1.1", "0.1.1", "0.1.0")).toThrow();
  assertNewRelease([], "v0.1.1", false);
  expect(() => assertNewRelease([{ tag_name: "v0.1.1" }], "v0.1.1", false)).toThrow();
  expect(() => assertNewRelease([], "v0.1.1", true)).toThrow();
  const draft = { id: 1, draft: true, tag_name: "v0.1.1", target_commitish: "sha", html_url: "" };
  assertDraft(draft, "0.1.1", "sha");
  for (const changed of [{ draft: false }, { tag_name: "v0.1.0" }, { target_commitish: "other" }]) {
    expect(() => assertDraft({ ...draft, ...changed }, "0.1.1", "sha")).toThrow();
  }
});

test("manifest accepts complete single-platform or combined releases and preserves Windows installer type", () => {
  withDirectory((directory) => {
    const mac = writeAssets(directory, macAssets);
    const windows = writeAssets(directory, windowsAssets);
    const macManifest = releaseManifest(mac, repository, version, entry);
    expect(Object.keys(macManifest.platforms)).toEqual(["darwin-aarch64", "darwin-aarch64-app"]);
    const windowsManifest = releaseManifest(windows, repository, version, entry);
    expect(Object.keys(windowsManifest.platforms)).toEqual(["windows-x86_64", "windows-x86_64-nsis", "windows-x86_64-msi"]);
    const linux = writeAssets(directory, linuxAssets);
    const linuxManifest = releaseManifest(linux, repository, version, entry);
    expect(Object.keys(linuxManifest.platforms)).toEqual(["linux-x86_64", "linux-x86_64-appimage", "linux-x86_64-deb"]);
    expect(linuxManifest.platforms["linux-x86_64"].url).toEndWith(".AppImage");
    expect(linuxManifest.platforms["linux-x86_64-deb"].url).toEndWith(".deb");
    const manifest = releaseManifest([...mac, ...windows, ...linux], repository, version, entry);
    expect(Object.keys(manifest.platforms)).toEqual(["darwin-aarch64", "darwin-aarch64-app", "windows-x86_64", "windows-x86_64-nsis", "windows-x86_64-msi", "linux-x86_64", "linux-x86_64-appimage", "linux-x86_64-deb"]);
    expect(manifest.version).toBe(version);
    expect(manifest.platforms["darwin-aarch64"].signature).toBe("test-signature");
    expect(manifest.platforms["windows-x86_64-msi"].url).toBe("https://github.com/Legoless/OpenGlaido/releases/download/v0.1.1/OpenGlaido_0.1.1_x64_en-US.msi");
    expect(manifest.platforms["windows-x86_64"].url).toEndWith("-setup.exe");
  });
});

test("updater and GitHub draft notes share the selected changelog entry", () => {
  withDirectory((directory) => {
    const manifest = releaseManifest(writeAssets(directory, macAssets), repository, version, entry);
    const draft = releaseDraftNotes(entry, commit, ["darwin-aarch64"]);
    expect(manifest.notes).toBe(formatReleaseNotes(entry));
    expect(manifest.notes).toContain(entry.version);
    expect(manifest.notes).toContain(entry.date);
    expect(manifest.notes).toContain(entry.changes[0]);
    expect(draft).toStartWith(`${manifest.notes}\n\n---\n\n`);
    expect(draft).toContain(`Locally built from ${commit}.`);
    expect(draft).toContain("Included platforms: darwin-aarch64.");
    expect(manifest.notes).not.toContain("Locally built");
    expect(() => releaseManifest(writeAssets(directory, macAssets), repository, version, { ...entry, version: "0.1.0" })).toThrow("notes must match");
  });
});

test("release changelog checks require matching app versions, current notes and cleared drafts", () => {
  const data = { unreleased: [], releases: [entry] };
  expect(checkChangelog(data, version, version, version, true)).toEqual(entry);
  const draft = { ...data, unreleased: ["Add a changelog viewer in Settings."] };
  expect(checkChangelog(draft, version, version, version)).toEqual(entry);
  expect(() => checkChangelog(draft, version, version, version, true)).toThrow();
  expect(() => checkChangelog(data, "0.1.2", "0.1.2", "0.1.2")).toThrow();
  expect(() => checkChangelog(data, version, "0.1.0", version)).toThrow("versions must match");
  expect(() => checkChangelog(data, version, version, "0.1.0")).toThrow("versions must match");
  expect(() => checkChangelog({ ...data, releases: [{ ...entry, changes: [] }] }, version, version, version)).toThrow();
});

test("manifest rejects missing packages, duplicate names, unsupported assets and empty signatures", () => {
  withDirectory((directory) => {
    const files = writeAssets(directory, [...macAssets, ...windowsAssets, ...linuxAssets]);
    for (let missing = 0; missing < files.length; missing++) {
      expect(() => releaseManifest(files.filter((_, index) => index !== missing), repository, version, entry)).toThrow();
    }
    expect(() => releaseManifest([], repository, version, entry)).toThrow();
    expect(() => releaseManifest([...files, files[0]], repository, version, entry)).toThrow();
    expect(() => releaseManifest([...files, join(directory, "other", macAssets[0])], repository, version, entry)).toThrow();
    expect(() => releaseManifest(files, repository, "0.1.2", { ...entry, version: "0.1.2" })).toThrow();
    expect(() => releaseManifest(files, "invalid/repo/path", version, entry)).toThrow();
    for (const unexpected of ["OpenGlaido_0.1.1_x64.dmg", "OpenGlaido_0.1.1_arm64-setup.exe", "extra.txt"]) {
      expect(() => releaseManifest([...files, join(directory, unexpected)], repository, version, entry)).toThrow();
    }
    for (const signature of files.filter((file) => file.endsWith(".sig"))) {
      writeFileSync(signature, " \n");
      expect(() => releaseManifest(files, repository, version, entry)).toThrow();
      writeFileSync(signature, "test-signature\n");
    }
  });
});

test("receipts verify complete macOS, Windows and combined local builds", () => {
  withDirectory((directory) => {
    const macDirectory = join(directory, "darwin-aarch64");
    const mac = writeReceipt(macDirectory, "darwin-aarch64");
    const build = readBuilds(directory, version);
    expect(build.commit).toBe(commit);
    expect(build.platforms).toEqual(["darwin-aarch64"]);
    expect(Object.fromEntries([...build.assets].map(([name, asset]) => [name, asset.hash]))).toEqual(mac.assets);
    expect(build.assets.get(macAssets[0])?.path).toBe(join(macDirectory, macAssets[0]));

    const windowsDirectory = join(directory, "windows-x86_64");
    writeReceipt(windowsDirectory, "windows-x86_64");
    expect(readBuilds(windowsDirectory, version).platforms).toEqual(["windows-x86_64"]);
    const linuxDirectory = join(directory, "linux-x86_64");
    writeReceipt(linuxDirectory, "linux-x86_64");
    expect(readBuilds(linuxDirectory, version).platforms).toEqual(["linux-x86_64"]);
    const combined = readBuilds(directory, version);
    expect(combined.commit).toBe(commit);
    expect(combined.platforms.sort()).toEqual(["darwin-aarch64", "linux-x86_64", "windows-x86_64"]);
    expect([...combined.assets.keys()].sort()).toEqual([...macAssets, ...windowsAssets, ...linuxAssets].sort());
  });
});

test("receipts reject changed, missing or extra build files", () => {
  withDirectory((directory) => {
    expect(() => readBuilds(directory, version)).toThrow();
    writeReceipt(directory, "darwin-aarch64");
    writeFileSync(join(directory, macAssets[0]), "tampered");
    expect(() => readBuilds(directory, version)).toThrow();
    writeAssets(directory, macAssets);
    rmSync(join(directory, macAssets[0]));
    expect(() => readBuilds(directory, version)).toThrow();
    writeAssets(directory, macAssets);
    writeFileSync(join(directory, "extra.txt"), "extra");
    expect(() => readBuilds(directory, version)).toThrow();
  });
});

test("receipts reject malformed metadata and invalid asset maps", () => {
  withDirectory((directory) => {
    const receipt = writeReceipt(directory, "darwin-aarch64");
    const path = join(directory, "release-build.json");
    for (const changed of [
      { schema: 2 }, { repository: "Other/OpenGlaido" }, { version: "0.1.2" },
      { commit: "short" }, { platform: "linux-aarch64" }, { platform: "windows-x86_64" },
      { assets: null }, { assets: [] }, { assets: {} },
      { assets: { ...receipt.assets, [macAssets[0]]: "invalid-hash" } },
      { assets: { "../escape": "a".repeat(64) } },
    ]) {
      writeFileSync(path, JSON.stringify({ ...receipt, ...changed }));
      expect(() => readBuilds(directory, version)).toThrow();
    }
    for (const malformed of ["{", "null", "[]", "{}"]) {
      writeFileSync(path, malformed);
      expect(() => readBuilds(directory, version)).toThrow();
    }
  });
});

test("receipts reject mixed source commits and duplicate platforms", () => {
  withDirectory((directory) => {
    writeReceipt(join(directory, "mac"), "darwin-aarch64");
    const other = join(directory, "other");
    writeReceipt(other, "windows-x86_64", { commit: "b".repeat(40) });
    expect(() => readBuilds(directory, version)).toThrow();
    rmSync(other, { recursive: true });
    writeReceipt(other, "darwin-aarch64");
    expect(() => readBuilds(directory, version)).toThrow();
  });
});

test("upload requires clean source and identical full local, remote and build commits", () => {
  assertSource(true, commit, commit, commit);
  expect(() => assertSource(false, commit, commit, commit)).toThrow();
  expect(() => assertSource(true, commit, "b".repeat(40), commit)).toThrow();
  expect(() => assertSource(true, commit, commit, "b".repeat(40))).toThrow();
  for (const invalid of ["", "a".repeat(39), "a".repeat(41), "g".repeat(40), "A".repeat(40)]) {
    expect(() => assertSource(true, invalid, invalid, invalid)).toThrow();
  }
});

test("build plans use complete native Apple Silicon and Windows x64 packages", () => {
  expect(buildPlan("darwin", "arm64", version)).toEqual({
    platform: "darwin-aarch64", target: "aarch64-apple-darwin", bundles: "app,dmg",
    assets: ["macos/OpenGlaido.app.tar.gz", "macos/OpenGlaido.app.tar.gz.sig", `dmg/OpenGlaido_${version}_aarch64.dmg`],
  });
  expect(buildPlan("win32", "x64", version)).toEqual({
    platform: "windows-x86_64", target: "x86_64-pc-windows-msvc", bundles: "nsis,msi",
    assets: windowsAssets.map((name) => `${name.includes("-setup.exe") ? "nsis" : "msi"}/${name}`),
  });
  expect(buildPlan("linux", "x64", version)).toEqual({
    platform: "linux-x86_64", target: "x86_64-unknown-linux-gnu", bundles: "appimage,deb",
    assets: linuxAssets.map((name) => `${name.includes(".deb") ? "deb" : "appimage"}/${name}`),
  });
  for (const [platform, architecture] of [["darwin", "x64"], ["win32", "arm64"], ["linux", "arm64"]]) {
    expect(() => buildPlan(platform, architecture, version)).toThrow();
  }
  expect(() => buildPlan("darwin", "arm64", "0.1.1-beta.1")).toThrow();
});

test("publish CLI parsing and platform completeness guard prevent accidental partial publishes", () => {
  expect(parseReleaseArgs([])).toEqual({ action: "help", allowPartial: false });
  expect(parseReleaseArgs(["check"])).toEqual({ action: "check", allowPartial: false });
  expect(parseReleaseArgs(["verify", "release-artifacts/2.2.0"])).toEqual({ action: "verify", directory: "release-artifacts/2.2.0", allowPartial: false });
  expect(parseReleaseArgs(["upload", "release-artifacts/2.2.0"])).toEqual({ action: "upload", directory: "release-artifacts/2.2.0", allowPartial: false });
  expect(parseReleaseArgs(["upload", "release-artifacts/2.2.0", "--publish"])).toEqual({ action: "publish", directory: "release-artifacts/2.2.0", allowPartial: false });
  expect(parseReleaseArgs(["publish", "release-artifacts/2.2.0"])).toEqual({ action: "publish", directory: "release-artifacts/2.2.0", allowPartial: false });
  expect(parseReleaseArgs(["publish", "release-artifacts/2.2.0", "--allow-partial"])).toEqual({ action: "publish", directory: "release-artifacts/2.2.0", allowPartial: true });
  for (const invalid of [
    ["unknown"],
    ["check", "release-artifacts/2.2.0"],
    ["upload"],
    ["publish"],
    ["upload", "release-artifacts/2.2.0", "--allow-partial"],
    ["verify", "release-artifacts/2.2.0", "--publish"],
    ["publish", "release-artifacts/2.2.0", "--bogus"],
  ]) {
    expect(() => parseReleaseArgs(invalid)).toThrow();
  }
  assertPublishPlatforms([...ALL_PLATFORMS]);
  expect(() => assertPublishPlatforms(["darwin-aarch64"])).toThrow("missing: windows-x86_64, linux-x86_64");
  assertPublishPlatforms(["darwin-aarch64"], true);
  const published = releasePublishedNotes(entry, commit, [...ALL_PLATFORMS]);
  expect(published).toStartWith(`${formatReleaseNotes(entry)}\n\n---\n\n`);
  expect(published).not.toContain("Test these packages before publishing.");
});
