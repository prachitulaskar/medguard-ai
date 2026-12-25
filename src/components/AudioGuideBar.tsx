import { useEffect, useRef, useState } from 'react';
import {
  Volume2,
  Pause,
  Play,
  RotateCcw,
  Loader2,
  AlertCircle,
  FileText,
  Globe,
} from 'lucide-react';
import type { PrescriptionAnalysisResponse } from '../types';
import { SUPPORTED_LANGUAGES, type SupportedLanguageCode } from '../i18n/languages';
import { getUiStrings } from '../i18n/uiStrings';
import { authFetch } from '../services/apiFetch';

export type AudioLanguage = SupportedLanguageCode;
export type AudioScope = 'full' | 'medicine' | 'warnings';

export interface ActiveAudioRequest {
  scope: AudioScope;
  medicineIndex?: number;
  label: string;
  triggerId: number;
}

interface AudioGuideBarProps {
  analysis: PrescriptionAnalysisResponse;
  language: AudioLanguage;
  onLanguageChange: (lang: AudioLanguage) => void;
  externalRequest: ActiveAudioRequest | null;
  onPlaybackChange?: (state: { scope: AudioScope; medicineIndex?: number; playing: boolean; loading: boolean }) => void;
}

function formatSeconds(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const mins = Math.floor(sec / 60);
  const rem = Math.floor(sec % 60);
  return `${mins}:${String(rem).padStart(2, '0')}`;
}

function base64ToWavUrl(base64: string, mimeType: string): string {
  const byteChars = window.atob(base64);
  const byteNumbers = new Uint8Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) {
    byteNumbers[i] = byteChars.charCodeAt(i);
  }
  const blob = new Blob([byteNumbers], { type: mimeType || 'audio/wav' });
  return URL.createObjectURL(blob);
}

export function AudioGuideBar({
  analysis,
  language,
  onLanguageChange,
  externalRequest,
  onPlaybackChange,
}: AudioGuideBarProps) {
  const t = getUiStrings(language);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const cacheRef = useRef<Map<string, { url: string; script: string }>>(new Map());
  const urlsToRevokeRef = useRef<string[]>([]);

  const [playbackRate, setPlaybackRate] = useState(0.85); // Default slower for older adults
  const [loading, setLoading] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [activeLabel, setActiveLabel] = useState(t.voice.listenFull);
  const [activeScope, setActiveScope] = useState<AudioScope>('full');
  const [activeMedIdx, setActiveMedIdx] = useState<number | undefined>(undefined);
  const [scriptText, setScriptText] = useState<string>('');
  const [showScript, setShowScript] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [currentAudioUrl, setCurrentAudioUrl] = useState<string | null>(null);

  const speeds = [
    { value: 0.85, label: t.voice.slower },
    { value: 1, label: t.voice.normal },
    { value: 1.15, label: t.voice.faster },
  ];

  // Clean up object URLs on unmount or analysis change
  useEffect(() => {
    const cache = cacheRef.current;
    return () => {
      for (const url of urlsToRevokeRef.current) {
        URL.revokeObjectURL(url);
      }
      urlsToRevokeRef.current = [];
      cache.clear();
    };
  }, [analysis.analysis_id]);

  // Reset active track when prescription changes
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
    }
    setCurrentAudioUrl(null);
    setScriptText('');
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setError(null);
    setActiveScope('full');
    setActiveMedIdx(undefined);
    setActiveLabel('Full prescription guide');
  }, [analysis.analysis_id]);

  // Stop audio cleanly when language switches
  const prevLangRef = useRef<AudioLanguage>(language);
  useEffect(() => {
    if (prevLangRef.current !== language) {
      prevLangRef.current = language;
      if (audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
      }
      setCurrentAudioUrl(null);
      setScriptText('');
      setCurrentTime(0);
      setDuration(0);
      setError(null);
    }
  }, [language]);

  // Keep playbackRate synced
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, currentAudioUrl]);

  // Notify parent so per-medicine Listen buttons reflect active state
  useEffect(() => {
    onPlaybackChange?.({
      scope: activeScope,
      medicineIndex: activeMedIdx,
      playing: isPlaying,
      loading,
    });
  }, [activeScope, activeMedIdx, isPlaying, loading, onPlaybackChange]);

  const playScope = async (
    scope: AudioScope,
    label: string,
    medicineIndex?: number,
    langOverride?: AudioLanguage,
  ) => {
    const lang = langOverride ?? language;
    const cacheKey = `${analysis.analysis_id}|${lang}|${scope}|${medicineIndex ?? 'all'}`;

    if (
      currentAudioUrl &&
      cacheRef.current.get(cacheKey)?.url === currentAudioUrl &&
      audioRef.current
    ) {
      if (audioRef.current.paused) {
        audioRef.current.playbackRate = playbackRate;
        await audioRef.current.play().catch(() => {});
      } else {
        audioRef.current.pause();
      }
      return;
    }

    setError(null);
    setActiveScope(scope);
    setActiveMedIdx(medicineIndex);
    setActiveLabel(label);

    const cached = cacheRef.current.get(cacheKey);
    if (cached) {
      setCurrentAudioUrl(cached.url);
      setScriptText(cached.script);
      setCurrentTime(0);
      window.setTimeout(() => {
        if (audioRef.current) {
          audioRef.current.playbackRate = playbackRate;
          void audioRef.current.play().catch(() => {});
        }
      }, 30);
      return;
    }

    setLoading(true);
    if (audioRef.current) {
      audioRef.current.pause();
    }

    try {
      const resp = await authFetch('/api/v1/audio/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: lang,
          scope,
          medicine_index: medicineIndex,
          voice: 'Kore',
          doctor_notes: analysis.doctor_notes,
          medicines: analysis.medicines,
          safety_warnings: analysis.safety_warnings,
        }),
      });

      const payload = await resp.json();
      if (!resp.ok) {
        throw new Error(payload?.error || 'Could not generate spoken audio.');
      }

      const wavUrl = base64ToWavUrl(payload.audioBase64, payload.mimeType || 'audio/wav');
      urlsToRevokeRef.current.push(wavUrl);
      cacheRef.current.set(cacheKey, { url: wavUrl, script: payload.script || '' });

      setCurrentAudioUrl(wavUrl);
      setScriptText(payload.script || '');
      setCurrentTime(0);

      window.setTimeout(() => {
        if (audioRef.current) {
          audioRef.current.playbackRate = playbackRate;
          void audioRef.current.play().catch(() => {});
        }
      }, 40);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to play spoken audio right now.');
    } finally {
      setLoading(false);
    }
  };

  // Trigger from child "Listen" buttons on medicine cards
  const lastTriggerRef = useRef<number>(0);
  useEffect(() => {
    if (!externalRequest || externalRequest.triggerId === lastTriggerRef.current) return;
    lastTriggerRef.current = externalRequest.triggerId;
    void playScope(externalRequest.scope, externalRequest.label, externalRequest.medicineIndex);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalRequest]);

  const handleReplay = () => {
    if (!audioRef.current || !currentAudioUrl) return;
    audioRef.current.currentTime = 0;
    audioRef.current.playbackRate = playbackRate;
    void audioRef.current.play().catch(() => {});
  };

  return (
    <section
      aria-label="Audio prescription guide"
      className="no-print overflow-hidden rounded-2xl border border-[#BBD6DA] bg-gradient-to-br from-[#EAF4F6] via-[#F3F9FA] to-white p-5 shadow-[0_6px_22px_-16px_rgba(11,110,117,0.35)] sm:p-6"
    >
      <audio
        ref={audioRef}
        src={currentAudioUrl ?? undefined}
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => setIsPlaying(false)}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => {
          setDuration(e.currentTarget.duration);
          e.currentTarget.playbackRate = playbackRate;
        }}
        className="hidden"
      />

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3.5">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-[#0B6E75] text-white shadow-[0_4px_12px_rgba(11,110,117,0.3)]">
            {isPlaying ? (
              <div className="flex h-5 items-end gap-[3px]" aria-hidden="true">
                <span className="soundbar-1 h-4 w-[3px] origin-bottom rounded-full bg-white" />
                <span className="soundbar-2 h-5 w-[3px] origin-bottom rounded-full bg-white" />
                <span className="soundbar-3 h-3.5 w-[3px] origin-bottom rounded-full bg-white" />
                <span className="soundbar-4 h-4.5 w-[3px] origin-bottom rounded-full bg-white" />
              </div>
            ) : (
              <Volume2 className="h-5 w-5" />
            )}
          </div>
          <div className="min-w-0">
            <h3 className="font-display text-base font-bold text-[#0F1F2E]">
              {t.voice.title}
            </h3>
            <p className="mt-0.5 text-xs text-[#455A6B]">{t.voice.subtitle}</p>
          </div>
        </div>

        {/* Clean 10-Language Selector */}
        <label className="flex min-h-[40px] items-center gap-2 rounded-xl border border-[#C3DCE0] bg-white px-3 py-1.5 shadow-[0_1px_2px_rgba(15,31,46,0.04)] shrink-0">
          <Globe className="h-4 w-4 text-[#0B6E75] shrink-0" />
          <span className="sr-only">Language</span>
          <select
            value={language}
            onChange={(e) => onLanguageChange(e.target.value as AudioLanguage)}
            className="bg-transparent text-xs font-semibold text-[#0F1F2E] focus:outline-none cursor-pointer"
          >
            {SUPPORTED_LANGUAGES.map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.nativeName} {lang.code !== 'en' ? `(${lang.name})` : ''}
              </option>
            ))}
          </select>
        </label>
      </div>

      {/* Large Accessible Playback Controls */}
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={loading || analysis.medicines.length === 0}
          onClick={() => void playScope('full', t.voice.listenFull)}
          className="inline-flex min-h-[48px] items-center justify-center gap-2.5 rounded-xl bg-[#0B6E75] px-5 py-2.5 text-sm font-semibold text-white shadow-[0_4px_14px_rgba(11,110,117,0.28)] transition-all hover:bg-[#08585E] hover:shadow-[0_6px_18px_rgba(11,110,117,0.34)] active:scale-[0.98] disabled:cursor-not-allowed disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
        >
          {loading && activeScope === 'full' ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              <span>{t.voice.preparing}</span>
            </>
          ) : isPlaying && activeScope === 'full' ? (
            <>
              <Pause className="h-4 w-4" />
              <span>{t.voice.pauseAudio}</span>
            </>
          ) : (
            <>
              <Play className="h-4 w-4" />
              <span>{t.voice.listenFull}</span>
            </>
          )}
        </button>

        {analysis.safety_warnings.length > 0 && (
          <button
            type="button"
            disabled={loading}
            onClick={() => void playScope('warnings', t.voice.hearWarnings)}
            className="inline-flex min-h-[48px] items-center gap-2 rounded-xl border border-[#E7BABA] bg-white px-4 py-2 text-sm font-semibold text-[#A62626] transition-colors hover:bg-[#FDF3F3] disabled:opacity-60 whitespace-nowrap shrink-0 cursor-pointer"
          >
            {loading && activeScope === 'warnings' ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : isPlaying && activeScope === 'warnings' ? (
              <Pause className="h-4 w-4" />
            ) : (
              <Volume2 className="h-4 w-4" />
            )}
            <span>{t.voice.hearWarnings}</span>
          </button>
        )}

        {/* Calm Speed Control */}
        <div className="ml-auto flex items-center gap-1 rounded-xl border border-[#CFE0E4] bg-white p-1 shrink-0">
          {speeds.map((s) => (
            <button
              key={s.value}
              type="button"
              onClick={() => setPlaybackRate(s.value)}
              className={`min-h-[36px] rounded-lg px-3 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                playbackRate === s.value
                  ? 'bg-[#E5F2F4] text-[#08585E]'
                  : 'text-[#526476] hover:text-[#0F1F2E]'
              }`}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {/* Active Track Progress & Transcript Toggle */}
      {(currentAudioUrl || (loading && activeScope === 'medicine')) && (
        <div className="mt-4 rounded-xl border border-[#D4E3E6] bg-white px-4 py-3.5 shadow-[0_1px_2px_rgba(15,31,46,0.03)]">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-[#0F1F2E]">
              {loading ? `${t.voice.preparing} ${activeLabel}` : activeLabel}
            </span>
            <div className="flex items-center gap-3">
              {currentAudioUrl && (
                <span className="font-mono text-[#526476] tabular-nums">
                  {formatSeconds(currentTime)} / {formatSeconds(duration)}
                </span>
              )}
              {scriptText && (
                <button
                  type="button"
                  onClick={() => setShowScript((v) => !v)}
                  className="inline-flex items-center gap-1 font-semibold text-[#0B6E75] hover:underline cursor-pointer"
                >
                  <FileText className="h-3.5 w-3.5" />
                  <span>{showScript ? t.voice.hideText : t.voice.readAlong}</span>
                </button>
              )}
            </div>
          </div>

          {currentAudioUrl && (
            <div className="mt-3 flex items-center gap-3">
              <button
                type="button"
                aria-label={isPlaying ? 'Pause' : 'Play'}
                onClick={() => {
                  if (!audioRef.current) return;
                  if (audioRef.current.paused) {
                    audioRef.current.playbackRate = playbackRate;
                    void audioRef.current.play().catch(() => {});
                  } else {
                    audioRef.current.pause();
                  }
                }}
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#0B6E75] text-white transition-colors hover:bg-[#08585E] cursor-pointer"
              >
                {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="ml-0.5 h-4 w-4" />}
              </button>

              <input
                type="range"
                aria-label="Audio playback progress"
                min={0}
                max={duration || 1}
                step={0.1}
                value={Math.min(currentTime, duration || 1)}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  if (audioRef.current) {
                    audioRef.current.currentTime = next;
                  }
                  setCurrentTime(next);
                }}
                className="h-2 flex-1 cursor-pointer accent-[#0B6E75]"
              />

              <button
                type="button"
                aria-label="Replay from start"
                onClick={handleReplay}
                className="flex h-9 w-9 items-center justify-center rounded-lg text-[#526476] transition-colors hover:bg-[#EFF5F6] hover:text-[#0F1F2E] cursor-pointer"
              >
                <RotateCcw className="h-4 w-4" />
              </button>
            </div>
          )}

          {showScript && scriptText && (
            <p className="mt-3.5 rounded-lg bg-[#F6FAFB] border border-[#E4EDF0] p-4 text-[15px] leading-[1.7] text-[#1A2D3E]">
              {scriptText}
            </p>
          )}
        </div>
      )}

      {error && (
        <div className="mt-3 flex items-start gap-2 rounded-xl border border-[#EBC4C4] bg-[#FDF3F3] p-3 text-xs text-[#7F1D1D]">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#A62626]" />
          <span>{error}</span>
        </div>
      )}
    </section>
  );
}
