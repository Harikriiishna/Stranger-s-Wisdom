import React, { useEffect } from 'react';
import { AlertTriangle, Check, X } from 'lucide-react';

export interface WorkspaceConfirmRequest {
  title: string;
  description: string;
  details?: string[];
  confirmLabel: string;
  tone?: 'primary' | 'danger';
  onConfirm: () => Promise<void> | void;
}

export function WorkspaceConfirmModal({
  request,
  busy,
  error,
  onCancel,
}: {
  request: WorkspaceConfirmRequest | null;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
}) {
  useEffect(() => {
    if (!request) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [request, busy, onCancel]);

  if (!request) return null;

  const isDanger = request.tone === 'danger';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="workspace-confirm-title"
    >
      <div className="w-full max-w-md rounded-3xl border border-slate-200 dark:border-indigo-950 bg-white dark:bg-[#0D1326] p-6 shadow-2xl space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                isDanger
                  ? 'bg-rose-500/12 text-rose-600 dark:text-rose-400'
                  : 'bg-cyan-500/12 text-cyan-600 dark:text-cyan-400'
              }`}
            >
              {isDanger ? (
                <AlertTriangle className="h-5 w-5" />
              ) : (
                <Check className="h-5 w-5" />
              )}
            </div>
            <div className="space-y-1">
              <h2
                id="workspace-confirm-title"
                className="text-base font-semibold text-slate-900 dark:text-white"
              >
                {request.title}
              </h2>
              <p className="text-sm leading-relaxed text-slate-600 dark:text-slate-300">
                {request.description}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            aria-label="Close confirmation dialog"
            className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {request.details && request.details.length > 0 && (
          <ul className="space-y-1.5 border-t border-b border-slate-200/80 dark:border-indigo-950/70 py-3 text-xs text-slate-600 dark:text-slate-300">
            {request.details.map((line, i) => (
              <li key={i} className="break-words">
                {line}
              </li>
            ))}
          </ul>
        )}

        {error && (
          <p className="text-xs text-rose-500" role="alert">
            {error}
          </p>
        )}

        <div className="flex items-center justify-end gap-2.5 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="min-h-[42px] rounded-xl border border-slate-200 dark:border-indigo-900 px-4 py-2 text-xs font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-indigo-950/60 disabled:opacity-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void request.onConfirm();
            }}
            className={`min-h-[42px] rounded-xl px-4 py-2 text-xs font-semibold disabled:opacity-50 cursor-pointer whitespace-nowrap ${
              isDanger
                ? 'bg-rose-600 text-white hover:bg-rose-500'
                : 'bg-cyan-600 dark:bg-cyan-500 text-white dark:text-slate-950 hover:bg-cyan-500'
            }`}
          >
            {busy ? 'Applying...' : request.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
