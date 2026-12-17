import { useCallback, useEffect, useState } from 'react';
import { authInit } from './api/auth';
import { failureOfEnvelope, failureOfThrown, type Failure } from './api/failure';
import { formatMoney, formatTime, pick, shortId } from './format';
import { getOrders, getOrdersId, postOrdersIdActions } from './generated/api';
import { GetOrdersStatus, type OrderActionCommandAction, type OrderDetail, type OrderSummary } from './generated/model';
import { ErrorBox, Field } from './ui';

const STATUSES = Object.values(GetOrdersStatus);

export function Orders() {
  const [filter, setFilter] = useState<GetOrdersStatus | undefined>(undefined);
  const [orders, setOrders] = useState<OrderSummary[] | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadList = useCallback(async (init: RequestInit) => {
    try {
      const res = await getOrders(filter === undefined ? undefined : { status: filter }, init);
      if (res.status === 200) setOrders(res.data);
      else setFailure(failureOfEnvelope(res.data));
    } catch {
      setFailure(failureOfThrown());
    }
  }, [filter]);

  const loadDetail = useCallback(async (id: string, init: RequestInit) => {
    try {
      const res = await getOrdersId(id, init);
      if (res.status === 200) setDetail(res.data);
      else setFailure(failureOfEnvelope(res.data));
    } catch {
      setFailure(failureOfThrown());
    }
  }, []);

  useEffect(() => {
    void loadList(authInit());
  }, [loadList]);

  useEffect(() => {
    if (selected !== null) void loadDetail(selected, authInit());
  }, [selected, loadDetail]);

  async function act(order: OrderDetail, action: OrderActionCommandAction) {
    const init = authInit(); // one token per handler: a tenant switch mid-flight must not re-aim follow-ups
    setBusy(true);
    setFailure(null);
    setResult(null);
    try {
      const res = await postOrdersIdActions(order.id, { action, expectedVersion: order.version }, init);
      if (res.status === 200) {
        setResult(`${action}: ${res.data.fromStatus} to ${res.data.toStatus}, version ${String(res.data.version)}`);
      } else setFailure(failureOfEnvelope(res.data));
      await Promise.all([loadList(init), loadDetail(order.id, init)]);
    } catch {
      setFailure(failureOfThrown());
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="split">
      <section className="stack" aria-label="Order list">
        <div className="row between">
          <h2>Orders</h2>
          <Field label="Status">
            <select value={filter ?? ''} onChange={(e) => { setFilter(pick(STATUSES, e.target.value)); }}>
              <option value="">all</option>
              {STATUSES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </Field>
        </div>
        {orders === null ? (
          <p className="muted">Loading orders</p>
        ) : orders.length === 0 ? (
          <p className="muted">No orders.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th scope="col">Order</th>
                <th scope="col">Status</th>
                <th scope="col">Mode</th>
                <th scope="col" className="num">Total</th>
                <th scope="col">Created</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((o) => (
                <tr key={o.id} aria-selected={selected === o.id}>
                  <th scope="row">
                    <button type="button" className="link" onClick={() => { setSelected(o.id); setResult(null); setFailure(null); }}>
                      {shortId(o.id)}
                    </button>
                  </th>
                  <td><span className={`badge s-${o.status}`}>{o.status}</span></td>
                  <td>{o.mode}</td>
                  <td className="num">{formatMoney(o.totalCents)}</td>
                  <td>{formatTime(o.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="stack" aria-label="Order detail">
        {detail === null || selected === null ? (
          <p className="muted">Select an order.</p>
        ) : (
          <>
            <div className="row between">
              <h2>Order {shortId(detail.id)}</h2>
              <span className={`badge s-${detail.status}`}>{detail.status}</span>
            </div>
            <p className="muted">{detail.mode} for {formatTime(detail.fulfillmentAt)}, version {detail.version}</p>
            <div className="row" role="group" aria-label="Order actions">
              {detail.allowedActions.length === 0 && <span className="muted">No actions available for a {detail.status} order.</span>}
              {detail.allowedActions.map((a) => (
                <button key={a} type="button" disabled={busy} onClick={() => void act(detail, a)}>
                  {a}
                </button>
              ))}
            </div>
            <div aria-live="polite">{result !== null && <div className="notice notice-ok">{result}</div>}</div>
            {failure !== null && <ErrorBox failure={failure} onReload={() => { const init = authInit(); void loadList(init); void loadDetail(detail.id, init); setFailure(null); }} />}
            <table>
              <thead>
                <tr><th scope="col">Item</th><th scope="col" className="num">Qty</th><th scope="col" className="num">Unit</th><th scope="col" className="num">Line</th></tr>
              </thead>
              <tbody>
                {detail.lines.map((l) => (
                  <tr key={l.menuItemId}>
                    <th scope="row">{l.itemName}</th>
                    <td className="num">{l.quantity}</td>
                    <td className="num">{formatMoney(l.unitPriceCents)}</td>
                    <td className="num">{formatMoney(l.lineTotalCents)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr><th scope="row" colSpan={3}>Subtotal</th><td className="num">{formatMoney(detail.subtotalCents)}</td></tr>
                <tr><th scope="row" colSpan={3}>Fee</th><td className="num">{formatMoney(detail.feeCents)}</td></tr>
                <tr><th scope="row" colSpan={3}>Total</th><td className="num">{formatMoney(detail.totalCents)}</td></tr>
              </tfoot>
            </table>
            <h3>Events</h3>
            <ol className="events">
              {detail.events.map((ev) => (
                <li key={`${ev.at}:${ev.toStatus}`}>
                  <span className="num">{formatTime(ev.at)}</span> {ev.fromStatus ?? 'new'} to {ev.toStatus} by {ev.actor}
                  {ev.proposalId !== null && <span className="muted"> (proposal)</span>}
                </li>
              ))}
            </ol>
          </>
        )}
        {detail === null && failure !== null && <ErrorBox failure={failure} />}
      </section>
    </div>
  );
}
