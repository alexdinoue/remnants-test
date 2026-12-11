import type { MatchAction, MatchState, PlayerId } from '../engine/types';

export type MatchControllerMode = 'solo-bot' | 'online-1v1';
export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';

/**
 * Active Bot Lab generational bot identifiers (excludes retired non-Bot-Lab heuristic/random bots).
 * Includes named checkpoints ('champion', 'guideline', 'baseline', plus 'hybrid' alias) and any
 * numbered generation ID ('gen-000', 'gen-001', 'gen-008', future 'gen-009', etc.).
 */
export type BotLabBrain = 'champion' | 'guideline' | 'hybrid' | 'baseline' | `gen-${string}`;

/**
 * Transitional alias kept compatible with untouched Track 4 UI imports until PlayLobby switches
 * to `BotLabBrain` / `BOT_BRAIN_OPTIONS`. `resolveBotLabBrain()` normalizes any legacy
 * 'heuristic' | 'random' value to `DEFAULT_BOT_BRAIN` ('champion') so retired bots never run.
 */
export type SoloBotBrain = BotLabBrain | 'heuristic' | 'random';

export interface BotBrainOption {
  id: BotLabBrain;
  generation: number;
  shortLabel: string;
  label: string;
  tagline: string;
}

export const DEFAULT_BOT_BRAIN: BotLabBrain = 'champion';

/**
 * Canonical dropdown options for Solo vs Bot and AI vs AI generation pickers.
 * Excludes old non-Bot-Lab bots ('heuristic' and 'random').
 */
export const BOT_BRAIN_OPTIONS: ReadonlyArray<BotBrainOption> = [
  {
    id: 'champion',
    generation: 8,
    shortLabel: 'Gen-008',
    label: 'Champion (Gen-008)',
    tagline: 'Latest promoted Bot Lab champion genome.',
  },
  {
    id: 'guideline',
    generation: 1,
    shortLabel: 'Gen-001',
    label: 'Guideline (Gen-001)',
    tagline: 'Designer-coached Hybrid guideline genome.',
  },
  {
    id: 'baseline',
    generation: 0,
    shortLabel: 'Gen-000',
    label: 'Baseline (Gen-000)',
    tagline: 'Phase 1 Hybrid baseline genome before evolution.',
  },
];

/**
 * Normalizes any bot identifier to an active Bot Lab generational brain,
 * retiring legacy 'heuristic' / 'random' values onto `DEFAULT_BOT_BRAIN` ('champion').
 */
export function resolveBotLabBrain(brain?: string | null): BotLabBrain {
  const normalized = (brain ?? '').trim().toLowerCase();
  switch (normalized) {
    case 'champion':
    case 'gen-008':
      return 'champion';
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
  switch (resolved) {
    case 'champion':
      return 'Champion Bot (Gen-008)';
    case 'guideline':
    case 'hybrid':
      return 'Guideline Bot (Gen-001)';
    case 'baseline':
      return 'Baseline Bot (Gen-000)';
    default: {
      const genMatch = /^gen-(\d+)/.exec(resolved);
      if (genMatch) {
        return `Bot Lab (Gen-${genMatch[1].padStart(3, '0')})`;
      }
      return 'Champion Bot (Gen-008)';
    }
  }
}

export interface MatchController {
  state: MatchState;
  viewerSeat: PlayerId; // Always rendered at the bottom
  mode: MatchControllerMode;
  roomCode?: string;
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
  /** Playback controls for AI vs AI / local bot observation. */
  botPaused?: boolean;
  onToggleBotPause?: () => void;
  onStepBot?: () => void;
  botStepDelayMs?: number;
  onSetBotStepDelayMs?: (ms: number) => void;
  revealAllHands?: boolean;
  onToggleRevealAllHands?: () => void;
  dispatch: (action: MatchAction) => void;
  canUndo: boolean;
  onUndo?: () => void;
  onConcede?: () => void;
  onRematch?: () => void;
  onExitMatch?: () => void;
}
