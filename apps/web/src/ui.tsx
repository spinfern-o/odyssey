import type { ReactNode } from 'react';
import { ErrorEnvelopeErrorCode } from './generated/model';
import type { Failure } from './api/failure';

export function ErrorBox({ failure, onReload }: { failure: Failure; onReload?: () => void }) {
  const stale = failure.code === ErrorEnvelopeErrorCode.STALE_VERSION;
  return (
    <div className="notice notice-error" role="alert">
      <strong className="code">{failure.code}</strong>
      <span>{stale ? 'Changed elsewhere, reload' : failure.message}</span>
      {stale && onReload !== undefined && (
        <button type="button" onClick={onReload}>
          Reload
        </button>
      )}
      {stale && <span className="muted">{failure.message}</span>}
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}
