import React, { useState } from 'react';
import { X, CheckCircle2, AlertTriangle, RefreshCw, Server, ShieldCheck, Terminal, ExternalLink, Cpu, Zap, Clock, Layers } from 'lucide-react';
import { ExecutionProvider, LMStudioStatus, Rtx4070Config } from '../types';

interface ConnectionSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  endpoint: string;
  onEndpointChange: (endpoint: string) => void;
  provider: ExecutionProvider;
  onProviderChange: (provider: ExecutionProvider) => void;
  status: LMStudioStatus;
  onTestPing: () => void;
  isPinging: boolean;
  // RTX4070
  rtxConfig: Rtx4070Config;
  onRtxConfigChange: (config: Rtx4070Config) => void;
  // Sub-Link
  subLinkActive: boolean;
  onSubLinkToggle: () => void;
}

export const ConnectionSettingsModal: React.FC<ConnectionSettingsModalProps> = ({
  isOpen,
  onClose,
  endpoint,
  onEndpointChange,
  provider,
  onProviderChange,
  status,
  onTestPing,
  isPinging,
  rtxConfig,
  onRtxConfigChange,
  subLinkActive,
  onSubLinkToggle,
}) => {
  const [draftUrl, setDraftUrl] = useState(endpoint);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 w-full max-w-xl shadow-2xl space-y-5">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-sky-500/10 border border-sky-500/30 flex items-center justify-center text-sky-400">
              <Server className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-slate-100 text-sm">LM Studio & Inference Settings</h3>
              <p className="text-[11px] text-slate-400 font-mono">OpenAI-compatible local server bridge</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Inference Provider Selection */}
        <div className="space-y-2">
          <label className="text-xs font-semibold text-slate-200">Execution Mode</label>
          <div className="grid grid-cols-2 gap-2">
            {[
              {
                id: 'auto' as ExecutionProvider,
                title: 'Auto (LM Studio + Fallback)',
                desc: 'Tries LM Studio first, gracefully falls back to Simulation',
              },
              {
                id: 'lmstudio' as ExecutionProvider,
                title: 'LM Studio Only',
                desc: 'Strictly calls your local LM Studio endpoint',
              },
              {
                id: 'simulation' as ExecutionProvider,
                title: 'Offline Simulation',
                desc: 'Instant mock round-robin for testing UI without server',
              },
            ].map((mode) => (
              <button
                key={mode.id}
                onClick={() => onProviderChange(mode.id)}
                className={`p-2.5 rounded-xl border text-left transition-all ${
                  provider === mode.id
                    ? 'bg-sky-950/50 border-sky-500 text-sky-300 ring-1 ring-sky-500/30'
                    : 'bg-slate-950/50 border-slate-800 text-slate-300 hover:border-slate-700'
                }`}
              >
                <div className="font-semibold text-xs text-white">{mode.title}</div>
                <div className="text-[10px] text-slate-400 mt-0.5 leading-snug">{mode.desc}</div>
              </button>
            ))}
          </div>
        </div>

        {/* RTX4070 Single-GPU Mode Configuration */}
        <div className="space-y-3">
          <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <Cpu className="w-3.5 h-3.5 text-orange-400" />
            RTX4070 Mode (Single-GPU VRAM Constraint)
          </label>

          {/* Toggle */}
          <div className="flex items-center gap-3">
            <button
              onClick={() => onRtxConfigChange({ ...rtxConfig, enabled: !rtxConfig.enabled })}
              className={`relative w-10 h-5 rounded-full transition-colors ${
                rtxConfig.enabled ? 'bg-orange-600' : 'bg-slate-700'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                  rtxConfig.enabled ? 'translate-x-5' : ''
                }`}
              />
            </button>
            <span className="text-xs text-slate-300">
              {rtxConfig.enabled ? 'ON — one model at a time, auto-eject between turns' : 'OFF'}
            </span>
          </div>

          {/* Config fields (shown when enabled) */}
          {rtxConfig.enabled && (
            <div className="grid grid-cols-2 gap-3 bg-slate-950/60 p-3 rounded-xl border border-orange-900/40 space-y-3">
              {/* Eject-to-Load delay (fixed 3s) */}
              <div>
                <label className="text-[10px] font-mono text-sky-400 flex items-center gap-1 mb-1">
                  <Zap className="w-2.5 h-2.5" />
                  Eject → Load Delay (ms)
                </label>
                <input
                  type="number"
                  value={rtxConfig.ejectToLoadDelayMs}
                  onChange={(e) =>
                    onRtxConfigChange({ ...rtxConfig, ejectToLoadDelayMs: Number(e.target.value) || 3000 })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 text-xs font-mono text-sky-300 outline-none focus:border-sky-500"
                />
              </div>

              {/* Turn limit */}
              <div className="col-span-2">
                <label className="text-[10px] font-mono text-emerald-400 flex items-center gap-1 mb-1">
                  <Clock className="w-2.5 h-2.5" />
                  Turn Limit (auto-stop after this many turns)
                </label>
                <input
                  type="number"
                  value={rtxConfig.turnLimit}
                  onChange={(e) =>
                    onRtxConfigChange({ ...rtxConfig, turnLimit: Number(e.target.value) || 1 })
                  }
                  className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 text-xs font-mono text-emerald-300 outline-none focus:border-emerald-500"
                />
              </div>

              {/* Info box */}
              <div className="col-span-2 bg-orange-950/40 border border-orange-800/40 rounded-lg p-2.5 text-[11px] text-orange-300 leading-relaxed">
                <strong>How it works:</strong> Only one model is loaded in VRAM at a time.
                After each agent sends its message, the current model is "ejected" (unloaded)
                and the next agent's model loads ~3 seconds later. Simulates an RTX 4070
                with ~12GB VRAM running two different models alternately.
              </div>
            </div>
          )}
        </div>

        {/* Sub-Link / Orchestrator */}
        <div className="space-y-3">
          <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
            <Layers className="w-3.5 h-3.5 text-amber-400" />
            Sub-Link / Orchestrator
          </label>

          {/* Toggle */}
          <div className="flex items-center gap-3">
            <button
              onClick={onSubLinkToggle}
              className={`relative w-10 h-5 rounded-full transition-colors ${
                subLinkActive ? 'bg-amber-600' : 'bg-slate-700'
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
                  subLinkActive ? 'translate-x-5' : ''
                }`}
              />
            </button>
            <span className="text-xs text-slate-300">
              {subLinkActive ? 'ON — LLM2 can gift capabilities to LLM1' : 'OFF'}
            </span>
          </div>

          {/* Info box */}
          <div className="bg-amber-950/40 border border-amber-800/40 rounded-lg p-2.5 text-[11px] text-amber-300 leading-relaxed">
            <strong>How it works:</strong> When ON, LLM2 (Elena) can gift capabilities to LLM1 (Marcus) during the round-robin. Each gift appears as a toast notification for you to approve or reject. No new panels or modals — just one button in the header.
          </div>
        </div>

        {/* LM Studio Endpoint URL */}
        <div className="space-y-2">
          <label className="text-xs font-semibold text-slate-200 flex justify-between items-center">
            <span>LM Studio Local Server Endpoint</span>
            <span className="text-[10px] font-mono text-slate-400">Default: http://localhost:1234/v1</span>
          </label>
          <div className="flex gap-2">
            <input
              type="text"
              value={draftUrl}
              onChange={(e) => setDraftUrl(e.target.value)}
              placeholder="http://localhost:1234/v1"
              className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs font-mono text-slate-200 outline-none focus:border-sky-500"
            />
            <button
              onClick={() => {
                onEndpointChange(draftUrl.trim());
                onTestPing();
              }}
              disabled={isPinging}
              className="px-3.5 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isPinging ? 'animate-spin' : ''}`} />
              <span>Test Ping</span>
            </button>
          </div>
        </div>

        {/* Status result */}
        <div className={`p-3 rounded-xl border flex items-start gap-3 ${
          status.online
            ? 'bg-emerald-950/30 border-emerald-800/40 text-emerald-300'
            : 'bg-slate-950/60 border-slate-800 text-slate-300'
        }`}>
          {status.online ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
          )}
          <div className="text-xs leading-relaxed">
            <div className="font-semibold">
              Status: {status.online ? 'Connected to LM Studio!' : 'LM Studio is currently Offline / Unreachable'}
            </div>
            {status.online ? (
              <p className="text-[11px] text-emerald-400/90 mt-0.5 font-mono">
                Detected {status.models.length} loaded models: {status.models.slice(0, 3).join(', ')}
                {status.models.length > 3 ? ` (+${status.models.length - 3} more)` : ''}
              </p>
            ) : (
              <p className="text-[11px] text-slate-400 mt-0.5">
                {status.error || 'Ensure LM Studio local server is started and CORS is enabled.'}
              </p>
            )}
          </div>
        </div>

        {/* Quick LM Studio Setup Instructions */}
        <div className="bg-slate-950/80 p-3.5 rounded-xl border border-slate-800 space-y-2 text-xs text-slate-300">
          <div className="font-semibold text-slate-200 flex items-center gap-1.5">
            <Terminal className="w-3.5 h-3.5 text-sky-400" />
            How to configure LM Studio for Round Robin:
          </div>
          <ol className="list-decimal list-inside space-y-1 text-[11px] text-slate-400 font-mono">
            <li>Open LM Studio and load your preferred model(s).</li>
            <li>Click the <strong className="text-slate-200">&lt;-&gt; Local Server</strong> tab on the left.</li>
            <li>Turn ON <strong className="text-sky-300">"Enable CORS"</strong> (Cross-Origin Resource Sharing).</li>
            <li>Click <strong className="text-emerald-400">"Start Server"</strong> on port 1234.</li>
          </ol>
        </div>

        {/* Footer */}
        <div className="flex justify-end gap-2 pt-2 border-t border-slate-800">
          <button
            onClick={() => {
              onEndpointChange(draftUrl.trim());
              onClose();
            }}
            className="px-4 py-2 bg-sky-600 hover:bg-sky-500 text-white rounded-lg text-xs font-semibold transition-colors"
          >
            Save & Close
          </button>
        </div>
      </div>
    </div>
  );
};
