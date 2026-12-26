import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import yaml from "js-yaml";
import {
  collectAllStepsAndUses,
  discoverActionMjsFiles,
  discoverAllYamlSurfaces,
  extractNodeHeredocs,
  readRepoFile,
  REPO_ROOT,
} from "./helpers.mjs";

describe("W1-S3 Embedded Shell & JS Syntax Verification", () => {
  const surfaces = discoverAllYamlSurfaces();

  it("AC-W1C-02: passes bash -n on all shell run steps, node --check on all embedded JS and action scripts, and zero raw ${{ in run/script", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ecc-syntax-check-"));
    try {
      let bashCount = 0;
      let jsCount = 0;

      for (const relPath of surfaces.all) {
        const doc = yaml.load(readRepoFile(relPath), {
          schema: yaml.JSON_SCHEMA,
        });
        const { steps } = collectAllStepsAndUses(doc);

        for (const { scope, step } of steps) {
          if (typeof step.run === "string") {
            assert.equal(
              /\$\{\{/.test(step.run),
              false,
              `${relPath} ${scope} contains raw GitHub expression "\${{" inside run: body; bind via step env: instead`,
            );

            const shPath = path.join(tmpDir, `step_${bashCount}.sh`);
            bashCount += 1;
            fs.writeFileSync(shPath, step.run, "utf8");
            const bashRes = spawnSync("bash", ["-n", shPath], {
              shell: false,
              encoding: "utf8",
            });
            assert.equal(
              bashRes.status,
              0,
              `bash -n failed for ${relPath} ${scope}:\n${bashRes.stderr}`,
            );

            for (const heredoc of extractNodeHeredocs(step.run)) {
              const ext = heredoc.isModule ? ".mjs" : ".cjs";
              const jsPath = path.join(tmpDir, `heredoc_${jsCount}${ext}`);
              jsCount += 1;
              fs.writeFileSync(jsPath, heredoc.code, "utf8");
              const nodeRes = spawnSync(process.execPath, ["--check", jsPath], {
                shell: false,
                encoding: "utf8",
              });
              assert.equal(
                nodeRes.status,
                0,
                `node --check failed for heredoc in ${relPath} ${scope}:\n${nodeRes.stderr}`,
              );
            }
          }

          if (
            typeof step.uses === "string" &&
            step.uses.startsWith("actions/github-script@") &&
            step.with &&
            typeof step.with.script === "string"
          ) {
            assert.equal(
              /\$\{\{/.test(step.with.script),
              false,
              `${relPath} ${scope} contains raw GitHub expression "\${{" inside github-script body; bind via step env: instead`,
            );
            const wrapped = `async function __eccScript(require, github, context, core, glob, io, exec) {\n${step.with.script}\n}\n`;
            const jsPath = path.join(tmpDir, `ghscript_${jsCount}.cjs`);
            jsCount += 1;
            fs.writeFileSync(jsPath, wrapped, "utf8");
            const nodeRes = spawnSync(process.execPath, ["--check", jsPath], {
              shell: false,
              encoding: "utf8",
            });
            assert.equal(
              nodeRes.status,
              0,
              `node --check failed for github-script in ${relPath} ${scope}:\n${nodeRes.stderr}`,
            );
          }
        }
      }

      assert.ok(bashCount > 0, "Expected at least one Bash run: step checked");
      assert.ok(jsCount > 0, "Expected at least one embedded JS block checked");

      // Standalone composite action scripts: valid syntax + Node 22 stdlib-only imports
      const actionScripts = discoverActionMjsFiles();
      assert.ok(
        actionScripts.includes("actions/config-protection-guard/guard.mjs"),
      );
      assert.ok(actionScripts.includes("actions/red-proof-gate/red-proof.mjs"));

      const importSpecRe =
        /\bimport\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;
      for (const scriptRel of actionScripts) {
        const abs = path.join(REPO_ROOT, scriptRel);
        const check = spawnSync(process.execPath, ["--check", abs], {
          shell: false,
          encoding: "utf8",
        });
        assert.equal(
          check.status,
          0,
          `node --check failed for ${scriptRel}: ${check.stderr}`,
        );

        const src = fs.readFileSync(abs, "utf8");
        importSpecRe.lastIndex = 0;
        let m = importSpecRe.exec(src);
        while (m !== null) {
          const spec = m[1];
          assert.ok(
            spec.startsWith("node:"),
            `Standalone action script ${scriptRel} must import Node stdlib only, found "${spec}"`,
          );
          m = importSpecRe.exec(src);
        }
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
