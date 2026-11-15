import React, { useState, useRef, useEffect } from 'react';
import { 
  Send, 
  Square, 
  Copy, 
  Check, 
  Download, 
  Trash2, 
  Sparkles, 
  AlertTriangle,
  BrainCircuit, 
  Clock, 
  Layers, 
  ArrowDownCircle,
  FileJson,
  FileText,
  Cpu,
  Zap
} from 'lucide-react';
import { ChatMessage, AgentConfig, Rtx4070State } from '../types';

interface FullChatPanelProps {
  messages: ChatMessage[];
  isRunning: boolean;
  currentSpeakerId: 'llm1' | 'llm2' | null;
  agent1: AgentConfig;
  agent2: AgentConfig;
  turnDelay: number;
  onTurnDelayChange: (delay: number) => void;
  onSendMessage: (text: string) => void;
  onStop: () => void;
  onClearChat: () => void;
  // RTX4070
  rtxEnabled: boolean;
  rtxState: Rtx4070State;
}

export const FullChatPanel: React.FC<FullChatPanelProps> = ({
  messages,
  isRunning,
  currentSpeakerId,
  agent1,
  agent2,
  turnDelay,
  onTurnDelayChange,
  onSendMessage,
  onStop,
  onClearChat,
  rtxEnabled,
  rtxState,
}) => {
  const [inputText, setInputText] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const lastCountRef = useRef(0);

  // Auto scroll: smooth when a new turn appears, instant while tokens stream in so the
  // animation queue cannot fall behind the GPU.
  useEffect(() => {
    const isNewTurn = messages.length !== lastCountRef.current;
    lastCountRef.current = messages.length;
    messagesEndRef.current?.scrollIntoView({ behavior: isNewTurn ? 'smooth' : 'auto' });
  }, [messages, currentSpeakerId]);

  const handleSend = () => {
    if (inputText.trim()) {
      onSendMessage(inputText.trim());
      setInputText('');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      handleSend();
    }
  };

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const exportMarkdown = () => {
    const md = messages
      .map(
        (m) =>
          `### Turn ${m.turnIndex}: ${m.speakerName} (${m.timestamp})\n*Model: ${m.model || 'LM Studio'}*\n\n${
            m.thinking ? `> **Thinking:**\n> ${m.thinking.replace(/\n/g, '\n> ')}\n\n` : ''
          }${m.content}\n\n---`
      )
      .join('\n\n');

    const blob = new Blob([md], { type: 'text/markdown' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `round-robin-transcript-${Date.now()}.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportJson = () => {
    const jsonStr = JSON.stringify(messages, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `round-robin-transcript-${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const toggleThinking = (msgId: string) => {
    setExpandedThinking((prev) => ({
      ...prev,
      [msgId]: !prev[msgId],
    }));
  };

  return (
    <div className="flex flex-col h-full bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-xl">
      {/* Top Header with "Fullchat" Badge (wireframe id 4: fillColor #008cff) */}
      <div className="bg-slate-950/80 border-b border-slate-800 px-4 py-2 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2">
          {/* Badge: Fullchat (wireframe id 4) */}
          <span className="px-3 py-1 rounded-md bg-sky-500 text-white font-bold text-xs uppercase tracking-wider shadow-sm">
            Fullchat
          </span>
          <span className="text-xs text-slate-400 font-mono">
            {messages.length} {messages.length === 1 ? 'turn' : 'turns'} recorded
          </span>
        </div>

        {/* RTX4070 VRAM indicator */}
        {rtxEnabled && (
          <div className={`flex items-center gap-2 px-3 py-1 rounded-lg border text-[11px] font-mono ${
            rtxState === 'loading'
              ? 'bg-sky-950/60 border-sky-700/60 text-sky-300 animate-pulse'
              : rtxState === 'ejecting'
              ? 'bg-amber-950/60 border-amber-700/60 text-amber-300 animate-pulse'
              : 'bg-orange-950/40 border-orange-800/50 text-orange-300'
          }`}>
            <Cpu className="w-3.5 h-3.5" />
            {rtxState === 'loading' && 'Loading model...'}
            {rtxState === 'ejecting' && 'Ejecting model (freeing VRAM)...'}
            {rtxState === null && 'VRAM: 12GB / 1 model loaded ✓'}
          </div>
        )}

        {/* Action Controls & Pace */}
        <div className="flex items-center gap-2">
          {/* Turn Delay Pace */}
          <div className="hidden sm:flex items-center gap-1.5 bg-slate-900 px-2 py-1 rounded border border-slate-800 text-[11px] font-mono text-slate-400">
            <Clock className="w-3 h-3 text-sky-400" />
            <span>Pace:</span>
            <select
              value={turnDelay}
              onChange={(e) => onTurnDelayChange(Number(e.target.value))}
              className="bg-transparent text-slate-200 outline-none cursor-pointer"
            >
              <option value={1000} className="bg-slate-900">1.0s</option>
              <option value={2000} className="bg-slate-900">2.0s</option>
              <option value={3500} className="bg-slate-900">3.5s</option>
              <option value={5000} className="bg-slate-900">5.0s</option>
            </select>
          </div>

          {/* Export & Clear buttons */}
          <button
            onClick={exportMarkdown}
            disabled={messages.length === 0}
            title="Export Markdown"
            className="p-1.5 bg-slate-800/80 hover:bg-slate-800 text-slate-400 hover:text-slate-200 rounded border border-slate-700/60 disabled:opacity-40 transition-colors"
          >
            <FileText className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={exportJson}
            disabled={messages.length === 0}
            title="Export JSON"
            className="p-1.5 bg-slate-800/80 hover:bg-slate-800 text-slate-400 hover:text-slate-200 rounded border border-slate-700/60 disabled:opacity-40 transition-colors"
          >
            <FileJson className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={onClearChat}
            disabled={messages.length === 0 || isRunning}
            title="Clear Chat History"
            className="p-1.5 bg-slate-800/80 hover:bg-rose-950/50 text-slate-400 hover:text-rose-400 rounded border border-slate-700/60 disabled:opacity-40 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Message Stream */}
      <div className="flex-1 p-4 overflow-y-auto space-y-3.5">
        {messages.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center p-6">
            <div className="w-12 h-12 rounded-2xl bg-sky-500/10 border border-sky-500/20 flex items-center justify-center text-sky-400 mb-3">
              <Layers className="w-6 h-6" />
            </div>
            <h3 className="font-semibold text-slate-200 text-sm">Round Robin Awaiting Launch</h3>
            <p className="text-xs text-slate-400 max-w-sm mt-1 leading-relaxed">
              Enter a debate topic or click <strong className="text-sky-300">Start</strong> to let {agent1.name} and {agent2.name} converse back and forth in real-time.
            </p>
          </div>
        ) : (
          <>
            {/* RTX4070 / Simulation Summary Banner */}
            {rtxEnabled && (
              <div className="mb-3 px-3 py-2 rounded-lg bg-orange-950/40 border border-orange-800/40 text-[11px] text-orange-300 flex items-center gap-2">
                <Cpu className="w-3.5 h-3.5 shrink-0" />
                <span>RTX4070 Mode active — one model at a time in VRAM.</span>
              </div>
            )}
            {messages.some((m) => m.fromSimulation) && (
              <div className="mb-3 px-3 py-2 rounded-lg bg-amber-950/40 border border-amber-700/40 text-[11px] text-amber-300 flex items-center gap-2">
                <Sparkles className="w-3.5 h-3.5 shrink-0" />
                <span>
                  {messages.filter((m) => m.fromSimulation).length} of {messages.length} responses came from offline simulation (LM Studio not connected or model not loaded). Check Settings → Execution Mode.
                </span>
              </div>
            )}
            {messages.map((msg) => {
            const isStreamingMsg = Boolean(msg.streaming);
            const isAgent1 = msg.agentId === 'llm1';
            const isAgent2 = msg.agentId === 'llm2';
            const isUser = msg.agentId === 'user';
            const isSystem = msg.agentId === 'system';

            const avatarSrc = isAgent1 ? agent1.avatarUrl : isAgent2 ? agent2.avatarUrl : undefined;

            return (
              <div
                key={msg.id}
                className={`flex gap-3 rounded-xl p-3 border transition-all ${
                  isAgent1
                    ? 'bg-slate-950/70 border-sky-900/40'
                    : isAgent2
                    ? 'bg-slate-950/70 border-indigo-900/40'
                    : isUser
                    ? 'bg-sky-950/40 border-sky-700/50 ml-6'
                    : isSystem && msg.speakerName === 'Orchestrator'
                    ? 'bg-amber-950/40 border-amber-800/50'
                    : 'bg-slate-900/60 border-slate-800'
                }`}
              >
                {/* Speaker Avatar */}
                <div className="w-9 h-9 rounded-lg overflow-hidden bg-slate-800 border border-slate-700 shrink-0 shadow">
                  {avatarSrc ? (
                    <img
                      src={avatarSrc}
                      alt={msg.speakerName}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-slate-300 font-bold text-xs bg-slate-800">
                      {isUser ? 'YOU' : 'SYS'}
                    </div>
                  )}
                </div>

                {/* Message Body */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <div className="flex items-center gap-2">
                      <span className="font-bold text-xs text-slate-200 flex items-center gap-1">
                        {msg.speakerName}
                        {isSystem && msg.speakerName === 'Orchestrator' && <Zap className="w-3 h-3 text-amber-400" />}
                      </span>
                      {msg.turnIndex > 0 && (
                        <span className="text-[10px] font-mono px-1.5 py-0.2 rounded bg-slate-800 text-sky-400 border border-slate-700">
                          Turn #{msg.turnIndex}
                        </span>
                      )}
                      {msg.model && (
                        <span className="hidden md:inline text-[10px] font-mono text-slate-500">
                          {msg.model}
                        </span>
                      )}
                      {msg.fromSimulation && (
                        <span className="text-[9px] px-1.5 py-0.2 rounded bg-amber-950/60 border border-amber-700/40 text-amber-300 font-mono" title="This response came from offline simulation, not real LM Studio">
                          SIM
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-[10px] font-mono text-slate-500">
                        {msg.timestamp}
                      </span>
                      <button
                        onClick={() => copyToClipboard(msg.content, msg.id)}
                        className="text-slate-500 hover:text-slate-300 transition-colors"
                        title="Copy message"
                      >
                        {copiedId === msg.id ? (
                          <Check className="w-3 h-3 text-emerald-400" />
                        ) : (
                          <Copy className="w-3 h-3" />
                        )}
                      </button>
                    </div>
                  </div>

                  {/* Thinking Block (for reasoning models) */}
                  {msg.thinking && (
                    <div className="mb-2">
                      <button
                        onClick={() => toggleThinking(msg.id)}
                        className="flex items-center gap-1.5 text-[11px] font-mono text-amber-400/90 hover:text-amber-300 bg-amber-950/30 px-2 py-0.5 rounded border border-amber-900/40 mb-1"
                      >
                        <BrainCircuit className="w-3 h-3" />
                        <span>{expandedThinking[msg.id] ? 'Hide Reasoning Process' : 'Show Reasoning Process'}</span>
                      </button>

                      {expandedThinking[msg.id] && (
                        <div className="bg-slate-950 p-2.5 rounded-lg border border-amber-950/60 text-xs font-mono text-amber-200/80 leading-relaxed whitespace-pre-wrap">
                          {msg.thinking}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Message Content */}
                  <div className="text-xs md:text-sm text-slate-200 leading-relaxed whitespace-pre-wrap font-sans">
                    {msg.content}
                    {isStreamingMsg && (
                      <span className="inline-block w-1.5 h-4 bg-sky-400 align-middle ml-0.5 animate-pulse" />
                    )}
                  </div>

                  {/* Streaming status: proves tokens are arriving before any prose exists */}
                  {isStreamingMsg && (
                    <div className="mt-1.5 text-[10px] font-mono text-sky-400/80 flex items-center gap-2">
                      <span>
                        {msg.content.length > 0
                          ? `writing… ${msg.content.length} chars`
                          : msg.thinking
                          ? `thinking… ${msg.thinking.length} chars (answer appears when the model starts writing)`
                          : 'waiting for first token…'}
                      </span>
                    </div>
                  )}

                  {/* Empty / truncated completion diagnostics */}
                  {!isStreamingMsg && msg.warning && (
                    <div className={`mt-2 px-2.5 py-1.5 rounded-lg border text-[11px] leading-relaxed flex items-start gap-2 ${
                      msg.warning.code === 'TRUNCATED'
                        ? 'bg-sky-950/40 border-sky-800/50 text-sky-300'
                        : 'bg-rose-950/40 border-rose-800/50 text-rose-300'
                    }`}>
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>{msg.warning.message}</span>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          </>
        )}

        {/* Live Typing / Thinking Indicator — hidden once the streaming bubble itself is visible */}
        {currentSpeakerId && !messages.some((m) => m.streaming) && (
          <div className="flex items-center gap-3 p-3 rounded-xl bg-slate-950/40 border border-sky-500/30 animate-pulse">
            <div className="w-9 h-9 rounded-lg overflow-hidden bg-slate-800 border border-slate-700 shrink-0">
              <img
                src={currentSpeakerId === 'llm1' ? agent1.avatarUrl : agent2.avatarUrl}
                alt="Thinking"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="flex-1">
              <div className="flex items-center gap-2 text-xs font-semibold text-sky-400">
                <Sparkles className="w-3.5 h-3.5 animate-spin" />
                <span>
                  {currentSpeakerId === 'llm1' ? agent1.name : agent2.name} is formulating response...
                </span>
              </div>
              <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                Querying {currentSpeakerId === 'llm1' ? agent1.model : agent2.model} via LM Studio
              </div>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Center Bottom: Text input, Stop, and Send (wireframe id 26, 27, 28) */}
      <div className="bg-slate-950/90 border-t border-slate-800 p-2.5 flex items-center gap-2 shrink-0">
        {/* Text Input (wireframe id 26) */}
        <input
          type="text"
          value={inputText}
          onChange={(e) => setInputText(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Inject user prompt or referee guidance..."
          className="flex-1 bg-slate-900 border border-slate-700/80 focus:border-sky-500 rounded-lg px-3 py-2 text-xs md:text-sm text-slate-100 placeholder-slate-500 outline-none transition-colors"
        />

        {/* Send Button (wireframe id 28) */}
        <button
          onClick={handleSend}
          disabled={!inputText.trim()}
          className="px-4 py-2 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 hover:text-white rounded-lg border border-slate-700 text-xs font-semibold flex items-center gap-1.5 transition-colors shrink-0"
        >
          <Send className="w-3.5 h-3.5" />
          <span>Send</span>
        </button>

        {/* Stop Button (wireframe id 27) */}
        <button
          onClick={onStop}
          disabled={!isRunning}
          className={`px-4 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors shrink-0 ${
            isRunning
              ? 'bg-rose-600 hover:bg-rose-500 text-white shadow-sm'
              : 'bg-slate-800/60 text-slate-500 cursor-not-allowed border border-slate-750'
          }`}
        >
          <Square className="w-3.5 h-3.5 fill-current" />
          <span>Stop</span>
        </button>
      </div>
    </div>
  );
};
