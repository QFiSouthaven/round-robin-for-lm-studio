import React, { useState } from 'react';
import { Play, Square, Plus, StepForward, Settings, Radio, Sparkles, RefreshCw, Cpu, Zap } from 'lucide-react';
import { LMStudioStatus, Rtx4070State } from '../types';
import { SubLinkButton } from './SubLinkButton';

interface HeaderBarProps {
  topic: string;
  onTopicChange: (topic: string) => void;
  isRunning: boolean;
  onStart: () => void;
  onStop: () => void;
  onNew: () => void;
  onStep: () => void;
  status: LMStudioStatus;
  onOpenSettings: () => void;
  onPing: () => void;
  isPinging: boolean;
  onOpenPresets: () => void;
  // RTX4070 props
  rtxEnabled: boolean;
  onRtxToggle: (enabled: boolean) => void;
  rtxState: Rtx4070State;
  totalTurns: number;
  turnLimit: number;
  // Sub-Link props
  subLinkActive: boolean;
  onSubLinkToggle: () => void;
}

export const HeaderBar: React.FC<HeaderBarProps> = ({
  topic,
  onTopicChange,
  isRunning,
  onStart,
  onStop,
  onNew,
  onStep,
  status,
  onOpenSettings,
  onPing,
  isPinging,
  onOpenPresets,
  rtxEnabled,
  onRtxToggle,
  rtxState,
  totalTurns,
  turnLimit,
  subLinkActive,
  onSubLinkToggle,
}) => {
  const [topicDraft, setTopicDraft] = useState(topic);

  const handleTopicKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      onTopicChange(topicDraft);
    }
  };

  return (
    <header className="bg-slate-900/90 backdrop-blur border-b border-slate-800 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3 shrink-0">
      {/* Brand & LM Studio badge */}
      <div className="flex items-center gap-3">
        <div className="flex items-center gap-2">
          <div className="w-8 h-8 rounded-lg bg-sky-500/10 border border-sky-500/30 flex items-center justify-center text-sky-400">
            <Radio className="w-4 h-4 animate-pulse" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="font-semibold text-sm tracking-tight text-white">Round Robin</span>
              <span className="text-[11px] font-mono px-1.5 py-0.5 rounded bg-sky-950/80 text-sky-400 border border-sky-800/40">
                LM Studio
              </span>
            </div>
          </div>
        </div>

        {/* Online / Offline status badge (wireframe id 30 & 31) */}
        <div className="flex items-center gap-1.5 ml-2">
          <button
            onClick={onPing}
            title={`LM Studio endpoint: ${status.endpoint}. Click to test ping.`}
            className={`flex items-center gap-1.5 text-xs font-mono px-2.5 py-1 rounded-md border transition-all ${
              status.online
                ? 'bg-emerald-950/40 text-emerald-300 border-emerald-800/50 hover:bg-emerald-900/40'
                : 'bg-rose-950/40 text-rose-300 border-rose-800/50 hover:bg-rose-900/40'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                status.online ? 'bg-emerald-400' : 'bg-rose-400'
              } ${isPinging ? 'animate-ping' : ''}`}
            />
            <span className="font-medium uppercase tracking-wider text-[10px]">
              {status.online ? 'online' : 'offline'}
            </span>
            <RefreshCw className={`w-3 h-3 ml-0.5 ${isPinging ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Center: Topic Input & Action Buttons (wireframe id 29, 46, 47, 48) */}
      <div className="flex-1 max-w-2xl flex items-center gap-2">
        <div className="relative flex-1">
          <input
            type="text"
            value={topicDraft}
            onChange={(e) => {
              setTopicDraft(e.target.value);
              onTopicChange(e.target.value);
            }}
            onKeyDown={handleTopicKeyDown}
            placeholder="Topic: e.g. Quantum Computing vs Classical HPC"
            className="w-full bg-slate-950 border border-slate-700/80 focus:border-sky-500 rounded-lg px-3 py-1.5 text-xs md:text-sm text-slate-100 placeholder-slate-500 outline-none transition-colors"
          />
        </div>

        {/* Preset topics selector */}
        <button
          onClick={onOpenPresets}
          title="Pick preset debate or discussion topic"
          className="px-2 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white rounded-lg border border-slate-700 text-xs flex items-center gap-1 transition-colors shrink-0"
        >
          <Sparkles className="w-3.5 h-3.5 text-amber-400" />
          <span className="hidden sm:inline">Presets</span>
        </button>

        {/* RTX4070 Mode Toggle */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => onRtxToggle(!rtxEnabled)}
            title={rtxEnabled ? 'RTX4070 mode ON — single GPU, one model at a time' : 'RTX4070 mode OFF'}
            className={`px-2 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1 transition-all shrink-0 border ${
              rtxEnabled
                ? 'bg-orange-950/60 border-orange-700/60 text-orange-300'
                : 'bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white border-slate-700'
            }`}
          >
            <Cpu className={`w-3.5 h-3.5 ${rtxEnabled ? 'text-orange-400' : ''}`} />
            <span className="hidden sm:inline">RTX4070</span>
          </button>
          {rtxEnabled && (
            <div className={`px-2 py-1 rounded text-[10px] font-mono border ${
              rtxState === 'loading'
                ? 'bg-sky-950/60 border-sky-700/60 text-sky-300 animate-pulse'
                : rtxState === 'ejecting'
                ? 'bg-amber-950/60 border-amber-700/60 text-amber-300 animate-pulse'
                : 'bg-emerald-950/40 border-emerald-800/50 text-emerald-400'
            }`}>
              {rtxState === 'loading' && <><Zap className="w-2.5 h-2.5 inline mr-1" />Loading...</>}
              {rtxState === 'ejecting' && <><Cpu className="w-2.5 h-2.5 inline mr-1" />Ejecting...</>}
              {rtxState === null && `Turn ${totalTurns}/${turnLimit}`}
            </div>
          )}
        </div>

        {/* Start Button (id 46) */}
        <button
          onClick={onStart}
          disabled={isRunning || !topicDraft.trim()}
          className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-all shrink-0 ${
            isRunning
              ? 'bg-slate-800 text-slate-500 cursor-not-allowed border border-slate-700'
              : 'bg-sky-600 hover:bg-sky-500 active:bg-sky-700 text-white shadow-sm shadow-sky-950 font-semibold cursor-pointer'
          }`}
        >
          <Play className="w-3.5 h-3.5 fill-current" />
          <span>Start</span>
        </button>

        {/* Stop Button (id 47) */}
        <button
          onClick={onStop}
          disabled={!isRunning}
          className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-all shrink-0 ${
            !isRunning
              ? 'bg-slate-800 text-slate-600 cursor-not-allowed border border-slate-750'
              : 'bg-rose-600 hover:bg-rose-500 active:bg-rose-700 text-white font-semibold cursor-pointer shadow-sm'
          }`}
        >
          <Square className="w-3.5 h-3.5 fill-current" />
          <span>Stop</span>
        </button>

        {/* Step 1 Turn */}
        <button
          onClick={onStep}
          disabled={isRunning || !topicDraft.trim()}
          title="Advance exactly one round robin turn"
          className="px-2.5 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white rounded-lg border border-slate-700 text-xs flex items-center gap-1 transition-colors shrink-0 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <StepForward className="w-3.5 h-3.5" />
          <span className="hidden md:inline">Step</span>
        </button>

        {/* New Session (id 48) */}
        <button
          onClick={onNew}
          className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white rounded-lg border border-slate-700 text-xs font-medium flex items-center gap-1.5 transition-colors shrink-0"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New</span>
        </button>
      </div>

      {/* Right: Endpoint & Configuration Settings */}
      <div className="flex items-center gap-2">
        {/* Sub-Link Button */}
        <SubLinkButton isActive={subLinkActive} onToggle={onSubLinkToggle} />
        <button
          onClick={onOpenSettings}
          className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-800/80 hover:bg-slate-700 border border-slate-700 rounded-lg text-xs text-slate-300 hover:text-white transition-colors"
        >
          <Settings className="w-3.5 h-3.5 text-sky-400" />
          <span className="hidden xl:inline">LM Studio Config</span>
        </button>
      </div>
    </header>
  );
};
