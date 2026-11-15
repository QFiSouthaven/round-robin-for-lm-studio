/**
 * Sub-Link Button — the one button in the HeaderBar.
 *
 * One click activates/deactivates the Sub-Link system.
 * No modal, no panel, no flow. Just a button.
 */

import React from 'react';
import { Zap } from 'lucide-react';

interface SubLinkButtonProps {
  isActive: boolean;
  onToggle: () => void;
}

export const SubLinkButton: React.FC<SubLinkButtonProps> = ({ isActive, onToggle }) => {
  return (
    <button
      onClick={onToggle}
      title={isActive ? 'Sub-Link system active — LLM2 can gift capabilities to LLM1' : 'Sub-Link system inactive'}
      className={`px-2 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1 transition-all shrink-0 border ${
        isActive
          ? 'bg-amber-950/60 border-amber-700/60 text-amber-300'
          : 'bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-white border-slate-700'
      }`}
    >
      <Zap className={`w-3.5 h-3.5 ${isActive ? 'text-amber-400' : ''}`} />
      <span className="hidden sm:inline">Sub-Link</span>
    </button>
  );
};
