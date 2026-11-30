// Replays real engine output (recorded with `glassdb --json`) through the UI model.
// If the model ever disagrees with the snapshot read from storage, the UI would be
// showing something the engine did not do. Regenerate with `npm run fixtures`.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { DbSnapshot, Response } from "../engine/types";
import { layoutPage } from "../scene/layout";
import { applyPoolEvent, diffPool, emptyPool, poolFromSnapshot, type VPool } from "./pool";
import { applyEvent, deadRegions, diff, fromSnapshot, type Pages } from "./visual";

const steps: { response: Response; snapshot: DbSnapshot }[] = readFileSync(
  new URL("./__fixtures__/script.jsonl", import.meta.url),
  "utf8",
)
  .trim()
  .split("\n")
  .map((l) => JSON.parse(l));

describe("event replay matches storage", () => {
  let model: Pages = {};
  let pool: VPool = emptyPool(4);
  steps.forEach(({ response, snapshot }, i) => {
    it(`step ${i + 1}: ${response.command}`, () => {
      for (const e of response.events) {
        model = applyEvent(model, e);
        pool = applyPoolEvent(pool, e);
      }
      expect(diff(model, snapshot)).toEqual([]);
      expect(diffPool(pool, snapshot)).toEqual([]);
      for (const p of snapshot.pages) {
        if (p.valid) expect(deadRegions(model[p.page_id])).toEqual(p.dead_regions);
      }
      // The UI replaces its model with the snapshot once a batch is shown.
      model = fromSnapshot(snapshot);
      pool = poolFromSnapshot(snapshot);
    });
  });
});

describe("layout", () => {
  const last = steps.find((s) => s.response.command === "fill 400")!.snapshot;
  const pages = fromSnapshot(last);
  for (const mode of ["magnified", "true"] as const) {
    it(`keeps bands ordered and inside the page (${mode})`, () => {
      for (const p of Object.values(pages)) {
        const l = layoutPage(p, mode);
        const bands = [l.header, ...l.slots, l.free, ...l.segments];
        let prev = 0;
        for (const b of bands) {
          expect(b.d0).toBeGreaterThanOrEqual(prev - 1e-9);
          expect(b.d1).toBeGreaterThanOrEqual(b.d0);
          prev = b.d1;
        }
        expect(prev).toBeCloseTo(4, 6);
      }
    });
  }
});
