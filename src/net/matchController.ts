import type { MatchAction, MatchState, PlayerId } from '../engine/types';

export type MatchControllerMode = 'solo-bot' | 'online-1v1';
export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
export type SoloBotBrain = 'heuristic' | 'hybrid' | 'random';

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
  dispatch: (action: MatchAction) => void;
  canUndo: boolean;
  onUndo?: () => void;
  onConcede?: () => void;
  onRematch?: () => void;
  onExitMatch?: () => void;
}
