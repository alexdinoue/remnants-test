import type { CardDefinition, CardLayout, CardRegion, FactionId } from '../engine/types';

export type Delimiter = ',' | '\t' | ';';

export interface ParsedTable {
  delimiter: Delimiter;
  headers: string[];
  rows: string[][];
  rowCount: number;
  columnCount: number;
}

export interface CardNormalizationDiagnostic {
  rowIndex: number;
  cardId: string;
  severity: 'warning' | 'error';
  message: string;
}

export interface NormalizedCardListResult {
  cards: CardDefinition[];
  playableCards: CardDefinition[];
  rulesCards: CardDefinition[];
  backCards: CardDefinition[];
  diagnostics: CardNormalizationDiagnostic[];
  mappedColumns: Record<string, string | null>;
}

const VALID_FACTIONS: Record<string, FactionId> = {
  kingdom: 'Kingdom',
  sorcerers: 'Sorcerers',
  machines: 'Machines',
  reanimators: 'Reanimators',
  arena: 'Arena',
  'gene hunters': 'Gene Hunters',
  chronites: 'Chronites',
  zal: 'Zal',
};

const VALID_REGIONS: Record<string, CardRegion> = {
  front: 'Front',
  back: 'Back',
  any: 'Any',
  past: 'Past',
  future: 'Future',
};

const VALID_LAYOUTS: Record<string, CardLayout> = {
  text: 'Text',
  textless: 'Textless',
  rules: 'Rules',
  back: 'Back',
  'back stats': 'Back Stats',
  'back text': 'Back Text',
};

export function detectDelimiter(text: string): Delimiter {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? '';
  let inQuotes = false;
  const counts: Record<Delimiter, number> = { ',': 0, '\t': 0, ';': 0 };

  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes && (ch === ',' || ch === '\t' || ch === ';')) {
      counts[ch]++;
    }
  }

  if (counts['\t'] > counts[','] && counts['\t'] >= counts[';']) return '\t';
  if (counts[';'] > counts[','] && counts[';'] > counts['\t']) return ';';
  return ',';
}

/**
 * Pure RFC-4180 compliant parser supporting quoted multiline cells and escaped double-quotes ("").
 */
export function parseDelimitedText(raw: string, forcedDelimiter?: Delimiter): ParsedTable {
  const normalized = raw.replace(/^\uFEFF/, '');
  if (!normalized.trim()) {
    return { delimiter: forcedDelimiter ?? ',', headers: [], rows: [], rowCount: 0, columnCount: 0 };
  }

  const delimiter = forcedDelimiter ?? detectDelimiter(normalized);
  const allRows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    const next = normalized[i + 1];

    if (inQuotes) {
      if (ch === '"') {
        if (next === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField);
      currentField = '';
    } else if (ch === '\r') {
      if (next === '\n') i++;
      currentRow.push(currentField);
      allRows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField);
      allRows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    allRows.push(currentRow);
  }

  // Drop trailing completely empty rows
  while (allRows.length > 0 && allRows[allRows.length - 1].every((cell) => cell.trim() === '')) {
    allRows.pop();
  }

  const headers = (allRows[0] ?? []).map((h) => h.trim());
  const rows = allRows.slice(1);
  const columnCount = Math.max(headers.length, ...rows.map((r) => r.length), 0);

  return {
    delimiter,
    headers,
    rows,
    rowCount: rows.length,
    columnCount,
  };
}

function findColumnIndex(headers: string[], aliases: string[]): { index: number; header: string | null } {
  const lowered = headers.map((h) => h.trim().toLowerCase());
  for (const alias of aliases) {
    const idx = lowered.indexOf(alias.toLowerCase());
    if (idx !== -1) {
      return { index: idx, header: headers[idx] };
    }
  }
  return { index: -1, header: null };
}

function parseOptionalInt(raw: string | undefined): { value: number | null; invalid: boolean } {
  const trimmed = (raw ?? '').trim();
  if (trimmed === '' || trimmed === '-' || trimmed.toLowerCase() === 'n/a') {
    return { value: null, invalid: false };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num) || !Number.isInteger(num)) {
    return { value: null, invalid: true };
  }
  return { value: num, invalid: false };
}

export function normalizeCardList(
  headers: string[],
  rows: string[][],
  source: 'seed' | 'imported' = 'imported'
): NormalizedCardListResult {
  const colNum = findColumnIndex(headers, ['num', '#', 'number']);
  const colId = findColumnIndex(headers, ['id', 'card_id', 'code']);
  const colLinked = findColumnIndex(headers, ['linked_card_id', 'linked_id', 'reverse_id', 'flip_id']);
  const colLayout = findColumnIndex(headers, ['card_layout', 'layout']);
  const colName = findColumnIndex(headers, ['name', 'card_name', 'card']);
  const colFaction = findColumnIndex(headers, ['faction', 'allegiance']);
  const colRegion = findColumnIndex(headers, ['region', 'row', 'zone', 'slot']);
  const colType = findColumnIndex(headers, ['type', 'card_type']);
  const colLoyalty = findColumnIndex(headers, ['loyalty_level', 'lr', 'loyalty', 'loyalty_restriction']);
  const colCost = findColumnIndex(headers, ['cost']);
  const colAtk = findColumnIndex(headers, ['atk', 'attack']);
  const colHp = findColumnIndex(headers, ['hp', 'health']);
  const colSpd = findColumnIndex(headers, ['spd', 'speed']);
  const colDur = findColumnIndex(headers, ['dur', 'duration']);
  const colEffects = findColumnIndex(headers, ['card_effects', 'effects', 'text', 'rules_text', 'effect']);

  const mappedColumns: Record<string, string | null> = {
    num: colNum.header,
    id: colId.header,
    linkedCardId: colLinked.header,
    layout: colLayout.header,
    name: colName.header,
    faction: colFaction.header,
    region: colRegion.header,
    type: colType.header,
    loyaltyLevel: colLoyalty.header,
    cost: colCost.header,
    atk: colAtk.header,
    hp: colHp.header,
    spd: colSpd.header,
    dur: colDur.header,
    effects: colEffects.header,
  };

  const diagnostics: CardNormalizationDiagnostic[] = [];
  const cards: CardDefinition[] = [];

  rows.forEach((row, idx) => {
    if (row.every((c) => c.trim() === '')) return;
    const get = (col: { index: number }) => (col.index >= 0 ? (row[col.index] ?? '').trim() : '');

    const rawId = get(colId) || `ROW-${idx + 2}`;
    const rawFaction = get(colFaction);
    const faction = VALID_FACTIONS[rawFaction.toLowerCase()];

    if (!faction) {
      diagnostics.push({
        rowIndex: idx + 2,
        cardId: rawId,
        severity: 'error',
        message: `Unrecognized faction "${rawFaction || '(blank)'}".`,
      });
      return;
    }

    const rawLayout = get(colLayout);
    const layout: CardLayout = VALID_LAYOUTS[rawLayout.toLowerCase()] ?? (rawLayout ? 'Other' : 'Text');

    const rawRegion = get(colRegion);
    const region: CardRegion = VALID_REGIONS[rawRegion.toLowerCase()] ?? 'None';

    const loyaltyParsed = parseOptionalInt(get(colLoyalty));
    const atkParsed = parseOptionalInt(get(colAtk));
    const hpParsed = parseOptionalInt(get(colHp));
    const spdParsed = parseOptionalInt(get(colSpd));
    const durParsed = parseOptionalInt(get(colDur));

    if (loyaltyParsed.invalid) {
      diagnostics.push({
        rowIndex: idx + 2,
        cardId: rawId,
        severity: 'warning',
        message: `Non-integer loyalty_level "${get(colLoyalty)}".`,
      });
    }
    if (atkParsed.invalid || hpParsed.invalid || spdParsed.invalid || durParsed.invalid) {
      diagnostics.push({
        rowIndex: idx + 2,
        cardId: rawId,
        severity: 'warning',
        message: `Non-numeric combat/timing stat detected on ${rawId}.`,
      });
    }

    const name = get(colName);
    if (!name && (layout === 'Text' || layout === 'Textless')) {
      diagnostics.push({
        rowIndex: idx + 2,
        cardId: rawId,
        severity: 'warning',
        message: `Playable card ${rawId} is missing a name.`,
      });
    }

    const linkedCardId = get(colLinked) || null;

    cards.push({
      num: get(colNum),
      id: rawId,
      linkedCardId,
      layout,
      name: name || (layout.startsWith('Back') ? `${faction} Card Back` : rawId),
      faction,
      region,
      type: get(colType) || (layout === 'Rules' ? 'Rules' : layout.startsWith('Back') ? 'Card Back' : 'Card'),
      loyaltyLevel: loyaltyParsed.value,
      cost: get(colCost),
      atk: atkParsed.value,
      hp: hpParsed.value,
      spd: spdParsed.value,
      dur: durParsed.value,
      effects: get(colEffects),
      source,
    });
  });

  // Verify Chronites linked_card_id integrity
  const idSet = new Set(cards.map((c) => c.id));
  for (const card of cards) {
    if (card.linkedCardId && !idSet.has(card.linkedCardId)) {
      diagnostics.push({
        rowIndex: 0,
        cardId: card.id,
        severity: 'warning',
        message: `Linked card "${card.linkedCardId}" referenced by ${card.name} (${card.id}) was not found.`,
      });
    }
  }

  return {
    cards,
    playableCards: cards.filter((c) => c.layout === 'Text' || c.layout === 'Textless'),
    rulesCards: cards.filter((c) => c.layout === 'Rules'),
    backCards: cards.filter((c) => c.layout === 'Back' || c.layout === 'Back Stats' || c.layout === 'Back Text'),
    diagnostics,
    mappedColumns,
  };
}
