import type {
  MatchAction,
  MatchState,
  PlayerId,
  ReleaseFormatId,
} from '../engine/types';
import {
  BOT_LAB_GENERATIONS,
  CHAMPION_GENOME,
  type BotLabGenerationMeta,
} from '../sim/bots';

export type MatchControllerMode = 'solo-bot' | 'online-1v1';
export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

/**
 * Active Bot Lab generational bot identifiers (excludes retired non-Bot-Lab heuristic/random bots).
 * Includes named checkpoints ('champion', 'guideline', 'baseline', plus 'hybrid' alias) and any
 * numbered generation ID ('gen-000', 'gen-001', 'gen-002', 'gen-006', 'gen-008', future 'gen-009', etc.).
 */
export type BotLabBrain = 'champion' | 'guideline' | 'hybrid' | 'baseline' | `gen-${string}`;

/**
 * Active Bot Lab generational bot identifier used across Solo vs Bot and Watch AI vs AI selectors.
 * Excludes retired legacy 'heuristic' and 'random' bots; `resolveBotLabBrain()` also normalizes
 * any stale runtime strings onto `DEFAULT_BOT_BRAIN` ('champion').
 */
export type SoloBotBrain = BotLabBrain;

export type BotBrainOption = BotLabGenerationMeta;

export const DEFAULT_BOT_BRAIN: BotLabBrain = 'champion';

/**
 * Canonical dropdown options for Solo vs Bot and AI vs AI generation pickers,
 * backed directly by Track 1's `BOT_LAB_GENERATIONS` registry (newest/champion first;
 * excludes old non-Bot-Lab 'heuristic' and 'random' bots).
 */
export const BOT_BRAIN_OPTIONS: ReadonlyArray<BotBrainOption> = BOT_LAB_GENERATIONS;

/**
 * Normalizes any bot identifier to an active Bot Lab generational brain,
 * retiring legacy 'heuristic' / 'random' values onto `DEFAULT_BOT_BRAIN` ('champion').
 */
export function resolveBotLabBrain(brain?: string | null): BotLabBrain {
  const normalized = (brain ?? '').trim().toLowerCase();
  if (normalized === 'champion' || normalized === CHAMPION_GENOME.id.toLowerCase()) {
    return 'champion';
  }
  switch (normalized) {
    case 'guideline':
    case 'hybrid':
    case 'ai':
    case 'gen-001':
    case 'gen-001-guideline':
      return 'guideline';
    case 'baseline':
    case 'gen-000':
    case 'gen-000-baseline':
      return 'baseline';
    default:
      if (/^gen-\d+/.test(normalized)) {
        return normalized as `gen-${string}`;
      }
      return DEFAULT_BOT_BRAIN;
  }
}

/**
 * Human-readable display label for a Bot Lab generation in match headers and AI-vs-AI views.
 */
export function formatBotBrainDisplayName(brain?: string | null): string {
  const resolved = resolveBotLabBrain(brain);
  const meta = BOT_BRAIN_OPTIONS.find((opt) => opt.id === resolved);
  if (resolved === 'champion') {
    const shortGen = meta?.shortLabel ?? `Gen-${String(CHAMPION_GENOME.generation).padStart(3, '0')}`;
    return `Champion Bot (${shortGen})`;
  }
  if (resolved === 'guideline' || resolved === 'hybrid') {
    return `Guideline Bot (${meta?.shortLabel ?? 'Gen-001'})`;
  }
  if (resolved === 'baseline') {
    return `Baseline Bot (${meta?.shortLabel ?? 'Gen-000'})`;
  }
  if (meta) {
    return `Bot Lab (${meta.shortLabel})`;
  }
  const genMatch = /^gen-(\d+)/.exec(resolved);
  if (genMatch) {
    return `Bot Lab (Gen-${genMatch[1].padStart(3, '0')})`;
  }
  return `Champion Bot (Gen-${String(CHAMPION_GENOME.generation).padStart(3, '0')})`;
}

export interface MatchController {
  state: MatchState;
  viewerSeat: PlayerId; // Always rendered at the bottom
  mode: MatchControllerMode;
  roomCode?: string;
  roomFormat?: ReleaseFormatId;
  roomInviteOnly?: boolean;
  connectionStatus?: ConnectionStatus;
  opponentConnected?: boolean;
  opponentPromptLabel?: string | null;
  playerNames?: Record<PlayerId, string>;
  holdPriority?: boolean;
  onSetHoldPriority?: (hold: boolean) => void;
  rematchVotes?: Record<PlayerId, boolean>;
  /** True when both P1 and P2 are controlled by Bot Lab bots (AI vs AI observation). */
  isBotVsBot?: boolean;
  /** Resolved Bot Lab generation identifiers per seat (for Solo opponent or AI vs AI). */
  botBrains?: Partial<Record<PlayerId, BotLabBrain>>;
  /** Playback controls for Solo vs. Bot and AI vs. AI local bot turns. */
  botPaused?: boolean;
  isBotPaused?: boolean;
  onToggleBotPause?: () => void;
  onStepBot?: () => void;
  botStepDelayMs?: number;
  botSpeedMs?: number;
  onSetBotStepDelayMs?: (ms: number) => void;
  onChangeBotSpeed?: (ms: number) => void;
  revealAllHands?: boolean;
  onToggleRevealAllHands?: () => void;
  dispatch: (action: MatchAction) => void;
  canUndo: boolean;
  onUndo?: () => void;
  onConcede?: () => void;
  onRematch?: () => void;
  onReturnToLobby?: () => void;
  onExitMatch?: () => void;
}
