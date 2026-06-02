// loader.ts — read all check definitions. Definitions are .json files so they
// stay pure data (no logic to hide in config). The LOGIC lives in the command
// each definition points at, never in the definition itself.

import { promises as fs } from "node:fs";
import path from "node:path";
import type { Definition } from "./types.js";

const CHECKS_DIR = process.env.VERIFIER_CHECKS ?? "checks";

/** Recursively collect *.def.json files. Subdirectories are purely for your
 *  own organisation (checks/money/, checks/docs/) — the tree that matters is
 *  the `parent` links, not the folder layout. */
async function findDefFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await findDefFiles(full)));
    else if (e.name.endsWith(".def.json")) out.push(full);
  }
  return out;
}

export async function loadDefinitions(): Promise<Map<string, Definition>> {
  const files = await findDefFiles(CHECKS_DIR);
  const defs = new Map<string, Definition>();
  for (const f of files) {
    const def = JSON.parse(await fs.readFile(f, "utf8")) as Definition;
    if (defs.has(def.id)) throw new Error(`Duplicate check id "${def.id}" (${f})`);
    defs.set(def.id, def);
  }
  validate(defs);
  return defs;
}

/** Fail loudly at load time on structural mistakes — better than a confusing
 *  runtime surprise three weeks later. */
function validate(defs: Map<string, Definition>): void {
  for (const def of defs.values()) {
    if (def.parent && !defs.has(def.parent))
      throw new Error(`Check "${def.id}" names missing parent "${def.parent}"`);
    if (def.children) {
      for (const c of def.children)
        if (!defs.has(c)) throw new Error(`Supervisor "${def.id}" names missing child "${c}"`);
      if (!def.rollup) throw new Error(`Supervisor "${def.id}" has children but no rollup rule`);
    }
    if (def.id.includes("/") || def.id.includes(".."))
      throw new Error(`Check id "${def.id}" must not contain path separators`);
  }
  // Cheap cycle check: walk parents to root, bail if we loop.
  for (const def of defs.values()) {
    const seen = new Set<string>();
    let cur: string | null = def.id;
    while (cur) {
      if (seen.has(cur)) throw new Error(`Cycle in parent chain at "${def.id}"`);
      seen.add(cur);
      cur = defs.get(cur)!.parent;
    }
  }
}
