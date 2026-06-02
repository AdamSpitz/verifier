// loader.ts — read all check definitions. Definitions are .json files so they
// stay pure data (no logic to hide in config). The LOGIC lives in the command
// each definition points at, never in the definition itself.

import { promises as fs } from "node:fs";
import path from "node:path";
import { getChecksDir } from "./config.js";
import { checkInputIds } from "./inputs.js";
import type { Definition } from "./types.js";

/** Recursively collect *.def.json files. Subdirectories are purely for your
 *  own organisation (checks/money/, checks/docs/) — the structure that matters is
 *  the `inputs` graph, not the folder layout. */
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
  const files = await findDefFiles(getChecksDir());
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
    if (def.id.includes("/") || def.id.includes(".."))
      throw new Error(`Check id "${def.id}" must not contain path separators`);
    for (const id of checkInputIds(def))
      if (!defs.has(id)) throw new Error(`Check "${def.id}" reads missing check input "${id}"`);
  }
  // Cycle check over the input DAG (A reads B reads A would never settle).
  for (const def of defs.values()) detectCycle(def.id, defs, new Set());
}

function detectCycle(id: string, defs: Map<string, Definition>, stack: Set<string>): void {
  if (stack.has(id)) throw new Error(`Cycle in input graph at "${id}"`);
  const def = defs.get(id);
  if (!def) return;
  stack.add(id);
  for (const child of checkInputIds(def)) detectCycle(child, defs, stack);
  stack.delete(id);
}
