import { useState, type SyntheticEvent } from 'react';
import { authInit } from './api/auth';
import { failureOfEnvelope, failureOfThrown, type Failure } from './api/failure';
import { shortId } from './format';
import { postAssistantTurn, postProposalsIdConfirm } from './generated/api';
import {
  ErrorEnvelopeErrorCode,
  ProposalViewKind,
  ProposalViewStatus,
  TurnInputMessagesItemRole,
  TurnResultStoppedBy,
  type ProposalReceipt,
  type ProposalView,
  type TurnInputMessagesItem,
  type TurnResult,
} from './generated/model';
import { ErrorBox } from './ui';

// Limits come from apps/api/openapi.json via vite.config.ts.
const MAX_HISTORY = __TURN_MAX_MESSAGES__;
const MAX_CONTENT = __TURN_MAX_CONTENT__;

interface Turn {
  user: string;
  result: TurnResult;
}

type Outcome = { receipt: ProposalReceipt } | { failure: Failure };

function historyOf(turns: readonly Turn[], next: string): TurnInputMessagesItem[] {
  const all: TurnInputMessagesItem[] = turns.flatMap((t) => {
    const user: TurnInputMessagesItem = { role: TurnInputMessagesItemRole.user, content: t.user };
    // An empty reply cannot be sent back (content must be non-empty).
    return t.result.reply === '' ? [user] : [user, { role: TurnInputMessagesItemRole.assistant, content: t.result.reply.slice(0, MAX_CONTENT) }];
  });
  const tail = [...all, { role: TurnInputMessagesItemRole.user, content: next }].slice(-MAX_HISTORY);
  return tail[0]?.role === TurnInputMessagesItemRole.assistant ? tail.slice(1) : tail;
}

function statusOf(p: ProposalView, outcome: Outcome | undefined): ProposalViewStatus {
  if (outcome === undefined) return p.status;
  if ('receipt' in outcome) return ProposalViewStatus.applied;
  if (outcome.failure.code === ErrorEnvelopeErrorCode.PROPOSAL_EXPIRED) return ProposalViewStatus.expired;
  if (outcome.failure.code === ErrorEnvelopeErrorCode.PROPOSAL_CONFLICT) return ProposalViewStatus.conflicted;
  return p.status;
}

function Receipt({ receipt }: { receipt: ProposalReceipt }) {
  return 'changed' in receipt ? (
    <>Applied. Settings version {receipt.version}, changed: {receipt.changed.join(', ') || 'nothing'}</>
  ) : (
    <>Applied. Order {shortId(receipt.orderId)}: {receipt.fromStatus} to {receipt.toStatus}, version {receipt.version}, event {shortId(receipt.eventId)}</>
  );
}

function Proposal({ proposal, outcome, busy, onConfirm }: { proposal: ProposalView; outcome: Outcome | undefined; busy: boolean; onConfirm: () => void }) {
  const status = statusOf(proposal, outcome);
  const { preview } = proposal;
  return (
    <div className="proposal">
      <div className="row between">
        <strong>Proposed change</strong>
        <span className={`badge p-${status}`}>{status}</span>
      </div>
      <ul>
        {preview.kind === ProposalViewKind.settings_patch ? (
          preview.changes.map((c) => <li key={c.field}>{c.display}</li>)
        ) : (
          <li>
            {preview.action} order {shortId(preview.orderId)}: {preview.fromStatus} to {preview.toStatus}
          </li>
        )}
      </ul>
      <button type="button" className="primary" disabled={busy || status !== ProposalViewStatus.pending} onClick={onConfirm}>
        Confirm
      </button>
      <div aria-live="polite">
        {outcome !== undefined && ('receipt' in outcome ? <div className="notice notice-ok"><Receipt receipt={outcome.receipt} /></div> : <ErrorBox failure={outcome.failure} />)}
      </div>
    </div>
  );
}

export function Assistant() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, Outcome>>(new Map());
  const [confirming, setConfirming] = useState<string | null>(null);

  async function send(e: SyntheticEvent) {
    e.preventDefault();
    const message = text.trim();
    if (message === '') return;
    setSending(true);
    setFailure(null);
    try {
      const res = await postAssistantTurn({ messages: historyOf(turns, message) }, authInit());
      if (res.status === 200) {
        setTurns([...turns, { user: message, result: res.data }]);
        setText('');
      } else setFailure(failureOfEnvelope(res.data));
    } catch {
      setFailure(failureOfThrown());
    } finally {
      setSending(false);
    }
  }

  async function confirm(id: string) {
    setConfirming(id);
    let outcome: Outcome;
    try {
      const res = await postProposalsIdConfirm(id, authInit());
      outcome = res.status === 200 ? { receipt: res.data.receipt } : { failure: failureOfEnvelope(res.data) };
    } catch {
      outcome = { failure: failureOfThrown() };
    }
    setOutcomes((prev) => new Map(prev).set(id, outcome));
    setConfirming(null);
  }

  return (
    <div className="stack">
      <h2>Assistant</h2>
      <ol className="chat" aria-label="Conversation">
        {turns.map((t, i) => (
          <li key={i} className="stack">
            <p className="bubble user">{t.user}</p>
            <div className="bubble bot">
              <p>{t.result.reply === '' ? '(no reply)' : t.result.reply}</p>
              <p className="muted">Model: <code>{t.result.model}</code>{t.result.fallbackUsed ? ' (fallback)' : ''}</p>
              {t.result.stoppedBy !== TurnResultStoppedBy.model && <p className="notice notice-warn">Stopped by: {t.result.stoppedBy}</p>}
              {t.result.proposals.map((p) => (
                <Proposal key={p.id} proposal={p} outcome={outcomes.get(p.id)} busy={confirming !== null} onConfirm={() => void confirm(p.id)} />
              ))}
              {t.result.steps.length > 0 && (
                <details>
                  <summary>Steps ({t.result.steps.length})</summary>
                  {t.result.steps.map((s, j) => (
                    <div key={j} className="step">
                      <div><code>{s.tool}</code> <span className={s.ok ? 'ok' : 'bad'}>{s.ok ? 'ok' : 'failed'}</span></div>
                      <div className="muted">Input</div>
                      <pre>{JSON.stringify(s.input, null, 2)}</pre>
                      <div className="muted">Output</div>
                      <pre>{JSON.stringify(s.output, null, 2)}</pre>
                    </div>
                  ))}
                </details>
              )}
            </div>
          </li>
        ))}
      </ol>
      {failure !== null && <ErrorBox failure={failure} />}
      <form onSubmit={(e) => void send(e)} className="row compose">
        <label className="field grow">
          <span>Message</span>
          <textarea rows={2} maxLength={MAX_CONTENT} value={text} onChange={(e) => { setText(e.target.value); }} />
        </label>
        <button type="submit" className="primary" disabled={sending || text.trim() === ''}>
          {sending ? 'Sending' : 'Send'}
        </button>
      </form>
    </div>
  );
}
