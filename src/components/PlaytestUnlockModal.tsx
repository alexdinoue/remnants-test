import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, KeyRound, Lock, ShieldCheck, Sparkles, Unlock, X } from 'lucide-react';
import { PUBLIC_BETA_FORMAT, RELEASE_FORMATS } from '../engine/decks';
import type { ReleaseFormatId } from '../engine/types';
import { saveHostPlaytestKey } from '../net/playtestPreferences';
import { verifyHostPlaytestKey } from '../net/useOnlineRoomController';

interface PlaytestUnlockModalProps {
  open: boolean;
  onClose: () => void;
  activeFormat: ReleaseFormatId;
  playtestUnlocked: boolean;
  devToolsVisible: boolean;
  onSelectFormat: (format: ReleaseFormatId) => void;
  onUnlockedSuccess: () => void;
  onRelockVault: () => void;
}

export function PlaytestUnlockModal({
  open,
  onClose,
  activeFormat,
  playtestUnlocked,
  devToolsVisible,
  onSelectFormat,
  onUnlockedSuccess,
  onRelockVault,
}: PlaytestUnlockModalProps) {
  const [passcode, setPasscode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [verifiedFlash, setVerifiedFlash] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const hasVaultAccess = playtestUnlocked || devToolsVisible;

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setVerifiedFlash(false);
    if (!hasVaultAccess) {
      const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
      return () => window.clearTimeout(timer);
    }
  }, [open, hasVaultAccess]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const handleVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passcode.trim() || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    const res = await verifyHostPlaytestKey(passcode.trim());
    setSubmitting(false);
    if (!res.ok) {
      setErrorMsg(res.message ?? 'Invalid playtest passcode.');
      return;
    }
    setPasscode('');
    setVerifiedFlash(true);
    onUnlockedSuccess();
  };

  const wave1Spec = RELEASE_FORMATS[PUBLIC_BETA_FORMAT];
  const fullSpec = RELEASE_FORMATS.full;

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Release Format & Extended Beta Vault"
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-xl border border-[#475569] bg-[#0F172A] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center justify-between gap-3 border-b border-[#334155] bg-[#1E293B] px-5 py-3.5">
          <div className="flex items-center gap-2">
            {hasVaultAccess ? (
              <Unlock className="h-4 w-4 text-[#4ADE80]" aria-hidden="true" />
            ) : (
              <KeyRound className="h-4 w-4 text-[#D97706]" aria-hidden="true" />
            )}
            <h2 className="text-sm font-bold text-[#F8FAFC]">
              {hasVaultAccess ? 'Active Card Pool & Playtest Format' : 'Release Format & Playtest Access'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="rounded-md border border-[#334155] bg-[#0F172A] p-1.5 text-[#94A3B8] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Format Ring Cards */}
          <div className="space-y-2.5">
            {/* Ring 1: Public Wave 1 Launch Format */}
            <button
              type="button"
              onClick={() => onSelectFormat('wave1')}
              aria-pressed={activeFormat === 'wave1'}
              className={`w-full rounded-lg border p-3.5 text-left transition-colors cursor-pointer space-y-1 ${
                activeFormat === 'wave1'
                  ? 'border-[#38BDF8] bg-[#0C4A6E]/35 ring-1 ring-[#38BDF8]/40'
                  : 'border-[#334155] bg-[#1E293B]/80 hover:border-[#475569]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#F8FAFC]">{wave1Spec.label}</span>
                <span className="inline-flex items-center gap-1 rounded-full border border-[#38BDF8]/50 bg-[#0C4A6E]/50 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#BAE6FD] shrink-0">
                  {activeFormat === 'wave1' && <Check className="h-3 w-3" aria-hidden="true" />}
                  <span>Public Beta</span>
                </span>
              </div>
              <p className="text-xs text-[#94A3B8]">{wave1Spec.subtitle}</p>
            </button>

            {/* Ring 2: Extended Beta Vault (All 8 Factions / 270 Cards) */}
            <button
              type="button"
              disabled={!hasVaultAccess}
              onClick={() => {
                if (hasVaultAccess) onSelectFormat('full');
              }}
              aria-pressed={activeFormat === 'full'}
              className={`w-full rounded-lg border p-3.5 text-left transition-colors space-y-1 ${
                !hasVaultAccess
                  ? 'border-[#334155]/70 bg-[#1E293B]/40 opacity-75 cursor-not-allowed'
                  : activeFormat === 'full'
                    ? 'border-[#A78BFA] bg-[#2E1065]/40 ring-1 ring-[#A78BFA]/45 cursor-pointer'
                    : 'border-[#334155] bg-[#1E293B]/80 hover:border-[#64748B] cursor-pointer'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#F8FAFC]">{fullSpec.label}</span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold shrink-0 ${
                    hasVaultAccess
                      ? 'border-[#A78BFA]/60 bg-[#3B0764]/60 text-[#E9D5FF]'
                      : 'border-[#475569] bg-[#0F172A] text-[#94A3B8]'
                  }`}
                >
                  {hasVaultAccess ? (
                    activeFormat === 'full' ? (
                      <Check className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <Sparkles className="h-3 w-3" aria-hidden="true" />
                    )
                  ) : (
                    <Lock className="h-3 w-3" aria-hidden="true" />
                  )}
                  <span>{hasVaultAccess ? 'Unlocked' : 'Invite Only'}</span>
                </span>
              </div>
              <p className="text-xs text-[#94A3B8]">{fullSpec.subtitle}</p>
            </button>
          </div>

          {verifiedFlash && (
            <div className="flex items-center gap-2 rounded-md border border-[#16A34A]/60 bg-[#14532D]/35 px-3 py-2 text-xs text-[#86EFAC]">
              <ShieldCheck className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>
                Extended Beta Vault unlocked! All 8 factions, 82 playtest decks, and private
                invite-only 1v1 rooms are now enabled.
              </span>
            </div>
          )}

          {/* Host Passcode Form (shown when locked OR if user wants to save/refresh production host key) */}
          {!playtestUnlocked ? (
            <form
              onSubmit={(e) => void handleVerify(e)}
              className="rounded-lg border border-[#334155] bg-[#1E293B]/70 p-3.5 space-y-2.5"
            >
              <div className="space-y-0.5">
                <label
                  htmlFor="playtest-vault-passcode"
                  className="block text-xs font-semibold text-[#F8FAFC]"
                >
                  Host Playtest Passcode
                </label>
                <p className="text-[11px] leading-relaxed text-[#94A3B8]">
                  Enter the playtest host key to unlock all 8 factions and create private invite-only
                  rooms. Invited friends do not need a passcode—opening your private room invite link
                  unlocks their session automatically.
                </p>
              </div>

              <div className="flex items-center gap-2">
                <input
                  ref={inputRef}
                  id="playtest-vault-passcode"
                  type="password"
                  value={passcode}
                  onChange={(e) => setPasscode(e.target.value)}
                  placeholder="Enter playtest passcode…"
                  autoComplete="off"
                  className="flex-1 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#D97706] focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={!passcode.trim() || submitting}
                  className="rounded-md bg-[#D97706] px-3.5 py-2 text-xs font-bold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 cursor-pointer whitespace-nowrap"
                >
                  {submitting ? 'Verifying…' : 'Unlock Vault'}
                </button>
              </div>

              {errorMsg && <p className="text-xs text-[#FCA5A5]">{errorMsg}</p>}
            </form>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#334155]/80 pt-3 text-xs text-[#94A3B8]">
              <span>Saved on this browser via cookie + localStorage (no account required).</span>
              <button
                type="button"
                onClick={() => {
                  saveHostPlaytestKey(null);
                  onRelockVault();
                }}
                className="inline-flex items-center gap-1 rounded border border-[#334155] bg-[#1E293B] px-2.5 py-1 text-[11px] text-[#CBD5E1] hover:border-[#DC2626]/60 hover:text-[#FCA5A5] cursor-pointer"
              >
                <Lock className="h-3 w-3" aria-hidden="true" />
                <span>Lock Vault on This Browser</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
