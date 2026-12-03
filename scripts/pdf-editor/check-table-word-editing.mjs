import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PdfEngine } from '../../public/pdf-editor/pdf.js';
import { coreFonts, detectTables, matchingFont } from '../../public/pdf-editor/layout.js';
import { scanLines, withoutTableRules } from '../../public/pdf-editor/scan.js';

const root = new URL('../../public/pdf-editor/', import.meta.url);
const assets = await Promise.all(coreFonts.flatMap(font => ['Regular', 'Bold', 'Italic', 'BoldItalic']
  .map(weight => readFile(new URL(`fonts/${font.replaceAll(' ', '')}-${weight}.ttf`, root)))));
const engine = await PdfEngine.initialize(await readFile(new URL('vendor/pdfium.wasm', root)), assets);
engine.open(await readFile(new URL('demo.pdf', root)));
const view = (index = 0) => engine.render(index, 595, 842, true);
const edit = (index, object, word, text) => {
  const original = { color: object.color, size: object.verticalSize, bold: object.bold, italic: object.italic, font: matchingFont(object.fontName) };
  engine.writeWord(index, { ...word, ...original, indices: [object.index], text, id: crypto.randomUUID(),
    wordEdit: { ...word, original, background: '#ffffff' } });
  engine.open(engine.save());
};

const initial = view();
const [table] = detectTables(initial);
assert.ok(table && !table.id);
const source = initial.objects.find(object => table.indices.includes(object.index) && object.text?.startsWith('Айдентика'));
const word = engine.editableWord(0, source.x + source.w * .12, source.y + source.h * .55, source);
assert.equal(word.text, 'Айдентика');
const unaffected = initial.objects.filter(object => object.index !== source.index);
edit(0, source, word, 'Фирстиль');
const output = view();
assert.ok(output.objects.some(object => object.text?.trim() === 'Фирстиль'));
assert.ok(!output.objects.some(object => object.text?.includes('Айдентика')));
for (const neighbor of unaffected) {
  assert.ok(output.objects.some(object => object.kind === neighbor.kind && object.text?.trim() === neighbor.text?.trim()
    && object.x === neighbor.x && object.y === neighbor.y && object.w === neighbor.w && object.h === neighbor.h));
}
const colors = { color: [28, 31, 40, 255], font: 'Noto Sans', size: 12, bold: false, italic: false };
engine.writeBlock(0, { ...colors, id: 'check-words', x: 70, baseline: 755, width: 250, indices: [],
  lines: ['Prefix 4,8 Suffix'], text: 'Prefix 4,8 Suffix', lineHeight: 15, after: 755, delta: 0 });
const numericSource = view().objects.find(object => object.text?.trim() === 'Prefix 4,8 Suffix');
const findWord = (index, object, label) => Array.from({ length: 19 }, (_, i) =>
  engine.editableWord(index, object.x + object.w * (i + 1) / 20, object.y + object.h / 2, object)
).find(word => word?.text === label);
const numeric = findWord(0, numericSource, '4,8');
assert.equal(numeric.text, '4,8');
assert.deepEqual(numeric.before.map(word => word.text), ['Prefix']);
assert.deepEqual(numeric.after.map(word => word.text), ['Suffix']);
edit(0, numericSource, numeric, '5,25');
assert.ok(view().objects.some(object => object.text?.trim() === '5,25'));
assert.ok(view().objects.some(object => object.text?.trim() === 'Prefix'));
assert.ok(view().objects.some(object => object.text?.trim() === 'Suffix'));

const date = '26.11.2026';
let dateX = 70;
for (const char of date) {
  engine.writeBlock(0, { ...colors, id: crypto.randomUUID(), x: dateX, baseline: 790,
    width: 20, indices: [], lines: [char], text: char, lineHeight: 15, after: 790, delta: 0 });
  dateX += engine.fontMetrics(colors.font, false, false).advance(char) * colors.size;
}
engine.open(engine.save());
const splitDatePage = view();
const dateDigit = splitDatePage.objects.find(object => object.text === '6' && Math.abs(object.baseline * 842 - 790) < 1);
const wholeDate = engine.editableWord(0, dateDigit.x + dateDigit.w / 2, dateDigit.y + dateDigit.h / 2, dateDigit, null, splitDatePage.objects);
assert.equal(wholeDate?.text, date);
assert.equal(wholeDate.indices.length, date.length);
const dateStyle = { ...colors, font: matchingFont(dateDigit.fontName) };
const expanded = 'A much longer replacement';
engine.writeWord(0, { ...wholeDate, ...dateStyle, id: crypto.randomUUID(), x: 120, baseline: 810, lines: [expanded], text: expanded,
  wordEdit: { ...wholeDate, original: dateStyle, background: '#ffffff' } });
engine.open(engine.save());
const replacement = view().objects.find(object => object.text === expanded);
assert.ok(replacement && replacement.x * 595 > 118 && replacement.w * 595 > wholeDate.width * 2);
assert.ok(Math.abs(replacement.verticalSize - colors.size) < .1);

const raster = { width: 200, height: 70, pixels: new Uint8ClampedArray(200 * 70 * 4).fill(255) };
for (let y = 0; y < 70; y++) raster.pixels.fill(0, (200 * y + 100) * 4, (200 * y + 100) * 4 + 3);
const recognized = scanLines({ blocks: [{ paragraphs: [{ lines: [{ bbox: { x0: 78, y0: 25, x1: 120, y1: 43 }, words: [
  { text: '279', confidence: 99, bbox: { x0: 78, y0: 25, x1: 97, y1: 43 } },
  { text: '282', confidence: 99, bbox: { x0: 103, y0: 25, x1: 120, y1: 43 } },
] }] }] }] }, raster);
assert.deepEqual(recognized.lines.map(line => line.text), ['279', '282']);
const grid = {width: 200, height: 160, pixels: new Uint8ClampedArray(200 * 160 * 4).fill(255)};
const pixelAt = (x, y) => (y * grid.width + x) * 4;
const ink = (x, y) => grid.pixels.fill(0, pixelAt(x, y), pixelAt(x, y) + 3);
for (const y of [15, 70, 125]) for (let x = 10; x < 190; x++) ink(x, y);
for (const x of [10, 100, 189]) for (let y = 15; y <= 125; y++) ink(x, y);
ink(95, 73);
const cleaned = withoutTableRules(grid);
assert.equal(cleaned[pixelAt(100, 70)], 255);
assert.equal(cleaned[pixelAt(95, 73)], 0);
assert.equal(grid.pixels[pixelAt(100, 70)], 0);
assert.equal(withoutTableRules(raster), null);
engine.addScanLayer(2, [{ ...recognized.lines[0], text: '279 282' }]);
const scan = view(2).objects.find(object => object.blockSpec?.scanCover);
const scannedWord = findWord(2, scan, '279');
assert.equal(scannedWord.text, '279');
assert.equal(scannedWord.renderMode, 3);
edit(2, scan, scannedWord, '281');
assert.ok(view(2).objects.some(object => object.text?.trim() === '281'));
assert.ok(view(2).objects.some(object => object.text?.trim() === '282' && object.blockSpec?.scanCover));
assert.ok(!view(2).objects.some(object => object.text?.includes('279')));
engine.clear();
console.log('Native table geometry, individual word and decimal replacement, split dates, movement, natural text width, and raster table separators verified after PDF reopen.');
