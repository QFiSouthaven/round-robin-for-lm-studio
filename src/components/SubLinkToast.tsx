/**
 * Sub-Link Toast — the user notification for Sub-Link payloads.
 *
 * A toast notification (not a modal, not a panel) that shows
 * when a Sub-Link is created. The user can Approve, Reject, or View Details.
 */

import React from 'react';
import { Zap, Check, X, Eye } from 'lucide-react';
import { SubLinkPayload } from '../types';

interface SubLinkToastProps {
  payload: SubLinkPayload;
  onApprove: () => void;
  onReject: () => void;
  onView: () => void;
  onDismiss: () => void;
}

export const SubLinkToast: React.FC<SubLinkToastProps> = ({
  payload,
  onApprove,
  onReject,
  onView,
  onDismiss,
}) => {
  return (
    <div className="fixed bottom-4 right-4 z-50 max-w-sm bg-slate-900 border border-slate-700 rounded-xl p-4 shadow-2xl">
      <div className="flex items-center gap-2 mb-2">
        <Zap className="w-4 h-4 text-amber-400" />
        <span className="font-semibold text-sm text-white">Sub-Link created by Elena</span>
        <button onClick={onDismiss} className="ml-auto text-slate-400 hover:text-white">
          ×
        </button>
      </div>

      <p className="text-xs text-slate-300 mb-3">
        <span className="font-mono text-amber-300">"{payload.name}"</span>
        {' — '}{payload.description}
      </p>

      <div className="flex gap-2">
        <button
          onClick={onApprove}
          className="flex-1 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-xs font-semibold flex items-center justify-center gap-1"
        >
          <Check className="w-3 h-3" />
          Approve
        </button>
        <button
          onClick={onReject}
          className="flex-1 px-3 py-1.5 bg-rose-600 hover:bg-rose-500 text-white rounded-lg text-xs font-semibold flex items-center justify-center gap-1"
        >
          <X className="w-3 h-3" />
          Reject
        </button>
        <button
          onClick={onView}
          className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-xs font-semibold flex items-center justify-center gap-1"
        >
          <Eye className="w-3 h-3" />
        </button>
      </div>
    </div>
  );
};
