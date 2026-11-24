import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from '@playwright/test';
import { gradeCell } from './support/boardMeasure';
import { assertDeclaredRowsMatchCells, declaredDefect, runGradeCell } from './support/captureDefects';
import {
  PROPERTY_IDS,
  bootId,
  captureDir,
  capturePassFor,
  cellTitle,
  gradingCells,
  zoomId,
  type CaptureCell,
  type CaptureEntry,
  type CaptureManifest,
  type CapturePass,
} from './support/captureMatrix';

// board-grade.capture.ts - grades what the capture project measured, one test per (property,
// cell), generated at collection time from `gradingCells`. The capture project
// (`board.capture.ts`) runs first (this project depends on it) and writes one manifest per boot;
// each test here reads only that manifest. No capture is compared with a stored image.
//
// It loops over every property in `PROPERTY_IDS` order. A zoom where the board overflows the
// viewport has several tiles. Each subject (a machine, a glyph, a fault ring, a belt tile, a rail,
// an end cap, an item dot) is graded in the first tile of its property's capture pass
// (`capturePassFor`) that measured it (`gradeCell`); a subject the scene holds
// that no tile measured is an offender, a cell with no subject at all is an offender, and so is a
// cell with no manifest entry.
//
// DECLARED CELLS. A cell with a row in `captureDefects.ts` is a known defect: its test carries the
// row's requirement tag and a `fixed-by` annotation with the row's measured reason, and
// `runGradeCell` calls `test.fail()` only once the failure is exactly the row's offenders, all
// measured. A crash, a missing entry, an unmeasured side or a different set of offenders throws
// before that, so the test stays expected to pass and is reported as failed.

/** Each boot's manifest, read once per worker. */
const manifests = new Map<string, CaptureManifest>();

/** Every tile the manifest holds for this cell in one pass, in tile order. Throws when there is none. */
function entriesFor(cell: CaptureCell, pass: CapturePass): CaptureEntry[] {
  const path = join(captureDir(cell), 'manifest.json');
  if (!existsSync(path)) throw new Error(`no manifest for boot ${bootId(cell)} at ${path}: the capture test for this boot didn't write one`);
  const manifest = manifests.get(path) ?? (JSON.parse(readFileSync(path, 'utf8')) as CaptureManifest);
  manifests.set(path, manifest);
  const entries = manifest.entries.filter((e) => e.cell.zoom === cell.zoom && e.pass === pass).sort((a, b) => a.tile - b.tile);
  if (entries.length === 0) throw new Error(`the manifest for boot ${bootId(cell)} has no ${pass} capture at zoom ${zoomId(cell.zoom)}, which this cell expects`);
  return entries;
}


// A row that matches no cell, or two rows on one cell, stops the run here at collection.
assertDeclaredRowsMatchCells();

for (const property of PROPERTY_IDS) {
  for (const cell of gradingCells(property)) {
    const row = declaredDefect(property, cell);
    const details = row === undefined ? {} : { tag: `@${row.fixes}`, annotation: { type: 'fixed-by', description: row.why } };
    test(cellTitle(property, cell), details, () => {
      runGradeCell(cell, row, (c) => gradeCell(property, c, entriesFor(c, capturePassFor(property))), () => test.fail());
    });
  }
}
