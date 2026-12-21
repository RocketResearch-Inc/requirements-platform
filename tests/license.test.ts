import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import test from "node:test";

const path = (file: string) => new URL("../" + file, import.meta.url);
const read = (file: string) => readFileSync(path(file), "utf8");
const metadata = JSON.parse(read("package.json"));

test("the core carries the approved MIT notice and stays protected from npm publication", () => {
  assert.equal(metadata.license, "MIT");
  assert.equal(metadata.private, true);
  assert.equal(existsSync(path("LICENSE.proposed.md")), false);
  const license = read("LICENSE").replaceAll("\r\n", "\n");
  assert.ok(license.startsWith("MIT License\n\nCopyright (c) 2026 RocketResearch, Inc.\n"));
  assert.equal(createHash("sha256").update(license).digest("hex"),
    "a21db87316b9f3b1445f8f557a9a72142b3e24e1315e58a791e235cf0c415b1d");
  for (const doc of ["README.md", "THIRD_PARTY.md"]) {
    assert.ok(read(doc).includes("[MIT License](LICENSE)"));
    assert.doesNotMatch(read(doc), /LICENSE\.proposed|UNLICENSED/);
  }
});

test("every direct package has a versioned notice entry with local files", () => {
  const inventory = read("THIRD_PARTY.md");
  const lock = read("pnpm-lock.yaml").replaceAll("\r\n", "\n").split("\npackages:")[0].replaceAll("'", "");
  const names = Object.keys({ ...metadata.dependencies, ...metadata.devDependencies });
  const rows = inventory.split("\n").filter(line => line.startsWith("| `"));
  assert.equal(rows.length, names.length);
  for (const name of names) {
    const row = rows.find(line => line.startsWith("| `" + name + "` | "));
    assert.ok(row, name);
    const version = row.split("|")[2].trim();
    const locked = lock.split("\n      " + name + ":\n")[1]?.split("version: ")[1]?.split(/[\n(]/)[0];
    assert.equal(version, locked, name);
    const directory = "notices/" + name + "/";
    const files = readdirSync(path(directory));
    assert.ok(files.length > 0);
    for (const file of files) {
      assert.ok(row.includes("(" + directory + file + ")"), name);
      assert.ok(read(directory + file).trim().length > 0);
    }
  }
});
