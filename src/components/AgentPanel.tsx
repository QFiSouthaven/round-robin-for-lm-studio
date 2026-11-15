import React, { useState } from 'react';
import { 
  Bot, 
  User, 
  BrainCircuit,
  Sliders, 
  MessageSquareCode, 
  Clock, 
  Flame, 
  Variable, 
  ChevronDown, 
  VolumeX, 
  Volume2, 
  RotateCcw,
  Sparkles,
  Link as LinkIcon,
  Activity
} from 'lucide-react';
import { AgentConfig, ParameterTab, ChatMessage } from '../types';

interface AgentPanelProps {
  agent: AgentConfig;
  onUpdateAgent: (updates: Partial<AgentConfig>) => void;
  availableModels: string[];
  isCurrentSpeaker: boolean;
  agentMessages: ChatMessage[];
  opponentName: string;
}

const PERSONA_PRESETS = [
  {
    name: "Devil's Advocate",
    prompt: "You are a sharp, skeptical critical thinker. Your role is to scrutinize assumptions, expose edge cases, and challenge orthodoxy with rigorous logic.",
  },
  {
    name: "Empirical Scientist",
    prompt: "You are a methodic empirical researcher. You value verifiable data, statistical significance, reproducible evidence, and nuanced caveats.",
  },
  {
    name: "Creative Synthesizer",
    prompt: "You are an imaginative visionary. You connect disparate concepts, suggest novel cross-disciplinary metaphors, and propose bold inventive solutions.",
  },
  {
    name: "Pragmatic Architect",
    prompt: "You are a veteran systems engineer. You focus on operational maintainability, cost efficiency, real-world deployment trade-offs, and practical execution.",
  },
  {
    name: "Philosophical Ethicist",
    prompt: "You examine societal ramifications, ethical boundaries, unintended second-order consequences, and humanist values.",
  },
];

export const AgentPanel: React.FC<AgentPanelProps> = ({
  agent,
  onUpdateAgent,
  availableModels,
  isCurrentSpeaker,
  agentMessages,
  opponentName,
}) => {
  const [showModelDropdown, setShowModelDropdown] = useState(false);
  const [showPresetDropdown, setShowPresetDropdown] = useState(false);
  const [customVariableKey, setCustomVariableKey] = useState('');
  const [customVariableValue, setCustomVariableValue] = useState('');
  const [injectPrompt, setInjectPrompt] = useState('');
  const [showInjectModal, setShowInjectModal] = useState(false);

  const tabs: Array<{ id: ParameterTab; label: string; icon: React.ReactNode }> = [
    { id: 'Persona', label: 'Persona', icon: <MessageSquareCode className="w-3.5 h-3.5" /> },
    { id: 'turns', label: 'turns', icon: <Clock className="w-3.5 h-3.5" /> },
    { id: 'eager', label: 'eager', icon: <Flame className="w-3.5 h-3.5" /> },
    { id: 'variables', label: 'variables', icon: <Variable className="w-3.5 h-3.5" /> },
  ];

  const lastMessage = agentMessages[agentMessages.length - 1];

  const handleAddVariable = () => {
    if (customVariableKey.trim()) {
      onUpdateAgent({
        variables: {
          ...agent.variables,
          [customVariableKey.trim()]: customVariableValue.trim(),
        },
      });
      setCustomVariableKey('');
      setCustomVariableValue('');
    }
  };

  const handleRemoveVariable = (key: string) => {
    const updated = { ...agent.variables };
    delete updated[key];
    onUpdateAgent({ variables: updated });
  };

  return (
    <div className={`relative flex flex-col h-full bg-slate-900 border rounded-xl overflow-hidden transition-all shadow-lg ${
      isCurrentSpeaker 
        ? 'border-sky-500 shadow-sky-500/10 ring-1 ring-sky-500/30' 
        : 'border-slate-800'
    }`}>
      {/* Top Header with badge (wireframe id 7 / 17) & model dropdown (id 32 / 33) */}
      <div className="bg-slate-950/70 border-b border-slate-800 px-3 py-2 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2">
          {/* Header Tag / Badge (wireframe id 7 & 17) */}
          <span className="px-2.5 py-0.5 rounded-md bg-sky-500 text-white font-bold text-xs uppercase tracking-wider shadow-sm">
            {agent.badge}
          </span>
          <span className="font-semibold text-xs text-slate-200 truncate max-w-[100px] sm:max-w-[130px]">
            {agent.name}
          </span>
          {isCurrentSpeaker && (
            <span className="flex items-center gap-1 text-[10px] text-sky-400 font-mono animate-pulse">
              <Activity className="w-3 h-3" />
              Thinking...
            </span>
          )}
        </div>

        {/* Model Selector Dropdown (wireframe id 32 & 33: "select model") */}
        <div className="relative">
          <button
            onClick={() => setShowModelDropdown(!showModelDropdown)}
            className="flex items-center justify-between gap-1.5 px-2.5 py-1 bg-slate-800/90 hover:bg-slate-800 border border-slate-700 rounded-md text-[11px] text-slate-200 font-mono transition-colors max-w-[150px] truncate"
            title={agent.model}
          >
            <span className="truncate">{agent.model || 'select model'}</span>
            <ChevronDown className="w-3 h-3 shrink-0 text-slate-400" />
          </button>

          {showModelDropdown && (
            <>
              <div 
                className="fixed inset-0 z-30" 
                onClick={() => setShowModelDropdown(false)} 
              />
              <div className="absolute right-0 top-full mt-1 w-64 bg-slate-900 border border-slate-700 rounded-lg shadow-2xl py-1.5 z-40 max-h-60 overflow-y-auto">
                <div className="px-3 py-1 text-[10px] font-mono text-slate-400 uppercase tracking-wider border-b border-slate-800">
                  Available Models
                </div>
                {availableModels.map((m) => (
                  <button
                    key={m}
                    onClick={() => {
                      onUpdateAgent({ model: m });
                      setShowModelDropdown(false);
                    }}
                    className={`w-full text-left px-3 py-1.5 text-xs font-mono transition-colors truncate flex items-center justify-between ${
                      agent.model === m
                        ? 'bg-sky-500/20 text-sky-300 font-semibold'
                        : 'text-slate-300 hover:bg-slate-800'
                    }`}
                  >
                    <span className="truncate">{m}</span>
                    {agent.model === m && <span className="text-[10px] text-sky-400">active</span>}
                  </button>
                ))}
                <div className="p-2 border-t border-slate-800 mt-1">
                  <input
                    type="text"
                    placeholder="Custom model id..."
                    className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1 text-xs text-slate-200 font-mono outline-none focus:border-sky-500"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && e.currentTarget.value.trim()) {
                        onUpdateAgent({ model: e.currentTarget.value.trim() });
                        setShowModelDropdown(false);
                      }
                    }}
                  />
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Main Body: Sidebar Tabs + Avatar + Controls */}
      <div className="flex-1 flex overflow-hidden">
        {/* Left vertical sidebar / parameter tabs (wireframe id 34 / 40) */}
        <div className="w-24 bg-slate-950/60 border-r border-slate-800/80 p-1.5 flex flex-col gap-1 shrink-0">
          <div className="text-[9px] font-mono uppercase text-slate-500 px-1 py-0.5 tracking-wider">
            Params
          </div>
          {tabs.map((tab) => {
            const isActive = agent.activeTab === tab.id;
            return (
              <button
                key={tab.id}
                onClick={() => onUpdateAgent({ activeTab: tab.id })}
                className={`w-full px-2 py-2 rounded-md text-xs font-medium flex items-center gap-1.5 transition-all text-left ${
                  isActive
                    ? 'bg-sky-500 text-white shadow-sm font-semibold'
                    : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                }`}
              >
                {tab.icon}
                <span className="capitalize">{tab.label}</span>
              </button>
            );
          })}

          <div className="mt-auto pt-2 border-t border-slate-800/80 flex flex-col gap-1">
            <span className="text-[9px] font-mono text-slate-500 uppercase px-1">Mode</span>
            <button
              onClick={() => onUpdateAgent({ mode: agent.mode === 'active' ? 'muted' : 'active' })}
              className={`w-full px-1.5 py-1 text-[10px] rounded flex items-center justify-center gap-1 transition-colors ${
                agent.mode === 'active'
                  ? 'bg-emerald-950/40 text-emerald-400 border border-emerald-800/50'
                  : 'bg-amber-950/40 text-amber-400 border border-amber-800/50'
              }`}
            >
              {agent.mode === 'active' ? (
                <>
                  <Volume2 className="w-3 h-3" />
                  Active
                </>
              ) : (
                <>
                  <VolumeX className="w-3 h-3" />
                  Muted
                </>
              )}
            </button>
          </div>
        </div>

        {/* Center Content for this Agent */}
        <div className="flex-1 flex flex-col p-3 overflow-y-auto space-y-3">
          {/* Avatar and Quick Identity Header (wireframe id 8 / 18) */}
          <div className="flex items-center gap-3 bg-slate-950/40 p-2.5 rounded-lg border border-slate-800/60">
            <div className="relative w-14 h-14 rounded-lg overflow-hidden border border-slate-700 bg-slate-800 shrink-0 shadow">
              <img
                src={agent.avatarUrl}
                alt={agent.name}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
                onError={(e) => {
                  // Fallback avatar icon if asset fails
                  e.currentTarget.style.display = 'none';
                }}
              />
              <div className="absolute inset-0 flex items-center justify-center bg-slate-800 -z-10">
                <Bot className="w-6 h-6 text-slate-400" />
              </div>
            </div>

            <div className="flex-1 min-w-0">
              <input
                type="text"
                value={agent.name}
                onChange={(e) => onUpdateAgent({ name: e.target.value })}
                className="font-bold text-sm text-slate-100 bg-transparent border-b border-transparent hover:border-slate-700 focus:border-sky-500 outline-none w-full truncate"
                placeholder="Agent Name"
              />
              <p className="text-[11px] text-slate-400 truncate mt-0.5">
                Opponent: <span className="text-sky-300">{opponentName}</span>
              </p>
              <div className="flex items-center gap-2 mt-1 text-[10px] font-mono text-slate-500">
                <span>Turns: {agentMessages.length}</span>
                <span>·</span>
                <span>Temp: {agent.temperature.toFixed(2)}</span>
              </div>
            </div>
          </div>

          {/* Active Tab Panel */}
          {agent.activeTab === 'Persona' && (
            <div className="space-y-2 flex-1 flex flex-col">
              <div className="flex items-center justify-between">
                <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                  System Role & Persona
                </label>

                {/* Presets dropdown */}
                <div className="relative">
                  <button
                    onClick={() => setShowPresetDropdown(!showPresetDropdown)}
                    className="text-[10px] font-mono text-sky-400 hover:text-sky-300 flex items-center gap-1 px-1.5 py-0.5 rounded bg-sky-950/50 border border-sky-850"
                  >
                    Presets <ChevronDown className="w-2.5 h-2.5" />
                  </button>

                  {showPresetDropdown && (
                    <>
                      <div className="fixed inset-0 z-30" onClick={() => setShowPresetDropdown(false)} />
                      <div className="absolute right-0 top-full mt-1 w-52 bg-slate-900 border border-slate-700 rounded-lg shadow-xl py-1 z-40">
                        {PERSONA_PRESETS.map((p) => (
                          <button
                            key={p.name}
                            onClick={() => {
                              onUpdateAgent({ systemPrompt: p.prompt, name: p.name });
                              setShowPresetDropdown(false);
                            }}
                            className="w-full text-left px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800 transition-colors"
                          >
                            <div className="font-semibold">{p.name}</div>
                            <div className="text-[10px] text-slate-400 line-clamp-1">{p.prompt}</div>
                          </button>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </div>

              <textarea
                value={agent.systemPrompt}
                onChange={(e) => onUpdateAgent({ systemPrompt: e.target.value })}
                rows={4}
                placeholder="Enter system prompt for this agent..."
                className="w-full flex-1 bg-slate-950 border border-slate-800 focus:border-sky-500 rounded-lg p-2.5 text-xs text-slate-200 outline-none resize-none font-mono leading-relaxed"
              />
            </div>
          )}

          {agent.activeTab === 'turns' && (
            <div className="space-y-3.5 flex-1">
              <div>
                <div className="flex justify-between items-center mb-1">
                  <label className="text-xs font-medium text-slate-300">Max Turn Limit</label>
                  <span className="text-xs font-mono text-sky-400">{agent.maxTurns} turns</span>
                </div>
                <input
                  type="range"
                  min="2"
                  max="30"
                  value={agent.maxTurns}
                  onChange={(e) => onUpdateAgent({ maxTurns: Number(e.target.value) })}
                  className="w-full accent-sky-500 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
                />
                <div className="flex justify-between text-[10px] font-mono text-slate-500 mt-0.5">
                  <span>2</span>
                  <span>15</span>
                  <span>30 turns</span>
                </div>
              </div>

              <div>
                <div className="flex justify-between items-center mb-1">
                  <label className="text-xs font-medium text-slate-300">Response Max Tokens</label>
                  <span className="text-xs font-mono text-sky-400">{agent.maxTokens} tok</span>
                </div>
                <input
                  type="range"
                  min="100"
                  max="2400"
                  step="50"
                  value={agent.maxTokens}
                  onChange={(e) => onUpdateAgent({ maxTokens: Number(e.target.value) })}
                  className="w-full accent-sky-500 cursor-pointer h-1.5 bg-slate-800 rounded-lg"
                />
                <div className="flex justify-between text-[10px] font-mono text-slate-500 mt-0.5">
                  <span>100</span>
                  <span>1200</span>
                  <span>2400 tok</span>
                </div>
              </div>

              <div className="bg-slate-950/60 p-2.5 rounded-lg border border-slate-800 text-[11px] text-slate-400 space-y-1">
                <div className="font-semibold text-slate-300">Conversation Context</div>
                <p>
                  This agent receives the opponent's previous response plus topic context on every round-robin cycle.
                </p>
              </div>
            </div>
          )}

          {/* eager / temperature slider tab (wireframe id 9 / 19 & id 37) */}
          {agent.activeTab === 'eager' && (
            <div className="space-y-3.5 flex-1">
              <div className="bg-slate-950/50 p-2.5 rounded-lg border border-slate-800">
                <div className="flex justify-between items-center mb-2">
                  <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                    <Flame className="w-3.5 h-3.5 text-sky-400" />
                    Eagerness (Temperature)
                  </label>
                  <span className="text-xs font-mono font-bold text-sky-400 px-2 py-0.5 rounded bg-sky-950 border border-sky-850">
                    {agent.temperature.toFixed(2)}
                  </span>
                </div>

                {/* Vertical / horizontal slider */}
                <input
                  type="range"
                  min="0.0"
                  max="1.5"
                  step="0.05"
                  value={agent.temperature}
                  onChange={(e) => onUpdateAgent({ temperature: parseFloat(e.target.value) })}
                  className="w-full accent-sky-500 cursor-pointer h-2 bg-slate-800 rounded-lg"
                />

                <div className="flex justify-between text-[10px] font-mono text-slate-500 mt-1">
                  <span>0.0 (Strict / Concise)</span>
                  <span>0.7 (Balanced)</span>
                  <span>1.5 (Eager / Creative)</span>
                </div>
              </div>

              {/* Thinking budget for reasoning models (Qwen3 / DeepSeek-R1 style) */}
              <div className="bg-slate-950/50 p-2.5 rounded-lg border border-slate-800">
                <div className="flex justify-between items-center mb-2">
                  <label className="text-xs font-semibold text-slate-200 flex items-center gap-1.5">
                    <BrainCircuit className="w-3.5 h-3.5 text-amber-400" />
                    Thinking Budget
                  </label>
                  <span className="text-[10px] font-mono text-slate-500">reasoning_effort</span>
                </div>

                <select
                  value={agent.reasoningEffort}
                  onChange={(e) => onUpdateAgent({ reasoningEffort: e.target.value as AgentConfig['reasoningEffort'] })}
                  className="w-full bg-slate-950 border border-slate-700 rounded px-2 py-1.5 text-xs font-mono text-amber-300 outline-none focus:border-amber-500 cursor-pointer"
                >
                  <option value="auto">Model default (auto)</option>
                  <option value="none">Off — all tokens go to visible answer</option>
                  <option value="low">Low</option>
                  <option value="medium">Medium</option>
                  <option value="high">High</option>
                </select>

                <div className="text-[10px] text-slate-500 leading-relaxed mt-2">
                  Reasoning models spend part of the max-token budget on hidden thinking before writing anything.
                  If a turn comes back empty or cut off, raise <span className="text-slate-400">Response Max Tokens</span> (turns tab) or set this to <span className="text-amber-400/90">Off</span> for fast, direct replies.
                </div>
              </div>

              <div className="text-[11px] text-slate-400 leading-relaxed bg-slate-950/30 p-2 rounded border border-slate-850">
                <strong className="text-slate-300">Eagerness Parameter:</strong> Controls the model sampling temperature in LM Studio. Higher eagerness encourages spirited arguments, bold hypotheses, and varied counter-examples.
              </div>
            </div>
          )}

          {agent.activeTab === 'variables' && (
            <div className="space-y-2.5 flex-1 flex flex-col">
              <label className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <Variable className="w-3.5 h-3.5 text-sky-400" />
                Prompt Variables
              </label>

              <div className="space-y-1.5 max-h-32 overflow-y-auto">
                <div className="flex items-center justify-between text-[11px] font-mono bg-slate-950/80 px-2 py-1 rounded border border-slate-800 text-slate-400">
                  <span>{'{topic}'}</span>
                  <span className="text-slate-500 italic">Global topic string</span>
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono bg-slate-950/80 px-2 py-1 rounded border border-slate-800 text-slate-400">
                  <span>{'{opponent}'}</span>
                  <span className="text-slate-500 italic">{opponentName}</span>
                </div>

                {Object.entries(agent.variables).map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between text-[11px] font-mono bg-slate-950 px-2 py-1 rounded border border-slate-800 text-sky-300">
                    <span>{`{${k}}`}: <span className="text-slate-300">{v}</span></span>
                    <button
                      onClick={() => handleRemoveVariable(k)}
                      className="text-rose-400 hover:text-rose-300 text-xs px-1"
                    >
                      ×
                    </button>
                  </div>
                ))}
              </div>

              <div className="flex items-center gap-1.5 pt-1">
                <input
                  type="text"
                  placeholder="key"
                  value={customVariableKey}
                  onChange={(e) => setCustomVariableKey(e.target.value)}
                  className="w-1/3 bg-slate-950 border border-slate-800 rounded px-2 py-1 text-xs text-slate-200 font-mono outline-none focus:border-sky-500"
                />
                <input
                  type="text"
                  placeholder="value"
                  value={customVariableValue}
                  onChange={(e) => setCustomVariableValue(e.target.value)}
                  className="flex-1 bg-slate-950 border border-slate-800 rounded px-2 py-1 text-xs text-slate-200 font-mono outline-none focus:border-sky-500"
                />
                <button
                  onClick={handleAddVariable}
                  className="px-2 py-1 bg-sky-600 hover:bg-sky-500 text-white rounded text-xs font-semibold"
                >
                  +
                </button>
              </div>
            </div>
          )}

          {/* Agent Latest Turn Preview */}
          {lastMessage && (
            <div className="mt-auto pt-2 border-t border-slate-800/80">
              <div className="text-[10px] font-mono uppercase text-slate-500 flex justify-between items-center mb-1">
                <span>Latest Reply (Turn #{lastMessage.turnIndex})</span>
                <span className="text-slate-400">{lastMessage.timestamp}</span>
              </div>
              <p className="text-xs text-slate-300 bg-slate-950/70 p-2 rounded-md border border-slate-800 line-clamp-2 italic">
                "{lastMessage.content}"
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Bottom Segmented Action Tabs (wireframe id 10-15 & id 20-25: "Active", "Dropdown", "Link", "Disabled") */}
      <div className="bg-slate-950/90 border-t border-slate-800 px-2 py-1.5 flex items-center justify-between gap-1 shrink-0">
        {/* Active Tab (id 11 / 21) */}
        <button
          onClick={() => onUpdateAgent({ mode: 'active' })}
          className={`flex-1 px-2 py-1 rounded text-xs font-medium transition-colors text-center ${
            agent.mode === 'active'
              ? 'bg-sky-500 text-white font-semibold shadow-sm'
              : 'text-slate-400 hover:bg-slate-800'
          }`}
        >
          Active
        </button>

        {/* Dropdown Tab (id 12 / 22) */}
        <button
          onClick={() => setShowPresetDropdown(true)}
          className="flex-1 px-2 py-1 rounded text-xs font-medium text-slate-300 hover:bg-slate-800 flex items-center justify-center gap-0.5 transition-colors"
        >
          <span>Role</span>
          <ChevronDown className="w-3 h-3 text-sky-400" />
        </button>

        {/* Link / Inject Tab (id 14 / 24) */}
        <button
          onClick={() => setShowInjectModal(true)}
          title="Inject prompt directive for next turn"
          className="flex-1 px-2 py-1 rounded text-xs font-medium text-slate-300 hover:bg-slate-800 flex items-center justify-center gap-1 transition-colors"
        >
          <LinkIcon className="w-3 h-3 text-sky-400" />
          <span>Inject</span>
        </button>

        {/* Disabled / Mute Tab (id 15 / 25) */}
        <button
          onClick={() => onUpdateAgent({ mode: agent.mode === 'muted' ? 'active' : 'muted' })}
          className={`flex-1 px-2 py-1 rounded text-xs font-medium transition-colors text-center ${
            agent.mode === 'muted'
              ? 'bg-amber-600/30 text-amber-300 border border-amber-700/50'
              : 'text-slate-500 hover:text-slate-400 hover:bg-slate-800'
          }`}
        >
          {agent.mode === 'muted' ? 'Muted' : 'Mute'}
        </button>
      </div>

      {/* Prompt Injection Modal */}
      {showInjectModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
          <div className="bg-slate-900 border border-slate-700 rounded-xl p-4 w-full max-w-sm shadow-2xl">
            <h4 className="font-semibold text-sm text-white mb-1 flex items-center gap-2">
              <LinkIcon className="w-4 h-4 text-sky-400" />
              Inject Directive for {agent.name}
            </h4>
            <p className="text-xs text-slate-400 mb-3">
              This directive will be temporarily appended to {agent.name}'s system prompt for the upcoming turn.
            </p>
            <textarea
              value={injectPrompt}
              onChange={(e) => setInjectPrompt(e.target.value)}
              placeholder="e.g. Bring up quantum entanglement and dispute the opponent's third point..."
              rows={3}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg p-2 text-xs text-slate-100 outline-none focus:border-sky-500 font-mono mb-3"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setShowInjectModal(false)}
                className="px-3 py-1.5 rounded-lg text-xs text-slate-300 hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                onClick={() => {
                  if (injectPrompt.trim()) {
                    onUpdateAgent({
                      systemPrompt: `${agent.systemPrompt}\n\n[DIRECTIVE]: ${injectPrompt.trim()}`,
                    });
                  }
                  setShowInjectModal(false);
                  setInjectPrompt('');
                }}
                className="px-3 py-1.5 rounded-lg text-xs bg-sky-600 hover:bg-sky-500 text-white font-semibold"
              >
                Apply Directive
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
