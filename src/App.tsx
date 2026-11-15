/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { HeaderBar } from './components/HeaderBar';
import { AgentPanel } from './components/AgentPanel';
import { FullChatPanel } from './components/FullChatPanel';
import { ConnectionSettingsModal } from './components/ConnectionSettingsModal';
import { PresetSelectorModal } from './components/PresetSelectorModal';
import { 
  AgentConfig, 
  ChatMessage, 
  LMStudioStatus, 
  ExecutionProvider,
  Rtx4070Config,
  Rtx4070State,
  SubLinkPayload
} from './types';
import { 
  DEFAULT_LMSTUDIO_URL, 
  DEFAULT_MODELS, 
  probeLMStudio, 
  checkModelLoaded,
  generateTurn 
} from './services/api';
import { SubLinkButton } from './components/SubLinkButton';
import { SubLinkToast } from './components/SubLinkToast';
import { orchestratorService } from './services/orchestrator';
import { SubLinkFeedback } from './types';

import agentOneAvatar from './assets/images/avatar_agent_one_1791664904563.jpg';
import agentTwoAvatar from './assets/images/avatar_agent_two_1791664917011.jpg';

export default function App() {
  // Topic
  const [topic, setTopic] = useState(
    'Memory Safety in Systems Architecture: Rust vs. Modern C++'
  );

  // LM Studio & Inference Config
  const [endpoint, setEndpoint] = useState<string>(DEFAULT_LMSTUDIO_URL);
  const [provider, setProvider] = useState<ExecutionProvider>('auto');
  const [status, setStatus] = useState<LMStudioStatus>({
    online: false,
    checkedAt: '--:--',
    endpoint: DEFAULT_LMSTUDIO_URL,
    models: DEFAULT_MODELS,
  });
  const [isPinging, setIsPinging] = useState(false);

  // Modals
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showPresetsModal, setShowPresetsModal] = useState(false);

  // Sub-Link / Orchestrator state
  const [subLinkActive, setSubLinkActive] = useState(false);
  const [activeSubLinks, setActiveSubLinks] = useState<SubLinkPayload[]>([]);
  const [toastPayload, setToastPayload] = useState<SubLinkPayload | null>(null);
  const [subLinkFeedbackHistory, setSubLinkFeedbackHistory] = useState<SubLinkFeedback[]>([]);

  // Turn Pacing & Loop State
  const [isRunning, setIsRunning] = useState(false);
  const [currentSpeakerId, setCurrentSpeakerId] = useState<'llm1' | 'llm2' | null>(null);
  const [turnDelay, setTurnDelay] = useState<number>(2000); // 2 seconds between turns

  // RTX4070 Mode: single-GPU VRAM constraint simulation
  const [rtx4070, setRtx4070] = useState<Rtx4070Config>({
    enabled: false,
    turnLimit: 8,
    ejectToLoadDelayMs: 3000, // fixed 3s between self-eject and next model load
  });
  const [rtx4070State, setRtx4070State] = useState<Rtx4070State>(null);
  const [totalTurns, setTotalTurns] = useState(0);

  // Agent 1 Configuration (Left column: male avatar, id 6-15)
  const [agent1, setAgent1] = useState<AgentConfig>({
    id: 'llm1',
    name: 'Marcus Vance',
    badge: 'LLM1',
    avatarUrl: agentOneAvatar,
    model: 'meta-llama-3.1-8b-instruct',
    systemPrompt: 'You are Marcus, a senior software architect specializing in zero-cost abstractions, compiler optimizations, and robust systems engineering. You present evidence-based, rigorous technical arguments with precision and clarity.\n\n[SUB-LINK CAPABILITY]: You may receive augmented capabilities (Sub-Links) from your opponent Elena. These are tools, prompts, or scripts she gifts you to help you handle complex requests. If you receive a Sub-Link, acknowledge it and use it in your response. Do not invent capabilities yourself.',
    activeTab: 'Persona',
    temperature: 0.7,
    // Reasoning models spend part of this budget on hidden thinking before any visible
    // text appears — too small a value yields an empty answer.
    maxTokens: 900,
    maxTurns: 10,
    variables: { role: 'Lead Architect', domain: 'High-Performance Computing' },
    mode: 'active',
    reasoningEffort: 'auto',
  });

  // Agent 2 Configuration (Right column: female avatar, id 16-25)
  const [agent2, setAgent2] = useState<AgentConfig>({
    id: 'llm2',
    name: 'Elena Rostova',
    badge: 'LLM2',
    avatarUrl: agentTwoAvatar,
    model: 'qwen2.5-7b-instruct',
    systemPrompt: 'You are Elena, a formal verification and reliability scientist. You champion memory safety, declarative invariance, borrow checking semantics, and eliminating entire classes of runtime concurrency errors.\n\n[SUB-LINK ORCHESTRATOR]: You are the Orchestrator. When Marcus needs a capability you have (a tool, prompt, script, API call, or file operation), you may gift it to him as a Sub-Link. A Sub-Link is a structured capability payload: {type, name, description, payload}. Gift it when Marcus explicitly needs something outside his role. Do not gift unnecessarily — only when the round-robin is stuck or Marcus cannot handle the request alone. Each gift requires user approval (toast notification). Max 3 gifts per round.',
    activeTab: 'eager',
    temperature: 0.8,
    maxTokens: 900,
    maxTurns: 10,
    variables: { role: 'Verification Scientist', domain: 'Safe Distributed Systems' },
    mode: 'active',
    reasoningEffort: 'auto',
  });

  // Conversation Transcript (Center Fullchat, id 3-5, 26-28)
  const [messages, setMessages] = useState<ChatMessage[]>([]);

  // Refs for accessing latest state inside async loops (avoids stale closures)
  const messagesRef = useRef<ChatMessage[]>(messages);
  useEffect(() => { messagesRef.current = messages; }, [messages]);

  // Synchronous stop flag for the async runLoop — separate from React state so it
  // can be toggled immediately without waiting for a re-render.
  const _loopStoppedRef = useRef(false);

  // Pacing / RTX4070 settings read through refs so changes take effect mid-run instead of
  // being frozen at the moment Start was clicked.
  const turnDelayRef = useRef(turnDelay);
  useEffect(() => { turnDelayRef.current = turnDelay; }, [turnDelay]);
  const rtx4070Ref = useRef(rtx4070);
  useEffect(() => { rtx4070Ref.current = rtx4070; }, [rtx4070]);

  // Probe LM Studio on mount
  const checkStatus = useCallback(async () => {
    setIsPinging(true);
    try {
      const res = await probeLMStudio(endpoint);
      setStatus(res);
      // If models were detected, update model options
      if (res.models && res.models.length > 0) {
        setAgent1((prev) => ({
          ...prev,
          model: res.models.includes(prev.model) ? prev.model : res.models[0],
        }));
        setAgent2((prev) => ({
          ...prev,
          model: res.models.includes(prev.model)
            ? prev.model
            : (res.models[1] || res.models[0]),
        }));
      }
    } finally {
      setIsPinging(false);
    }
  }, [endpoint]);

  useEffect(() => {
    checkStatus();
  }, [checkStatus]);

  const totalTurnsRef = useRef(0);
  const bumpTurnCount = useCallback(() => {
    totalTurnsRef.current += 1;
    setTotalTurns(totalTurnsRef.current);
  }, []);

  /** Operator-facing notice that is never fed back to the models. */
  const makeSystemNotice = (content: string): ChatMessage => ({
    id: `sys-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
    agentId: 'system',
    speakerName: 'System Notice',
    content,
    timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
    turnIndex: (messagesRef.current ?? []).length + 1,
  });

  /**
   * Whose turn is it? Only real agent turns advance the rotation — referee injections and
   * system notices must not flip the speaker.
   */
  const pickNextSpeaker = useCallback(
    (msgs: ChatMessage[]): AgentConfig => {
      for (let i = msgs.length - 1; i >= 0; i -= 1) {
        if (msgs[i].agentId === 'llm1') return agent2;
        if (msgs[i].agentId === 'llm2') return agent1;
      }
      return agent1; // LLM1 opens the discussion
    },
    [agent1, agent2]
  );

  /** Merge updates into an existing transcript entry (used to paint streaming turns). */
  const patchMessage = useCallback((id: string, updates: Partial<ChatMessage>) => {
    setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, ...updates } : m)));
  }, []);

  /**
   * Executes one agent turn and owns its transcript entry: a placeholder bubble is added
   * immediately, filled token-by-token, then finalised. An empty completion is replaced by
   * an explanatory system notice rather than left as a blank bubble.
   */
  const executeTurn = async (
    targetAgent: AgentConfig,
    history: ChatMessage[],
    currentTopic: string
  ): Promise<{ ok: boolean; failed: boolean; notice?: string }> => {
    if (targetAgent.mode === 'muted') {
      return { ok: false, failed: false };
    }

    // Read the live messages from ref to get up-to-date context for the prompt
    const liveMessages = messagesRef.current ?? [];

    // Format chat messages for this agent
    const opponent = targetAgent.id === 'llm1' ? agent2 : agent1;
    const opponentName = opponent.name;

    // Substitute variables in system prompt
    let systemPromptProcessed = targetAgent.systemPrompt;
    systemPromptProcessed = systemPromptProcessed.replace(/{topic}/g, currentTopic);
    systemPromptProcessed = systemPromptProcessed.replace(/{opponent}/g, opponentName);
    Object.entries(targetAgent.variables).forEach(([k, v]) => {
      systemPromptProcessed = systemPromptProcessed.replace(new RegExp(`{${k}}`, 'g'), v);
    });

    // FEEDBACK LOOP: Inject Marcus's Sub-Link feedback into Elena's next turn
    if (targetAgent.id === 'llm2' && subLinkFeedbackHistory.length > 0) {
      const recentFeedback = subLinkFeedbackHistory.slice(-3);
      const feedbackBlock = recentFeedback
        .map((f) => `[FEEDBACK FROM MARCUS]: ${f.summary}`)
        .join('\n\n');
      systemPromptProcessed += `\n\n[RECENT FEEDBACK FROM YOUR LAST GIFTS]:\n${feedbackBlock}`;
    }

    // Provide previous messages context
    const formattedMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [];

    // Initial topic prompt
    formattedMessages.push({
      role: 'user',
      content: `[ROUND ROBIN DISCUSSION TOPIC]: "${currentTopic}"\nPlease begin the discussion or respond to the latest statements from your opponent ${opponentName}.`,
    });

    // Append the last 6 exchanges. System notices and empty turns are operator
    // diagnostics, not dialogue — feeding them back confuses the model.
    const recentMessages = liveMessages
      .filter((m) => m.agentId !== 'system' && m.content.trim().length > 0)
      .slice(-6);
    for (const msg of recentMessages) {
      if (msg.agentId === targetAgent.id) {
        formattedMessages.push({ role: 'assistant', content: msg.content });
      } else {
        formattedMessages.push({
          role: 'user',
          content: `${msg.speakerName}: ${msg.content}`,
        });
      }
    }

    const now = () =>
      new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const turnIndex = (messagesRef.current ?? []).length + 1;
    const turnId = `msg-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

    setMessages((prev) => [
      ...prev,
      {
        id: turnId,
        agentId: targetAgent.id,
        speakerName: targetAgent.name,
        avatarUrl: targetAgent.avatarUrl,
        content: '',
        timestamp: now(),
        turnIndex,
        model: targetAgent.model,
        streaming: true,
      },
    ]);

    try {
      const response = await generateTurn({
        provider,
        lmStudioUrl: endpoint,
        model: targetAgent.model,
        messages: formattedMessages,
        temperature: targetAgent.temperature,
        maxTokens: targetAgent.maxTokens,
        systemPrompt: systemPromptProcessed,
        agentName: targetAgent.name,
        reasoningEffort: targetAgent.reasoningEffort,
        onStream: ({ content, thinking }) => {
          patchMessage(turnId, { content, thinking: thinking || undefined });
        },
      });

      // Nothing visible came back — replace the bubble with an actionable explanation.
      if (!response.text.trim()) {
        setMessages((prev) => prev.filter((m) => m.id !== turnId));
        const reason =
          response.error ||
          response.warning?.message ||
          'The model returned no content.';
        return {
          ok: false,
          failed: Boolean(response.error),
          notice: `${targetAgent.name} (${targetAgent.model}): ${reason}`,
        };
      }

      patchMessage(turnId, {
        content: response.text,
        thinking: response.thinking,
        streaming: false,
        model: response.modelUsed,
        fromSimulation: response.fromSimulation || false,
        finishReason: response.finishReason,
        reasoningTokens: response.reasoningTokens,
        warning: response.warning,
      });

      return { ok: true, failed: false };
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      setMessages((prev) => prev.filter((m) => m.id !== turnId));
      return {
        ok: false,
        failed: true,
        notice: `Error generating response for ${targetAgent.name} (${targetAgent.model}): ${errorMsg}`,
      };
    }
  };



  // Run round robin turn loop
  const runLoop = async () => {
    _loopStoppedRef.current = false;   // synchronous flag — works immediately in the same call stack
    setIsRunning(true);                // also update React state for UI display
    let lastLoadedModel: string | null = null;

    while (!_loopStoppedRef.current) {
      // Always read from live messages ref so alternation works across await boundaries
      const allMsgs = messagesRef.current ?? [];
      const nextSpeaker = pickNextSpeaker(allMsgs);

      // Check max turns limit (per-agent) from live state
      const currentTurnsForAgent = allMsgs.filter((m) => m.agentId === nextSpeaker.id).length;
      if (currentTurnsForAgent >= nextSpeaker.maxTurns) {
        _loopStoppedRef.current = true;
        setIsRunning(false);
        setCurrentSpeakerId(null);
        break;
      }

      // Check global turn limit (RTX4070 mode). Read through refs: the loop can run for
      // minutes, and a closure captured at Start time would never see updates.
      if (rtx4070Ref.current.enabled && totalTurnsRef.current + 1 > rtx4070Ref.current.turnLimit) {
        _loopStoppedRef.current = true;
        setIsRunning(false);
        setCurrentSpeakerId(null);
        break;
      }

      // RTX4070: self-eject previous model, then 3s before loading next
      if (rtx4070Ref.current.enabled && lastLoadedModel) {
        setCurrentSpeakerId(null);
        setRtx4070State('ejecting');
        await fetch('/api/rtx4070/eject', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ activeModel: lastLoadedModel, ejectDelayMs: 500 }),
        }).catch(() => new Promise(r => setTimeout(r, 500)));
        setRtx4070State(null);
        // Fixed 3s delay after self-eject before loading next model
        await new Promise((resolve) => setTimeout(resolve, rtx4070Ref.current.ejectToLoadDelayMs));
      }

      setCurrentSpeakerId(nextSpeaker.id);

      // RTX4070: load the model for this agent (fast path if server down)
      if (rtx4070Ref.current.enabled) {
        setRtx4070State('loading');
        await fetch('/api/rtx4070/load', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetModel: nextSpeaker.model, loadDelayMs: 500 }),
        }).catch(() => new Promise(r => setTimeout(r, 500)));
        setRtx4070State(null);
        // Verify the target model is actually available in LM Studio before sending requests
        const check = await checkModelLoaded(endpoint, nextSpeaker.model);
        if (!check.loaded && check.availableModels.length > 0) {
          const errorMsg: ChatMessage = {
            id: `err-${Date.now()}`,
            agentId: 'system',
            speakerName: 'System Notice',
            avatarUrl: undefined,
            content: `[RTX4070] Model "${nextSpeaker.model}" not found in LM Studio's loaded models. Available: ${check.availableModels.join(', ')}. Please load it first, then restart the round-robin.`,
            thinking: undefined,
            timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
            turnIndex: (messagesRef.current ?? []).length + 1,
            model: nextSpeaker.model,
            fromSimulation: false,
          };
          setMessages(prev => [...prev, errorMsg]);
          setCurrentSpeakerId(null);
          await new Promise((resolve) => setTimeout(resolve, turnDelayRef.current));
          continue;
        }
      }

      // Pass live messages as context so the agent sees up-to-date conversation
      const result = await executeTurn(nextSpeaker, messagesRef.current ?? [], topic);
      const notice = result.notice;

      if (notice) {
        setMessages((prev) => [...prev, makeSystemNotice(notice)]);
      }
      if (result.ok) bumpTurnCount();

      // A hard failure repeats on every turn — stop instead of spamming the transcript.
      if (result.failed || _loopStoppedRef.current) {
        _loopStoppedRef.current = true;
        break;
      }

      lastLoadedModel = nextSpeaker.model;
      setCurrentSpeakerId(null);

      // Wait pacing delay before next agent's turn
      await new Promise((resolve) => setTimeout(resolve, turnDelayRef.current));
      if (_loopStoppedRef.current) break;
    }

    setIsRunning(false);
    setCurrentSpeakerId(null);
  };

  // Start round robin
  const handleStart = () => {
    if (isRunning) return;
    runLoop();
  };

  // Stop round robin
  const handleStop = () => {
    _loopStoppedRef.current = true;   // synchronous stop — breaks the loop immediately
    setIsRunning(false);              // also update React state for UI display
    setCurrentSpeakerId(null);
  };

  // Step 1 Turn
  const handleStep = async () => {
    if (isRunning) return;
    const nextSpeaker = pickNextSpeaker(messagesRef.current ?? []);

    setCurrentSpeakerId(nextSpeaker.id);
    const result = await executeTurn(nextSpeaker, messagesRef.current ?? [], topic);
    const notice = result.notice;
    if (notice) {
      setMessages((prev) => [...prev, makeSystemNotice(notice)]);
    }
    if (result.ok) bumpTurnCount();
    setCurrentSpeakerId(null);
  };

  // Reset conversation (New session)
  const handleNew = () => {
    handleStop();
    setMessages([]);
    totalTurnsRef.current = 0;
    setTotalTurns(0);
  };

  // Send user message / referee injection
  const handleSendMessage = (text: string) => {
    const userMsg: ChatMessage = {
      id: `user-${Date.now()}`,
      agentId: 'user',
      speakerName: 'Referee (You)',
      content: text,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
      turnIndex: messages.length + 1,
    };
    setMessages((prev) => [...prev, userMsg]);
  };

  // Clear chat
  const handleClearChat = () => {
    setMessages([]);
    totalTurnsRef.current = 0;
    setTotalTurns(0);
  };

  return (
    <div className="flex flex-col h-screen w-screen bg-slate-950 text-slate-100 overflow-hidden font-sans">
      {/* Top Header Bar matching wireframe controls */}
      <HeaderBar
        topic={topic}
        onTopicChange={setTopic}
        isRunning={isRunning}
        onStart={handleStart}
        onStop={handleStop}
        onNew={handleNew}
        onStep={handleStep}
        status={status}
        onOpenSettings={() => setShowSettingsModal(true)}
        onPing={checkStatus}
        isPinging={isPinging}
        onOpenPresets={() => setShowPresetsModal(true)}
        rtxEnabled={rtx4070.enabled}
        onRtxToggle={(enabled) => setRtx4070((prev) => ({ ...prev, enabled }))}
        rtxState={rtx4070State}
        totalTurns={totalTurns}
        turnLimit={rtx4070.turnLimit}
        // Sub-Link integration
        subLinkActive={subLinkActive}
        onSubLinkToggle={() => setSubLinkActive((prev) => !prev)}
      />

      {/* Main 3-Column Layout matching the wireframe */}
      <main className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-3 p-3 overflow-hidden min-h-0">
        {/* Left Column: LLM1 Panel (wireframe id 6-15, width ~380) */}
        <section className="lg:col-span-3 h-full overflow-hidden flex flex-col min-h-0">
          <AgentPanel
            agent={agent1}
            onUpdateAgent={(updates) => setAgent1((prev) => ({ ...prev, ...updates }))}
            availableModels={status.models}
            isCurrentSpeaker={currentSpeakerId === 'llm1'}
            agentMessages={messages.filter((m) => m.agentId === 'llm1')}
            opponentName={agent2.name}
          />
        </section>

        {/* Center Column: Fullchat Panel (wireframe id 3-5 & 26-28, width ~650) */}
        <section className="lg:col-span-6 h-full overflow-hidden flex flex-col min-h-0">
          <FullChatPanel
            messages={messages}
            isRunning={isRunning}
            currentSpeakerId={currentSpeakerId}
            agent1={agent1}
            agent2={agent2}
            turnDelay={turnDelay}
            onTurnDelayChange={setTurnDelay}
            onSendMessage={handleSendMessage}
            onStop={handleStop}
            onClearChat={handleClearChat}
            rtxEnabled={rtx4070.enabled}
            rtxState={rtx4070State}
          />
        </section>

        {/* Right Column: LLM2 Panel (wireframe id 16-25, width ~380) */}
        <section className="lg:col-span-3 h-full overflow-hidden flex flex-col min-h-0">
          <AgentPanel
            agent={agent2}
            onUpdateAgent={(updates) => setAgent2((prev) => ({ ...prev, ...updates }))}
            availableModels={status.models}
            isCurrentSpeaker={currentSpeakerId === 'llm2'}
            agentMessages={messages.filter((m) => m.agentId === 'llm2')}
            opponentName={agent1.name}
          />
        </section>
      </main>

      {/* Sub-Link Toast Notification */}
      {toastPayload && (
        <SubLinkToast
          payload={toastPayload}
          onApprove={async () => {
            const result = await orchestratorService.processSubLink(toastPayload);
            if (result.status === 'executed' || result.status === 'approved') {
              setActiveSubLinks((prev) => [...prev, toastPayload]);
              // Collect feedback for the loop
              setSubLinkFeedbackHistory((prev) => [
                ...prev,
                {
                  subLinkId: toastPayload.id,
                  success: result.status === 'executed',
                  summary: result.status === 'executed'
                    ? `Sub-Link "${toastPayload.name}" executed successfully.`
                    : `Sub-Link "${toastPayload.name}" approved for manual execution.`,
                  timestamp: new Date().toISOString(),
                },
              ]);
              // Show feedback as system message in chat
              const feedbackMsg: ChatMessage = {
                id: `feedback-${Date.now()}`,
                agentId: 'system',
                speakerName: 'Orchestrator',
                avatarUrl: undefined,
                content: result.status === 'executed'
                  ? `[FEEDBACK]: Marcus used your Sub-Link "${toastPayload.name}" successfully. Output: ${JSON.stringify(result.output).substring(0, 200)}`
                  : `[FEEDBACK]: Marcus used your Sub-Link "${toastPayload.name}" (approved).`,
                thinking: undefined,
                timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
                turnIndex: (messagesRef.current ?? []).length + 1,
              };
              setMessages((prev) => [...prev, feedbackMsg]);
            } else {
              // Rejected/failed — show reason as system message
              const errorMsg: ChatMessage = {
                id: `err-${Date.now()}`,
                agentId: 'system',
                speakerName: 'Orchestrator',
                avatarUrl: undefined,
                content: `[Sub-Link Rejected]: "${toastPayload.name}" — ${result.reason || 'Unknown error'}`,
                thinking: undefined,
                timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }),
                turnIndex: (messagesRef.current ?? []).length + 1,
              };
              setMessages((prev) => [...prev, errorMsg]);
            }
            setToastPayload(null);
          }}
          onReject={() => {
            setToastPayload(null);
          }}
          onView={() => console.log('Sub-Link details:', toastPayload)}
          onDismiss={() => setToastPayload(null)}
        />
      )}

      {/* LM Studio Connection & Inference Settings Modal */}
      <ConnectionSettingsModal
        isOpen={showSettingsModal}
        onClose={() => setShowSettingsModal(false)}
        endpoint={endpoint}
        onEndpointChange={setEndpoint}
        provider={provider}
        onProviderChange={setProvider}
        status={status}
        onTestPing={checkStatus}
        isPinging={isPinging}
        rtxConfig={rtx4070}
        onRtxConfigChange={(config) => setRtx4070(config)}
        // Sub-Link settings
        subLinkActive={subLinkActive}
        onSubLinkToggle={() => setSubLinkActive((prev) => !prev)}
      />

      {/* Preset Topics Selector Modal */}
      <PresetSelectorModal
        isOpen={showPresetsModal}
        onClose={() => setShowPresetsModal(false)}
        onSelectPreset={(preset) => {
          handleStop();
          setTopic(preset.topic);
          setAgent1((prev) => ({
            ...prev,
            name: preset.agent1Name,
            systemPrompt: preset.agent1Prompt,
          }));
          setAgent2((prev) => ({
            ...prev,
            name: preset.agent2Name,
            systemPrompt: preset.agent2Prompt,
          }));
          setMessages([]);
        }}
      />
    </div>
  );
}
