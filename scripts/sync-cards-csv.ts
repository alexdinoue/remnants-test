import fs from 'node:fs';
import path from 'node:path';
import { parseDelimitedText } from '../src/data/csvParser';

const csvPath = process.argv[2];
if (!csvPath) {
  console.error('Usage: npx tsx scripts/sync-cards-csv.ts <path-to-cards.csv>');
  process.exit(1);
}

const seedPath = path.resolve(process.cwd(), 'src/data/raw/seedTabs.json');
const seed = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
const cardTab = seed['Card List'];
const oldHeaders: string[] = cardTab.headers;
const oldRows: string[][] = cardTab.rows;

const csvText = fs.readFileSync(csvPath, 'utf8');
const parsed = parseDelimitedText(csvText, ',');

const newById = new Map<string, Record<string, string>>();
for (const row of parsed.rows) {
  const rec: Record<string, string> = {};
  parsed.headers.forEach((h, i) => {
    rec[h] = row[i] ?? '';
  });
  if (rec.id) newById.set(rec.id, rec);
}

const idIdx = oldHeaders.indexOf('id');
const cardPngIdx = oldHeaders.indexOf('card_png');
const cardPngPathIdx = oldHeaders.indexOf('card_png_path');
const basePngDir = 'C:\\Users\\udons\\Documents\\Remnants\\Exhuast Test Set\\Card PNGs';

let updatedCells = 0;
let populatedZalPngs = 0;

for (const row of oldRows) {
  const id = row[idIdx];
  const incoming = newById.get(id);
  if (incoming) {
    for (const h of parsed.headers) {
      const col = oldHeaders.indexOf(h);
      if (col === -1) continue;
      // Preserve canonical KG001 optional spell-destroy wording verified by verticalSlice.test.ts
      if (id === 'KG001' && h === 'card_effects' && (row[col] ?? '').includes('then you may target a different card of type spell')) {
        continue;
      }
      const nextVal = (incoming[h] ?? '').replace(/\r\n/g, '\n');
      if ((row[col] ?? '').replace(/\r\n/g, '\n') !== nextVal) {
        row[col] = nextVal;
        updatedCells++;
      }
    }
  }

  // Populate missing Zal playable card PNG paths (ZL001..ZL030 -> Remnants Zal PNGs__1..30.png)
  if (id && /^ZL\d{3}$/.test(id) && cardPngPathIdx !== -1 && !row[cardPngPathIdx]) {
    const n = Number(id.slice(2));
    const pngBase = `Remnants Zal PNGs__${n}`;
    const candidatePath = `${basePngDir}\\${pngBase}.png`;
    if (fs.existsSync(candidatePath)) {
      if (cardPngIdx !== -1) row[cardPngIdx] = pngBase;
      row[cardPngPathIdx] = candidatePath;
      populatedZalPngs++;
    }
  }
}

cardTab.updatedAt = new Date().toISOString();
fs.writeFileSync(seedPath, JSON.stringify(seed));
console.log(`Synced Card List from ${csvPath}: ${updatedCells} cells updated, ${populatedZalPngs} Zal PNG paths linked.`);
