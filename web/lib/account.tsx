import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  ArrowDownLeft,
  ArrowUpRight,
  Check,
  ChevronRight,
  Copy,
  KeyRound,
  Plus,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import {
  api,
  failure,
  post,
  when,
  nanos,
  parseGram,
  money,
  GRAM,
  deviceText,
  reportCategories,
  type Device,
  type Diagnostic,
  type Me,
  type Nav,
  type OrderEvent,
} from "./api";
import { scopes } from "./auth";
import { Back, Item, Loading, Modal, Segments, Warning, useForm } from "./ui";
import { connect, send, address, chainName, type Transfer } from "./ton";

type Props = { me: Me; nav: Nav; refresh: () => Promise<void>; section: string; version: number };

type Entry = {
  id: number;
  entry: string;
  delta: number;
  held_delta: number;
  created_at: string;
  order_id: string | null;
};

type WalletData = { ledger: Entry[]; transfers: Transfer[]; treasury: string | null; sandbox: boolean };

type Agent = { id: string; name: string; scopes: string[]; budget: number; used: number; expires_at: string };

type Panel = { agents: Agent[]; url: string };

type RelatedCase = {
  target_name: string;
  category: string;
  reason: string;
  resolution: string | null;
  outcome: "upheld" | "dismissed" | null;
};

type Ticket = RelatedCase & {
  order_id: string;
  related: RelatedCase[];
  id: string;
  amount: number;
  status: string;
  task: string;
  events: OrderEvent[] | null;
};

function caseOutcome(outcome: RelatedCase["outcome"]): string {
  if (!outcome) return "На рассмотрении";

  return outcome === "upheld" ? "Нарушение подтверждено" : "Жалоба отклонена";
}

type Equipment = {
  id: string;
  alias: string;
  equipment: Diagnostic;
  hands: boolean;
  sphere: boolean;
  device: Device;
};

type Dashboard = {
  stats: { fees: number; orders: number; live: number };
  cases: Ticket[];
  providers: Equipment[];
};

const entryTitle: Record<string, string> = {
  sandbox: "Тестовое зачисление",
  hold: "Резерв",
  extension: "Продление",
  payout: "Выплата",
  refund: "Возврат",
  release: "Расчёт",
  deposit: "Пополнение",
  withdrawal: "Вывод средств",
};

const states: Record<string, string> = {
  pending: "В обработке",
  signing: "Ждём подтверждения в сети",
  confirmed: "Подтверждён",
  rejected: "Отклонён",
  expired: "Истёк",
};

function CopyValue({ value }: { value: string }): ReactElement {
  const [done, set] = useState(false);
  const form = useForm();
  return (
    <div>
      <div className="copy">
        <code>{value}</code>
        <button
          className="circle"
          aria-label="Скопировать"
          onClick={() =>
            void form.run(async () => {
              await navigator.clipboard.writeText(value);
              set(true);
              setTimeout(() => set(false), 2000);
            })
          }
        >
          {done ? <Check size={18} /> : <Copy size={18} />}
        </button>
      </div>
      <Warning text={form.error} />
    </div>
  );
}

function useData<T>(path: string, version: number): { value?: T; reload: () => void; error: string } {
  const [value, set] = useState<T>();
  const [error, warn] = useState("");
  const [n, versionUp] = useState(0);
  useEffect(() => {
    const ac = new AbortController();
    void api<T>(path, "GET", undefined, ac.signal)
      .then((data) => {
        set(data);
        warn("");
      })
      .catch((e) => {
        if (!ac.signal.aborted) warn(failure(e));
      });
    return () => ac.abort();
  }, [path, version, n]);
  return { value, error, reload: () => versionUp((i) => i + 1) };
}

function short(value: string): string {
  return value.slice(0, 7) + "…" + value.slice(-5);
}

function ConnectButton(): ReactElement {
  const [account, set] = useState("");
  const form = useForm();
  useEffect(() => {
    let active = true;
    let off: (() => void) | undefined;
    void form.run(async () => {
      const wallet = await connect();
      if (!active) return;
      set(wallet.account?.address || "");
      off = wallet.onStatusChange((w) => set(w?.account.address || ""));
    });
    return () => {
      active = false;
      off?.();
    };
  }, [form.run]);
  async function toggle(): Promise<void> {
    const wallet = await connect();
    if (wallet.account) await wallet.disconnect();
    else await wallet.openModal();
  }
  return (
    <>
      <button className="second" disabled={form.busy} onClick={() => void form.run(toggle)}>
        <Wallet size={19} />
        {account ? short(account) + " · Отключить" : "Подключить TON Connect"}
      </button>
      <Warning text={form.error} />
    </>
  );
}

function Funds({ me, nav, refresh, version }: Props): ReactElement {
  const { value: data, error, reload } = useData<WalletData>("/wallet", version);
  const [transfer, open] = useState<"deposit" | "withdrawal" | null>(null);
  const [amount, enter] = useState("1");
  const [status, tell] = useState("");
  const key = useRef("");
  const form = useForm();
  async function submit(): Promise<void> {
    const wallet = await address(me.network);
    if (!key.current) key.current = crypto.randomUUID();
    const t = await post<Transfer>("/wallet/transfers", {
      request_key: key.current,
      amount: nanos(amount),
      address: wallet,
      direction: transfer,
    });
    open(null);
    reload();
    await refresh();
    if (t.direction === "deposit") {
      await send(t, me.network);
      tell("Ждём подтверждения перевода в " + chainName(me.network));
    } else tell("Заявка на вывод принята");
  }
  function show(mode: "deposit" | "withdrawal"): void {
    tell("");
    key.current = "";
    form.reset();
    open(mode);
  }
  return (
    <section className="paper">
      <h1>Кошелёк</h1>
      <div className="balance">
        <div className="flex between">
          <span>Доступно</span>
          <span>{chainName(me.network)}</span>
        </div>
        <h2>{money(me.balance, 9)}</h2>
        <div className="flex between">
          <span>В резерве</span>
          <b>{money(me.held, 9)}</b>
        </div>
        <div className="flex between">
          <span>Заработано</span>
          <b>{money(me.earned, 9)}</b>
        </div>
      </div>
      {data && !data.sandbox && (
        <>
          <ConnectButton />
          <div className="fields">
            <button className="primary" disabled={!data.treasury} onClick={() => show("deposit")}>
              <ArrowDownLeft size={18} />
              Пополнить
            </button>
            <button
              className="second"
              disabled={!data.treasury || !me.balance}
              onClick={() => show("withdrawal")}
            >
              <ArrowUpRight size={18} />
              Вывести
            </button>
          </div>
          {!data.treasury && <Warning text="Кошелёк сервиса ещё не настроен" />}
        </>
      )}
      {!!status && <span className="notice">{status}</span>}
      {data?.transfers.map((t) => (
        <details key={t.id} className="transfer">
          <summary>
            {entryTitle[t.direction]} · {money(t.amount)} · {states[t.status]}
          </summary>
          <div className="stack">
            <div>{when(t.created_at)}</div>
            <CopyValue value={"muno:" + t.id} />
            {t.hash && <CopyValue value={t.hash} />}
          </div>
        </details>
      ))}
      <h2>Операции</h2>
      <Warning text={error || (!transfer ? form.error : "")} retry={reload} />
      {!data && !error ? (
        <Loading />
      ) : (
        <div className="list">
          {data?.ledger.map((line) => (
            <button
              key={line.id}
              className="row"
              disabled={!line.order_id}
              onClick={() => nav("order/" + line.order_id)}
            >
              {line.delta >= 0 ? <ArrowDownLeft /> : <ArrowUpRight />}
              <div className="grow">
                {entryTitle[line.entry]}
                <small>{when(line.created_at)}</small>
              </div>
              <b>
                {line.delta > 0 ? "+" : ""}
                {money(line.delta, 9)}
              </b>
              {line.order_id && <ChevronRight size={16} />}
            </button>
          ))}
        </div>
      )}
      {transfer && (
        <Modal title={entryTitle[transfer]} close={() => open(null)}>
          <div className="stack">
            <label>
              Сумма, GRAM
              <input
                inputMode="decimal"
                value={amount}
                onChange={(e) => {
                  enter(e.target.value);
                  key.current = "";
                }}
              />
            </label>
            <span className="muted">{chainName(me.network)}</span>
            <Warning text={form.error} />
            <button
              className="primary"
              disabled={form.busy || nanos(amount) < 10_000_000}
              onClick={() => void form.run(submit)}
            >
              {transfer === "deposit" ? "Перейти к подписи" : "Создать заявку"}
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

function Agents({ nav }: Props): ReactElement {
  const { value: data, error, reload } = useData<Panel>("/access", 0);
  const [name, set] = useState("");
  const [budget, amount] = useState("0");
  const [hours, duration] = useState(24);
  const [rights, allow] = useState(["read"]);
  const [newAgent, create] = useState(false);
  const [token, show] = useState("");
  const [revoke, choose] = useState<Agent>();
  const form = useForm();
  function close(): void {
    create(false);
    show("");
    choose(undefined);
    form.reset();
  }
  async function submit(): Promise<void> {
    const data = await post<{ token: string }>("/access", {
      name,
      budget: nanos(budget),
      hours,
      scopes: rights,
    });
    show(data.token);
    reload();
  }
  return (
    <section className="paper">
      <div className="panel-head">
        <Back go={() => nav("profile")} />
        <h1>ИИ-агенты</h1>
      </div>
      {data && (
        <div className="stack">
          <h3>Адрес MCP</h3>
          <CopyValue value={data.url} />
        </div>
      )}
      <Warning text={error} retry={reload} />
      <div className="list">
        {data?.agents.map((a) => (
          <div className="offer" key={a.id}>
            <div className="flex">
              <KeyRound size={20} />
              <h3>{a.name}</h3>
            </div>
            <span>
              {money(a.used)} из {money(a.budget)} · до {when(a.expires_at)}
            </span>
            <span className="muted">{a.scopes.map((r) => scopes[r]).join(" · ")}</span>
            <button className="under" onClick={() => choose(a)}>
              Отозвать доступ
            </button>
          </div>
        ))}
      </div>
      <button
        className="primary"
        onClick={() => {
          set("");
          amount("0");
          duration(24);
          allow(["read"]);
          create(true);
        }}
      >
        <Plus size={19} />
        Подключить агента
      </button>
      {newAgent && (
        <Modal title={token ? "Ключ доступа" : "Новый агент"} close={close}>
          {token ? (
            <div className="stack">
              <span>Скопируйте ключ до закрытия окна</span>
              <CopyValue value={token} />
              <button className="primary" onClick={close}>
                Готово
              </button>
            </div>
          ) : (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                void form.run(submit);
              }}
            >
              <label>
                Название
                <input value={name} onChange={(e) => set(e.target.value)} required maxLength={80} />
              </label>
              <div className="fields">
                <label>
                  Лимит, GRAM
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max="10000"
                    required
                    value={budget}
                    onChange={(e) => amount(e.target.value)}
                  />
                </label>
                <label>
                  Срок
                  <select value={hours} onChange={(e) => duration(Number(e.target.value))}>
                    <option value={1}>Час</option>
                    <option value={24}>Сутки</option>
                    <option value={168}>Неделя</option>
                    <option value={720}>30 дней</option>
                  </select>
                </label>
              </div>
              {Object.entries(scopes).map(([v, title]) => (
                <label className="check" key={v}>
                  <input
                    type="checkbox"
                    checked={rights.includes(v)}
                    onChange={(e) => allow(e.target.checked ? [...rights, v] : rights.filter((r) => r !== v))}
                    disabled={v === "read"}
                  />
                  {title}
                </label>
              ))}
              <Warning text={form.error} />
              <button className="primary" disabled={form.busy}>
                Создать ключ
              </button>
            </form>
          )}
        </Modal>
      )}
      {revoke && (
        <Modal title="Отозвать доступ?" close={close}>
          <div className="stack">
            <span>{revoke.name}</span>
            <Warning text={form.error} />
            <button
              className="primary danger"
              disabled={form.busy}
              onClick={() =>
                void form.run(async () => {
                  await post("/access/" + revoke.id + "/revoke");
                  close();
                  reload();
                })
              }
            >
              Отозвать
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

function Admin({ nav, me, version }: Props): ReactElement {
  const { value: data, error, reload } = useData<Dashboard>("/admin", version);
  const tx = useData<Transfer[]>("/admin/transfers", version);
  const [area, select] = useState(0);
  const [ticket, open] = useState<Ticket>();
  const [reason, write] = useState("");
  const [upheld, approve] = useState(false);
  const [amount, rate] = useState("");
  const [gear, choose] = useState<Equipment>();
  const [fullRefund, confirmRefund] = useState(false);
  const form = useForm();
  const settle = ticket?.status === "disputed" && ticket.related.every((item) => item.outcome !== null);
  const paid = parseGram(amount);
  const valid = paid !== null && !!ticket && paid <= ticket.amount;
  const needsConfirmation = !!ticket && ticket.amount > 0 && paid === 0;
  const canApply = !settle || (valid && (!needsConfirmation || fullRefund));

  function close(): void {
    open(undefined);
    choose(undefined);
    form.reset();
  }
  async function resolve(): Promise<void> {
    if (!ticket || !canApply) return;

    const settlement = settle ? { paid, full_refund: needsConfirmation && fullRefund } : {};

    await post("/admin/cases/" + ticket.id, { upheld, resolution: reason, ...settlement });
    close();
    reload();
  }
  async function verify(): Promise<void> {
    if (!gear) return;
    await post("/admin/providers/" + gear.id, { hands: gear.hands, sphere: gear.sphere });
    close();
    reload();
  }
  async function process(t: Transfer, action: string): Promise<void> {
    if (action === "sign" && t.src !== (await address(me.network)))
      throw new Error("Подключите кошелёк выплат");
    await post("/admin/transfers/" + t.id, { action });
    tx.reload();
    if (action === "sign") {
      try {
        await send(t, me.network);
      } catch (error) {
        const { UserRejectsError } = await import("@tonconnect/ui");
        if (error instanceof UserRejectsError) {
          await post("/admin/transfers/" + t.id, { action: "wallet_rejected" });
          tx.reload();
          throw new Error("Подпись отклонена. Заявка возвращена в очередь");
        }
        throw new Error("Статус подписи неизвестен. Проверьте перевод в " + chainName(me.network));
      }
    }
  }
  return (
    <section className="paper">
      <div className="panel-head">
        <Back go={() => nav("profile")} />
        <h1>Модерация</h1>
      </div>
      {data && (
        <div className="summary">
          <div className="statement">
            Заказы<b>{data.stats.orders}</b>
          </div>
          <div className="statement">
            Сейчас в эфире<b>{data.stats.live}</b>
          </div>
          <div className="statement">
            Комиссии<b>{money(data.stats.fees, 9)}</b>
          </div>
        </div>
      )}
      <Segments
        items={[0, 1, 2]}
        selected={area}
        change={select}
        label={(i) => ["Жалобы", "Камеры", "Выплаты"][i]}
      />
      <Warning
        text={error || tx.error || (!ticket && !gear ? form.error : "")}
        retry={() => {
          reload();
          tx.reload();
        }}
      />
      {area === 0 &&
        data?.cases.map((t) => (
          <Item
            key={t.id}
            title={t.target_name}
            value={t.resolution ? "Рассмотрена" : (reportCategories.get(t.category) ?? "Другое")}
            icon={<ShieldCheck />}
            select={() => {
              open(t);
              write("");
              approve(false);
              confirmRefund(false);
              rate((t.amount / GRAM).toFixed(9).replace(/\.?0+$/, ""));
            }}
          />
        ))}
      {area === 1 &&
        data?.providers.map((p) => (
          <Item
            key={p.id}
            title={p.alias}
            value={deviceText[p.device]}
            icon={<ShieldCheck />}
            select={() => choose(p)}
          />
        ))}
      {area === 2 && !me.sandbox && <ConnectButton />}
      {area === 2 &&
        tx.value?.map((t) => (
          <article key={t.id} className="offer">
            <h3>
              {money(t.amount, 9)} · {states[t.status]}
            </h3>
            <CopyValue value={t.dest} />
            <CopyValue value={"muno:" + t.id} />
            {t.status === "pending" && (
              <div className="fields">
                <button
                  className="primary"
                  disabled={form.busy}
                  onClick={() => void form.run(() => process(t, "sign"))}
                >
                  Подписать
                </button>
                <button
                  className="second"
                  disabled={form.busy}
                  onClick={() => void form.run(() => process(t, "reject"))}
                >
                  Отклонить
                </button>
              </div>
            )}
          </article>
        ))}
      {ticket && (
        <Modal title="Жалоба" close={close}>
          <div className="stack case-form">
            <h3>
              {ticket.target_name} · {reportCategories.get(ticket.category) ?? "Другое"}
            </h3>
            <span>{ticket.reason}</span>
            <div className="summary">
              <b>{ticket.task}</b>
              {ticket.events
                ?.filter((e) => e.body)
                .map((e, i) => (
                  <div key={i}>
                    {when(e.created_at)} · {e.body}
                  </div>
                ))}
            </div>
            {ticket.related.map((item) => (
              <div key={item.target_name} className="summary">
                <b>Встречная жалоба · {item.target_name}</b>
                <span>{reportCategories.get(item.category) ?? "Другое"}</span>
                <span>{item.reason}</span>
                <span>{caseOutcome(item.outcome)}</span>
                {item.resolution && <span>{item.resolution}</span>}
              </div>
            ))}
            {ticket.resolution ? (
              <div className="summary">
                <b>{caseOutcome(ticket.outcome)}</b>
                <span>{ticket.resolution}</span>
              </div>
            ) : (
              <>
                <label className="check">
                  <input type="checkbox" checked={upheld} onChange={(e) => approve(e.target.checked)} />
                  Нарушение подтверждено
                </label>
                {settle && (
                  <>
                    <label>
                      Сумма услуги до комиссии, GRAM
                      <input
                        inputMode="decimal"
                        value={amount}
                        aria-invalid={!valid}
                        onChange={(e) => {
                          rate(e.target.value);
                          confirmRefund(false);
                        }}
                      />
                      <small>До {money(ticket.amount, 9)}</small>
                    </label>
                    {valid && paid !== null ? (
                      <div className="summary">
                        <div className="statement">
                          Исполнителю<b>{money(paid - Math.floor(paid / 10), 9)}</b>
                        </div>
                        <div className="statement">
                          Комиссия 10%<b>{money(Math.floor(paid / 10), 9)}</b>
                        </div>
                        <div className="statement">
                          Возврат по спору<b>{money(ticket.amount - paid, 9)}</b>
                        </div>
                      </div>
                    ) : (
                      <Warning text={`Укажите числом сумму от 0 до ${money(ticket.amount, 9)}`} />
                    )}
                    {needsConfirmation && (
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={fullRefund}
                          onChange={(e) => confirmRefund(e.target.checked)}
                        />
                        Подтверждаю полный возврат
                      </label>
                    )}
                  </>
                )}
                <label>
                  Решение
                  <textarea rows={3} value={reason} onChange={(e) => write(e.target.value)} />
                </label>
                <Warning text={form.error} />
                <button
                  disabled={form.busy || reason.trim().length < 3 || !canApply}
                  className="primary"
                  onClick={() => void form.run(resolve)}
                >
                  {ticket.status === "disputed" && !settle ? "Сохранить без расчёта" : "Применить решение"}
                </button>
              </>
            )}
          </div>
        </Modal>
      )}
      {gear && (
        <Modal title={gear.alias} close={close}>
          <div className="stack">
            <h3>
              {deviceText[gear.device]} · {gear.equipment.width} × {gear.equipment.height}
            </h3>
            <span>
              {(gear.equipment.frames / gear.equipment.seconds).toFixed(1)} кадр/с ·{" "}
              {Math.round(gear.equipment.latency_ms)} мс
            </span>
            <label className="check">
              <input
                type="checkbox"
                checked={gear.hands}
                onChange={(e) => choose({ ...gear, hands: e.target.checked })}
              />
              Свободные руки
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={gear.sphere}
                onChange={(e) => choose({ ...gear, sphere: e.target.checked })}
              />
              Съёмка 360°
            </label>
            <Warning text={form.error} />
            <button className="primary" disabled={form.busy} onClick={() => void form.run(verify)}>
              Сохранить
            </button>
          </div>
        </Modal>
      )}
    </section>
  );
}

export function Account(props: Props): ReactElement {
  if (props.section === "agents") return <Agents {...props} />;
  if (props.section === "admin" && props.me.admin) return <Admin {...props} />;
  return <Funds {...props} />;
}
