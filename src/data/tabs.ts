import {
  normalizeCardList,
  parseDelimitedText,
  type CardNormalizationDiagnostic,
  type Delimiter,
} from './csvParser';
import { CARD_LIST_SEED_CSV } from './raw/cardListCsv';
import { WELCOME_TAB_CSV } from './raw/welcomeCsv';
import type { CardDefinition } from '../engine/types';

export const CANONICAL_TAB_NAMES = [
  'Welcome to Remnants',
  'Game Always General Rules',
  'General Game Order',
  'General Turn Order',
  'Battle Order',
  'Reply and SPD',
  'Deck Rules',
  'Core Concepts',
  'Invasion Mode',
  'General Keywords',
  'Faction Keywords',
  'Faction Rules',
  'Loyalty',
  'Card List',
  'Faction Briefs',
  'Faction Systems',
  'Clarifications',
  'Over the Table',
  'Style Standards',
] as const;

export type RemnantsTabName = (typeof CANONICAL_TAB_NAMES)[number];

export interface TabDatasetEntry {
  name: RemnantsTabName;
  status: 'loaded' | 'awaiting';
  source: 'seed' | 'imported' | 'derived' | null;
  delimiter: Delimiter | null;
  headers: string[];
  rows: string[][];
  updatedAt: string | null;
}

export interface RemnantsDataset {
  schemaVersion: number;
  projectName: 'Remnants';
  tabs: Record<RemnantsTabName, TabDatasetEntry>;
  cards: CardDefinition[];
  playableCards: CardDefinition[];
  rulesCards: CardDefinition[];
  backCards: CardDefinition[];
  cardDiagnostics: CardNormalizationDiagnostic[];
  cardColumnMap: Record<string, string | null>;
}

export interface WelcomeOverviewContent {
  subtitle: string;
  introParagraphs: string[];
  pillars: Array<{ title: string; points: string[] }>;
  factionBriefs: Array<{ name: string; subtitle: string; description: string }>;
  whyPlayPoints: Array<{ title: string; description: string }>;
}

export function createSeedDataset(): RemnantsDataset {
  const tabs = {} as Record<RemnantsTabName, TabDatasetEntry>;
  const nowIso = '2026-12-04T00:00:00.000Z';

  for (const name of CANONICAL_TAB_NAMES) {
    tabs[name] = {
      name,
      status: 'awaiting',
      source: null,
      delimiter: null,
      headers: [],
      rows: [],
      updatedAt: null,
    };
  }

  // 1. Load attached Welcome to Remnants tab
  const parsedWelcome = parseDelimitedText(WELCOME_TAB_CSV, ',');
  tabs['Welcome to Remnants'] = {
    name: 'Welcome to Remnants',
    status: 'loaded',
    source: 'seed',
    delimiter: parsedWelcome.delimiter,
    headers: parsedWelcome.headers,
    rows: parsedWelcome.rows,
    updatedAt: nowIso,
  };

  // 2. Load user-supplied full Card List tab
  const parsedCards = parseDelimitedText(CARD_LIST_SEED_CSV, ',');
  tabs['Card List'] = {
    name: 'Card List',
    status: 'loaded',
    source: 'seed',
    delimiter: parsedCards.delimiter,
    headers: parsedCards.headers,
    rows: parsedCards.rows,
    updatedAt: nowIso,
  };

  const normalized = normalizeCardList(parsedCards.headers, parsedCards.rows, 'seed');

  // 3. Derive Faction Rules & Faction Keywords tabs automatically from the Rules rows embedded in Card List!
  const ruleRows = normalized.rulesCards
    .filter((c) => c.name.toLowerCase().includes('rules'))
    .map((c) => [c.id, c.faction, c.name, c.effects]);

  if (ruleRows.length > 0) {
    tabs['Faction Rules'] = {
      name: 'Faction Rules',
      status: 'loaded',
      source: 'derived',
      delimiter: ',',
      headers: ['id', 'faction', 'name', 'rules_text'],
      rows: ruleRows,
      updatedAt: nowIso,
    };
  }

  const keywordRows = normalized.rulesCards
    .filter((c) => c.name.toLowerCase().includes('keywords'))
    .map((c) => [c.id, c.faction, c.name, c.effects]);

  if (keywordRows.length > 0) {
    tabs['Faction Keywords'] = {
      name: 'Faction Keywords',
      status: 'loaded',
      source: 'derived',
      delimiter: ',',
      headers: ['id', 'faction', 'name', 'keywords_text'],
      rows: keywordRows,
      updatedAt: nowIso,
    };
  }

  return {
    schemaVersion: 1,
    projectName: 'Remnants',
    tabs,
    cards: normalized.cards,
    playableCards: normalized.playableCards,
    rulesCards: normalized.rulesCards,
    backCards: normalized.backCards,
    cardDiagnostics: normalized.diagnostics,
    cardColumnMap: normalized.mappedColumns,
  };
}

export function importTabIntoDataset(
  dataset: RemnantsDataset,
  tabName: RemnantsTabName,
  rawText: string,
  forcedDelimiter?: Delimiter
): { dataset: RemnantsDataset; parsedRowCount: number; error: string | null } {
  const parsed = parseDelimitedText(rawText, forcedDelimiter);
  if (parsed.headers.length === 0 && parsed.rows.length === 0) {
    return { dataset, parsedRowCount: 0, error: 'Input is empty. Paste or upload CSV/TSV rows.' };
  }

  const nowIso = new Date().toISOString();
  const nextTabs: Record<RemnantsTabName, TabDatasetEntry> = {
    ...dataset.tabs,
    [tabName]: {
      name: tabName,
      status: 'loaded',
      source: 'imported',
      delimiter: parsed.delimiter,
      headers: parsed.headers,
      rows: parsed.rows,
      updatedAt: nowIso,
    },
  };

  let nextDataset: RemnantsDataset = {
    ...dataset,
    tabs: nextTabs,
  };

  if (tabName === 'Card List') {
    const normalized = normalizeCardList(parsed.headers, parsed.rows, 'imported');
    nextDataset = {
      ...nextDataset,
      cards: normalized.cards,
      playableCards: normalized.playableCards,
      rulesCards: normalized.rulesCards,
      backCards: normalized.backCards,
      cardDiagnostics: normalized.diagnostics,
      cardColumnMap: normalized.mappedColumns,
    };
  }

  return {
    dataset: nextDataset,
    parsedRowCount: parsed.rows.length,
    error: null,
  };
}

export function serializeDatasetToRepoJson(dataset: RemnantsDataset): string {
  return JSON.stringify(dataset, null, 2);
}

export function deserializeDatasetFromRepoJson(
  jsonText: string
): { dataset: RemnantsDataset | null; error: string | null } {
  try {
    const parsed = JSON.parse(jsonText) as Partial<RemnantsDataset>;
    if (!parsed || parsed.projectName !== 'Remnants' || !parsed.tabs) {
      return {
        dataset: null,
        error: 'Invalid Remnants JSON bundle (expected projectName: "Remnants" and tabs map).',
      };
    }

    const base = createSeedDataset();
    for (const tabName of CANONICAL_TAB_NAMES) {
      const incoming = parsed.tabs[tabName];
      if (incoming && incoming.status === 'loaded' && Array.isArray(incoming.headers)) {
        base.tabs[tabName] = incoming;
      }
    }

    const cardTab = base.tabs['Card List'];
    const normalized = normalizeCardList(
      cardTab.headers,
      cardTab.rows,
      cardTab.source === 'imported' ? 'imported' : 'seed'
    );

    return {
      dataset: {
        ...base,
        cards: normalized.cards,
        playableCards: normalized.playableCards,
        rulesCards: normalized.rulesCards,
        backCards: normalized.backCards,
        cardDiagnostics: normalized.diagnostics,
        cardColumnMap: normalized.mappedColumns,
      },
      error: null,
    };
  } catch (err) {
    return {
      dataset: null,
      error: err instanceof Error ? `JSON parse failed: ${err.message}` : 'Invalid JSON file.',
    };
  }
}

export function extractWelcomeOverview(dataset: RemnantsDataset): WelcomeOverviewContent {
  const tab = dataset.tabs['Welcome to Remnants'];
  const rows = tab?.rows ?? [];

  const colA = (r: string[]) => (r[0] ?? '').trim();
  const colB = (r: string[]) => (r[1] ?? '').trim();

  let subtitle = 'A highly asymmetrical dueling card game with unique factions.';
  let subtitleSet = false;
  const introParagraphs: string[] = [];
  const pillars: Array<{ title: string; points: string[] }> = [];
  const factionBriefs: Array<{ name: string; subtitle: string; description: string }> = [];
  const whyPlayPoints: Array<{ title: string; description: string }> = [];

  type Section = 'intro' | 'unique' | 'factions' | 'why';
  let section: Section = 'intro';
  let currentPillar: { title: string; points: string[] } | null = null;

  for (const row of rows) {
    const a = colA(row);
    const b = colB(row);

    if (/^What Makes Remnants Unique/i.test(a)) {
      section = 'unique';
      continue;
    }
    if (/^The Seven Factions/i.test(a)) {
      section = 'factions';
      currentPillar = null;
      continue;
    }
    if (/^Why You Should Play/i.test(a)) {
      section = 'why';
      continue;
    }

    if (section === 'intro' && b) {
      if (!subtitleSet) {
        subtitle = b;
        subtitleSet = true;
      } else {
        introParagraphs.push(b);
      }
      continue;
    }

    if (section === 'unique') {
      const headingCandidate = /^[123]\.\s/.test(a) ? a : /^[123]\.\s/.test(b) ? b : null;
      if (headingCandidate) {
        currentPillar = { title: headingCandidate, points: [] };
        pillars.push(currentPillar);
        continue;
      }
      if (b && currentPillar) {
        currentPillar.points.push(b);
      }
      continue;
    }

    if (section === 'factions' && b) {
      if (/^When you sit down to play/i.test(b)) continue;
      const match = /^([^(]+)\(([^):]+)\)?:\s*(.+)$/.exec(b);
      if (match) {
        factionBriefs.push({
          name: match[1].trim(),
          subtitle: match[2].trim(),
          description: match[3].trim(),
        });
      } else {
        const colonIdx = b.indexOf(':');
        if (colonIdx > 0) {
          factionBriefs.push({
            name: b.slice(0, colonIdx).trim(),
            subtitle: '',
            description: b.slice(colonIdx + 1).trim(),
          });
        }
      }
      continue;
    }

    if (section === 'why' && b) {
      const colonIdx = b.indexOf(':');
      if (colonIdx > 0 && colonIdx < 45) {
        whyPlayPoints.push({
          title: b.slice(0, colonIdx).trim(),
          description: b.slice(colonIdx + 1).trim(),
        });
      }
    }
  }

  return {
    subtitle,
    introParagraphs,
    pillars,
    factionBriefs,
    whyPlayPoints,
  };
}
