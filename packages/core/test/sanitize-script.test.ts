import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");
const SANITIZE_SCRIPT = path.join(REPO_ROOT, "scripts/sanitize-check.sh");

function runSanitizeInTempRepo(files: Record<string, string>): {
  status: number | null;
  stdout: string;
  stderr: string;
} {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ecc-sanitize-test-"));
  try {
    const initRes = spawnSync("git", ["init", "-q"], {
      cwd: tmpDir,
      encoding: "utf8",
    });
    assert.equal(initRes.status, 0);

    const fileNames = Object.keys(files);
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = path.join(tmpDir, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, "utf8");
    }

    if (fileNames.length > 0) {
      const addRes = spawnSync("git", ["add", "--", ...fileNames], {
        cwd: tmpDir,
        encoding: "utf8",
      });
      assert.equal(addRes.status, 0);
    }

    const res = spawnSync("bash", [SANITIZE_SCRIPT], {
      cwd: tmpDir,
      encoding: "utf8",
    });
    return {
      status: res.status,
      stdout: res.stdout ?? "",
      stderr: res.stderr ?? "",
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

describe("scripts/sanitize-check.sh", () => {
  it("warns and exits 0 on an empty git repository with zero tracked files", () => {
    const res = runSanitizeInTempRepo({});
    assert.equal(res.status, 0);
    assert.match(res.stdout, /SANITIZE_WARN/);
  });

  it("exits 0 on clean files with allowlisted emails, non-tracker paths like django/foo, and sanitize-allow annotations", () => {
    const fakeAllowedToken = ["ghp", "_", "Z".repeat(36)].join("");
    const res = runSanitizeInTempRepo({
      "README.md": [
        "Contact security@example.com or 12345+dev@users.noreply.github.com.",
        "See django/foo and cargo/build for normal path segments.",
        `Example allowlisted fixture: ${fakeAllowedToken} # sanitize-allow`,
      ].join("\n"),
    });
    assert.equal(res.status, 0, `stderr=${res.stderr} stdout=${res.stdout}`);
    assert.match(res.stdout, /SANITIZE_OK scanned=1/);
  });

  it("fails closed on secrets, internal tracker IDs, corporate hostnames, home paths, and non-example emails without printing secret text", () => {
    const fakeGh = ["ghp", "_", "X".repeat(36)].join("");
    const fakeAws = ["AKIA", "1234567890ABCDEF"].join("");
    const fakePem = ["-----BEGIN ", "EC PRIVATE KEY", "-----"].join("");
    const fakeTracker = ["b", "/", "123456789"].join("");
    const fakeCorpHost = ["foo", ".corp.", "google.com"].join("");
    const fakeHome = ["/", "Users", "/alice/dev"].join("");
    const fakeEmail = ["alice", "@", "acme-real-corp.io"].join("");

    const res = runSanitizeInTempRepo({
      "leak.txt": [
        fakeGh,
        fakeAws,
        fakePem,
        `Tracked in ${fakeTracker}`,
        `Host https://${fakeCorpHost}`,
        `Path ${fakeHome}`,
        `Email ${fakeEmail}`,
      ].join("\n"),
    });

    assert.equal(res.status, 1);
    const combined = `${res.stdout}\n${res.stderr}`;
    for (const rule of [
      "SECRET_GITHUB_TOKEN",
      "SECRET_AWS_KEY",
      "SECRET_PEM_PRIVATE_KEY",
      "INTERNAL_TRACKER_ID",
      "CORP_HOSTNAME",
      "PERSONAL_HOME_PATH",
      "NON_EXAMPLE_EMAIL",
    ]) {
      assert.ok(combined.includes(rule), `Expected rule ${rule} in output`);
    }

    // Must NEVER print matched secret text
    assert.equal(combined.includes(fakeGh), false);
    assert.equal(combined.includes(fakeAws), false);
    assert.equal(combined.includes(fakePem), false);
    assert.equal(combined.includes(fakeEmail), false);
  });

  it("allows npm registry deprecated notices in package-lock.json while still catching corp hostnames in lockfiles", () => {
    const vendorEmail = ["maintainer", "@", "vendor-pkg.io"].join("");
    const cleanLock = runSanitizeInTempRepo({
      "package-lock.json": `{\n  "packages": {\n    "node_modules/x": {\n      "deprecated": "Support at ${vendorEmail}"\n    }\n  }\n}\n`,
    });
    assert.equal(cleanLock.status, 0);

    const corpHost = ["npm", ".corp.", "google.com"].join("");
    const corpLock = runSanitizeInTempRepo({
      "package-lock.json": `{"resolved": "https://${corpHost}/pkg.tgz"}\n`,
    });
    assert.equal(corpLock.status, 1);
    assert.match(corpLock.stdout, /CORP_HOSTNAME/);
  });
});
