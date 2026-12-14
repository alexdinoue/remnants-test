import { useCallback, useEffect, useRef, useState } from 'react';

const SFX_MUTED_STORAGE_KEY = 'remnants:match-sfx-muted';

export function loadMatchSfxMuted(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(SFX_MUTED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveMatchSfxMuted(muted: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SFX_MUTED_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    // Ignore restricted storage contexts
  }
}

let sharedAudioCtx: AudioContext | null = null;

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!sharedAudioCtx) {
    try {
      sharedAudioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  if (sharedAudioCtx.state === 'suspended') {
    void sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function playPriorityAlertChime(kind: 'turn' | 'reply' | 'prompt'): void {
  const ctx = getSharedAudioContext();
  if (!ctx) return;

  try {
    const now = ctx.currentTime;
    const notes =
      kind === 'reply'
        ? [523.25, 659.25] // C5 -> E5 crisp alert
        : kind === 'prompt'
          ? [440, 587.33] // A4 -> D5 target chime
          : [392, 587.33]; // G4 -> D5 warm turn chord

    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = kind === 'reply' ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.085);

      const start = now + idx * 0.085;
      const dur = 0.22;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.055, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + dur);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + dur + 0.02);
    });
  } catch {
    // Ignore browser autoplay / AudioContext blocks silently
  }
}

export interface UseMatchPriorityAlertsOptions {
  enabled: boolean;
  isViewerTurn: boolean;
  isViewerReplyWindow: boolean;
  isViewerPrompt: boolean;
  isViewerMulligan: boolean;
  isViewerGsUse: boolean;
  turnNumber: number;
}

export function useMatchPriorityAlerts({
  enabled,
  isViewerTurn,
  isViewerReplyWindow,
  isViewerPrompt,
  isViewerMulligan,
  isViewerGsUse,
  turnNumber,
}: UseMatchPriorityAlertsOptions) {
  const [sfxMuted, setSfxMuted] = useState<boolean>(() => loadMatchSfxMuted());
  const [priorityFlashKind, setPriorityFlashKind] = useState<'turn' | 'reply' | null>(null);

  const toggleSfxMuted = useCallback(() => {
    setSfxMuted((prev) => {
      const next = !prev;
      saveMatchSfxMuted(next);
      return next;
    });
  }, []);

  const prevFlagsRef = useRef<{
    turnKey: string | null;
    reply: boolean;
    prompt: boolean;
  }>({
    turnKey: null,
    reply: false,
    prompt: false,
  });

  useEffect(() => {
    if (!enabled) {
      prevFlagsRef.current = { turnKey: null, reply: false, prompt: false };
      return;
    }

    const currentTurnKey = isViewerTurn ? `T${turnNumber}` : null;
    const prev = prevFlagsRef.current;

    let flash: 'turn' | 'reply' | null = null;
    if (isViewerReplyWindow && !prev.reply) {
      flash = 'reply';
      if (!sfxMuted) playPriorityAlertChime('reply');
    } else if (isViewerPrompt && !prev.prompt && !isViewerTurn) {
      flash = 'reply';
      if (!sfxMuted) playPriorityAlertChime('prompt');
    } else if (currentTurnKey !== null && currentTurnKey !== prev.turnKey) {
      flash = 'turn';
      if (!sfxMuted) playPriorityAlertChime('turn');
    }

    prevFlagsRef.current = {
      turnKey: currentTurnKey,
      reply: isViewerReplyWindow,
      prompt: isViewerPrompt,
    };

    if (flash) {
      setPriorityFlashKind(flash);
      const timer = window.setTimeout(() => setPriorityFlashKind(null), 900);
      return () => window.clearTimeout(timer);
    }
  }, [
    enabled,
    isViewerTurn,
    isViewerReplyWindow,
    isViewerPrompt,
    turnNumber,
    sfxMuted,
  ]);

  // Dynamic browser tab title badge so tabbed-out Online 1v1 players never miss priority
  useEffect(() => {
    if (typeof document === 'undefined' || !enabled) return;
    const baseTitle = 'Remnants TCG';
    if (isViewerReplyWindow) {
      document.title = `⚡ Reply! — ${baseTitle}`;
    } else if (isViewerPrompt) {
      document.title = `🎯 Choose Target — ${baseTitle}`;
    } else if (isViewerMulligan) {
      document.title = `🃏 Mulligan — ${baseTitle}`;
    } else if (isViewerGsUse) {
      document.title = `● GS Window — ${baseTitle}`;
    } else if (isViewerTurn) {
      document.title = `● Your Turn (T${turnNumber}) — ${baseTitle}`;
    } else {
      document.title = baseTitle;
    }
    return () => {
      document.title = baseTitle;
    };
  }, [
    enabled,
    isViewerTurn,
    isViewerReplyWindow,
    isViewerPrompt,
    isViewerMulligan,
    isViewerGsUse,
    turnNumber,
  ]);

  return {
    sfxMuted,
    toggleSfxMuted,
    priorityFlashKind,
  };
}
