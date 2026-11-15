import React from 'react';
import { X, Sparkles, Swords, Cpu, Atom, ShieldAlert, ArrowRight } from 'lucide-react';

interface PresetTopic {
  title: string;
  category: string;
  topic: string;
  agent1Name: string;
  agent1Role: string;
  agent1Prompt: string;
  agent2Name: string;
  agent2Role: string;
  agent2Prompt: string;
}

const PRESET_TOPICS: PresetTopic[] = [
  {
    title: 'Rust vs. Modern C++',
    category: 'Systems Programming',
    topic: 'Memory safety guarantees of Rust vs. Zero-cost abstractions and ecosystem maturity of Modern C++23',
    agent1Name: 'Ferris (Rustacean)',
    agent1Role: 'Rust Advocate',
    agent1Prompt: 'You are an ardent advocate for Rust. Argue with depth on borrow checking, safe concurrency, algebraic data types, package management with Cargo, and eliminating memory vulnerabilities.',
    agent2Name: 'Bjarne (C++ Architect)',
    agent2Role: 'C++ Systems Lead',
    agent2Prompt: 'You are a pragmatic C++ architect. Highlight decades of optimized legacy infrastructure, template metaprogramming flexibility, modern smart pointers, RAII, and zero-overhead performance.',
  },
  {
    title: 'The AGI Scaling Debate',
    category: 'Artificial Intelligence',
    topic: 'Will current autoregressive LLM scaling achieve general intelligence, or is a fundamental architectural paradigm shift required?',
    agent1Name: 'Dr. Scale (Connectionist)',
    agent1Role: 'Scaling Hypothesis',
    agent1Prompt: 'You argue that compute scaling, synthetic reasoning pipelines, RL with test-time compute, and multimodal foundation models will reach AGI without changing core transformers.',
    agent2Name: 'Dr. Neuro (Cognitive Scientist)',
    agent2Role: 'Neuro-Symbolic Skeptic',
    agent2Prompt: 'You argue that next-token prediction lacks grounded world models, genuine causal reasoning, and embodied sensory grounding, asserting that transformers will hit an asymptotic ceiling.',
  },
  {
    title: 'Microservices vs. Modular Monolith',
    category: 'Software Architecture',
    topic: 'Should high-growth technology companies start with microservices or modular monoliths in cloud-native environments?',
    agent1Name: 'Micro-Architect',
    agent1Role: 'Distributed Systems Advocate',
    agent1Prompt: 'You emphasize independent team deployment velocity, blast radius isolation, specialized tech stacks, and horizontal elasticity afforded by microservices.',
    agent2Name: 'Monolith-Pragmatist',
    agent2Role: 'Pragmatic Systems Builder',
    agent2Prompt: 'You expose the hidden network overhead, distributed tracing complexity, partial failures, and operational toll of microservices, making the case for a unified modular monolith.',
  },
  {
    title: 'Quantum Advantage Reality Check',
    category: 'Quantum Computing',
    topic: 'Is NISQ-era quantum computing on track to deliver commercial advantage over classical GPU tensor accelerators?',
    agent1Name: 'Qubit Theorist',
    agent1Role: 'Quantum Pioneer',
    agent1Prompt: 'You champion quantum supremacy breakthroughs, Shor and Grover algorithm implications, quantum chemistry simulation, and quantum error correction milestones.',
    agent2Name: 'Silicon Classicist',
    agent2Role: 'HPC & Classical Architect',
    agent2Prompt: 'You counter with the exponential advancements in GPU tensor cores, classical tensor network approximations, cryogenic dilution refrigerator overhead, and coherence decoherence challenges.',
  },
];

interface PresetSelectorModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSelectPreset: (preset: PresetTopic) => void;
}

export const PresetSelectorModal: React.FC<PresetSelectorModalProps> = ({
  isOpen,
  onClose,
  onSelectPreset,
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 w-full max-w-2xl shadow-2xl space-y-4">
        <div className="flex items-center justify-between border-b border-slate-800 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h3 className="font-bold text-slate-100 text-sm">Round Robin Debate Presets</h3>
              <p className="text-[11px] text-slate-400">Select a curated prompt & paired personas</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 max-h-[60vh] overflow-y-auto pr-1">
          {PRESET_TOPICS.map((preset) => (
            <button
              key={preset.title}
              onClick={() => {
                onSelectPreset(preset);
                onClose();
              }}
              className="p-3.5 rounded-xl bg-slate-950/60 border border-slate-800 hover:border-sky-500/80 hover:bg-slate-950 transition-all text-left flex flex-col justify-between group"
            >
              <div>
                <div className="flex items-center justify-between gap-2 mb-1">
                  <span className="font-bold text-xs text-white group-hover:text-sky-300 transition-colors">
                    {preset.title}
                  </span>
                  <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-slate-800 text-slate-400">
                    {preset.category}
                  </span>
                </div>
                <p className="text-xs text-slate-400 line-clamp-2 leading-relaxed mb-3">
                  {preset.topic}
                </p>
              </div>

              <div className="pt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] font-mono text-slate-400">
                <span className="truncate max-w-[100px] text-sky-400">{preset.agent1Name}</span>
                <span className="text-slate-600">vs</span>
                <span className="truncate max-w-[100px] text-indigo-400">{preset.agent2Name}</span>
                <ArrowRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-sky-400 group-hover:translate-x-0.5 transition-all ml-1 shrink-0" />
              </div>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};
