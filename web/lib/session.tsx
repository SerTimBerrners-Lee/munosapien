import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import type { Inbox } from "./api";
import dynamic from "next/dynamic";
import {
  ArrowRight,
  Camera,
  ChevronRight,
  Clock3,
  Flag,
  Hand,
  LocateFixed,
  MapPin,
  Map as MapIcon,
  Maximize2,
  Pause,
  Play,
  Plus,
  ShieldCheck,
  Square,
  Video,
  Wallet,
  X,
} from "lucide-react";
import {
  action,
  api,
  post,
  failure,
  clock,
  when,
  money,
  shortTime,
  statusText,
  type Me,
  type Order,
  type Orders,
  type Nav,
  type Catalog,
  type Health,
  type Point,
} from "./api";
import { Back, Item, Loading, Modal, Segments, Stars, Warning, useForm, useNow } from "./ui";
import { Chat, type Act } from "./chat";
import { connectVideo, protect, type LiveConnection } from "./media";

const WorldMap = dynamic(() => import("./map"), { ssr: false });

function LocationIcon({ city }: { city: string }): ReactElement {
  return city === "pin" || city.startsWith("gn-") ? (
    <span className="location-symbol">
      <MapPin size={28} />
    </span>
  ) : (
    <img src={"/cities/" + city + ".webp"} alt="" />
  );
}

const categories: Record<string, string> = {
  unsafe: "Опасное действие",
  unavailable: "Невыполнимое задание",
  abuse: "Оскорбление или давление",
  payment: "Оплата",
  quality: "Качество услуги",
  other: "Другое",
};

const movements: Record<string, string> = {
  uncertain: "Низкая точность",
  arrived: "На месте",
  stopped: "Остановился",
  moving_away: "Удаляется от точки",
  moving: "В пути",
  waiting: "Без движения",
  stale: "Геопозиция устарела",
};

type Common = { me: Me; nav: Nav; version: number };

function counterpart(o: Order): string {
  if (o.my_role === "provider")
    return o.customer_name + (o.customer_rating ? " · ★ " + o.customer_rating.toFixed(2) : "");
  return o.provider_name || "Поиск исполнителя";
}

function ended(o: Order): boolean {
  return ["completed", "disputed", "settled", "cancelled", "expired"].includes(o.status);
}

export function HistoryPage({ me, nav, version }: Common): ReactElement {
  const [data, set] = useState<Orders>();
  const [filter, show] = useState<"mine" | "inbox" | "archive">("mine");
  const [error, warn] = useState("");
  const [reload, retry] = useState(0);
  const form = useForm();
  const choice = useRef(false);
  useEffect(() => {
    const ac = new AbortController();
    void api<Orders>("/orders", "GET", undefined, ac.signal)
      .then((result) => {
        if (ac.signal.aborted) return;
        set(result);
        warn("");
        if (!choice.current && result.offers.length && !result.orders.some((o) => !ended(o))) show("inbox");
        choice.current = true;
      })
      .catch((e) => {
        if (!ac.signal.aborted) warn(failure(e));
      });
    return () => ac.abort();
  }, [version, reload]);
  const items =
    filter === "inbox"
      ? data?.offers
      : data?.orders.filter((o) => (o.status !== "completed" && ended(o)) === (filter === "archive"));
  return (
    <section className="paper">
      <h1>Заказы</h1>
      <Segments
        items={["mine", "inbox", "archive"] as const}
        selected={filter}
        change={show}
        label={(k) =>
          k === "mine"
            ? "Текущие"
            : k === "inbox"
              ? "Рядом" + (data?.offers.length ? " · " + data.offers.length : "")
              : "История"
        }
      />
      <Warning text={error || form.error} retry={() => retry((x) => x + 1)} />
      {!data && !error ? (
        <Loading />
      ) : (
        <div className="list">
          {items?.map((o) =>
            filter === "inbox" ? (
              <article className="offer" key={o.id}>
                <div className="flex between">
                  <h3>{o.label}</h3>
                  <b>{money(Math.ceil(((me.provider?.hourly || 0) * o.duration) / 3600))}</b>
                </div>
                <span>{o.task}</span>
                <div className="muted">
                  {counterpart(o)} · {o.kind === "video" ? "Видео" : "Поручение"} ·{" "}
                  {shortTime(o.duration / 60)} · {when(o.scheduled_at)}
                </div>
                <button
                  className="primary"
                  disabled={form.busy}
                  onClick={() =>
                    void form.run(async () => {
                      await action(o.id, "accept");
                      nav("order/" + o.id);
                    })
                  }
                >
                  Принять
                </button>
              </article>
            ) : (
              <button key={o.id} className="history" onClick={() => nav("order/" + o.id)}>
                <LocationIcon city={o.city} />
                <div className="grow">
                  <h3>{o.label}</h3>
                  <span>
                    {counterpart(o)} · {when(o.created_at)}
                  </span>
                  <div className="flex">
                    {o.status === "live" && <i className="dot" />}
                    {statusText[o.status]}
                  </div>
                </div>
                <b>{money(ended(o) ? o.final_cost : o.amount)}</b>
                <ChevronRight size={18} />
              </button>
            ),
          )}
        </div>
      )}
      {filter === "mine" && (
        <button className="primary" onClick={() => nav("")}>
          Выбрать место
          <ArrowRight size={19} />
        </button>
      )}
    </section>
  );
}

type FeedbackProps = { order: Order; close: () => void; update: () => Promise<void> };

function Review({ order: o, close, update }: FeedbackProps): ReactElement {
  const [service, rate] = useState(0);
  const [connection, link] = useState(0);
  const [picture, view] = useState(0);
  const [note, setNote] = useState("");
  const form = useForm();
  async function submit(): Promise<void> {
    await post("/orders/" + o.id + "/review", {
      service,
      connection: connection || null,
      picture: picture || null,
      note,
    });
    close();
    await update();
  }
  return (
    <Modal title="Оценить сеанс" close={close}>
      <div className="stack">
        <div className="flex between">
          {o.my_role === "customer" ? "Услуга" : "Задания"}
          <Stars value={service} set={rate} />
        </div>
        <div className="flex between">
          Связь
          <Stars value={connection} set={link} />
        </div>
        {o.my_role === "customer" && o.kind === "video" && (
          <div className="flex between">
            Картинка
            <Stars value={picture} set={view} />
          </div>
        )}
        <label>
          Комментарий
          <textarea rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <Warning text={form.error} />
        <button className="primary" disabled={!service || form.busy} onClick={() => void form.run(submit)}>
          Отправить оценку
        </button>
      </div>
    </Modal>
  );
}

function Report({ order: o, close, update }: FeedbackProps): ReactElement {
  const [reason, set] = useState("");
  const [category, choose] = useState("unsafe");
  const form = useForm();
  async function submit(): Promise<void> {
    await post("/orders/" + o.id + "/report", { category, reason });
    close();
    await update();
  }
  return (
    <Modal title="Сообщить о проблеме" close={close}>
      <div className="stack">
        <label>
          Причина
          <select value={category} onChange={(e) => choose(e.target.value)}>
            {Object.entries(categories).map(([v, title]) => (
              <option key={v} value={v}>
                {title}
              </option>
            ))}
          </select>
        </label>
        <label>
          Что произошло?
          <textarea rows={4} maxLength={1500} value={reason} onChange={(e) => set(e.target.value)} />
        </label>
        <Warning text={form.error} />
        <button
          className="primary danger"
          disabled={reason.trim().length < 3 || form.busy}
          onClick={() => void form.run(submit)}
        >
          {ended(o) ? "Отправить жалобу" : "Завершить и отправить жалобу"}
        </button>
      </div>
    </Modal>
  );
}

function Receipt({
  order: o,
  act,
  update,
  nav,
}: {
  order: Order;
  act: Act;
  update: () => Promise<void>;
  nav: Nav;
}): ReactElement {
  const [review, rate] = useState(false);
  const [report, complain] = useState(false);
  const form = useForm();
  const customer = o.my_role === "customer";
  const billed = ["completed", "disputed", "settled"].includes(o.status);
  return (
    <div className="scroll-page">
      <section className="paper receipt">
        <div className="panel-head">
          <Back go={() => nav("orders")} />
          <h1>{statusText[o.status]}</h1>
        </div>
        <div className="receipt-head">
          <LocationIcon city={o.city} />
          <div>
            <h2>{o.label}</h2>
            <p>
              {counterpart(o)} · {when(o.created_at)}
            </p>
          </div>
        </div>
        <div className="summary">
          <Item icon={<Clock3 />} title="Длительность" value={clock(o.elapsed)} />
          {o.reason_text && <Item icon={<Flag />} title="Причина" value={o.reason_text} />}
          {customer && (
            <Item icon={<Wallet />} title="Всего зарезервировано" value={money(o.reserved ?? o.amount, 9)} />
          )}
          {customer && (
            <Item
              icon={<Wallet />}
              title="Возврат"
              value={money((o.reserved ?? o.amount) - o.final_cost, 9)}
            />
          )}
          {!customer && billed && <Item icon={<Wallet />} title="Комиссия 10%" value={money(o.fee, 9)} />}
          <div className="statement">
            <span>{customer ? "Стоимость" : "Вознаграждение"}</span>
            <b>{money(customer ? o.final_cost : o.final_cost - o.fee, 9)}</b>
          </div>
          {o.status === "completed" && <div className="muted">Автоматический расчёт {when(o.deadline)}</div>}
          {o.my_case && <span>{o.my_case.resolution || "Жалоба принята"}</span>}
        </div>
        <Warning text={form.error} />
        {o.status === "completed" && customer && (
          <button
            className="primary"
            disabled={form.busy}
            onClick={() =>
              void form.run(async () => {
                await act("confirm");
                if (o.started_at && !o.my_review) rate(true);
              })
            }
          >
            Подтвердить оплату
          </button>
        )}
        {!o.my_review && o.started_at && billed && (
          <button className="second" onClick={() => rate(true)}>
            Оценить сеанс
          </button>
        )}
        {o.my_review && <span className="muted">Оценка отправлена</span>}
        {o.provider && !o.my_case && !o.demo && (
          <button className="under" onClick={() => complain(true)}>
            Сообщить о проблеме
          </button>
        )}
        <button className="second" onClick={() => nav("")}>
          На главную
        </button>
        {review && <Review order={o} close={() => rate(false)} update={update} />}
        {report && <Report order={o} close={() => complain(false)} update={update} />}
      </section>
    </div>
  );
}

type SessionProps = Common & {
  id: string;
  refresh: () => Promise<void>;
  health: Health;
  inbox: RefObject<Inbox | null>;
};

type Sheet = "extend" | "end" | "problem" | "destination" | "cancel" | "photo" | "decline" | "";

export function Session({ id, me, version, nav, refresh, health, inbox }: SessionProps): ReactElement {
  const [order, setOrder] = useState<Order>();
  const [offset, syncClock] = useState(0);
  const [catalog, setCatalog] = useState<Catalog>();
  const [network, failed] = useState("");
  const [mediaError, mediaFailure] = useState("");
  const [locError, locFail] = useState("");
  const [joined, toggle] = useState(false);
  const [retry, reconnect] = useState(0);
  const [connected, show] = useState(false);
  const [sheet, open] = useState<Sheet>("");
  const [point, setPoint] = useState<Point>();
  const [minutes, select] = useState(15);
  const extension = useRef<{ key: string; duration: number; minutes: number } | null>(null);
  const clockOffset = useRef(0);
  const [sharing, share] = useState<number | null>(null);
  const where = sharing !== null && sharing === order?.location_version;
  const [map, switchMap] = useState(false);
  const [reason, change] = useState("Не могу подключиться");
  const [pictures, reloadPhoto] = useState(0);
  const [snapshot, ask] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const connection = useRef<LiveConnection | null>(null);
  const preview = useRef<HTMLVideoElement>(null);
  const requestVersion = useRef(0);
  const latest = useRef<Order | undefined>(undefined);
  const form = useForm();
  const now = useNow(500);
  const time = now ? now + offset : Date.now();
  const customer = order?.my_role === "customer";
  const status = order?.status;
  const available = !!order && ["accepted", "live", "paused"].includes(order.status);
  const scheduled = !!order && time < Date.parse(order.scheduled_at);
  const live = order?.status === "live";
  const paused = order?.status === "paused";
  const actual = !!order && order.kind === "video" && !order.demo;
  const speakVideo = available && actual && !scheduled;
  const runVideo = speakVideo && (customer ? !paused || !!order?.ready_at : joined);

  useEffect(() => {
    inbox.current = (delivery) => {
      const current = latest.current;
      if (!current || current.id !== delivery.id || current.status !== delivery.status) return false;
      const event = delivery.event;
      const history = current.events ?? [];
      if ((history.at(-1)?.seq ?? 0) >= event.seq) return true;
      const retained = delivery.supersedes
        ? history.map((previous) => {
            if (
              previous.category !== "command" ||
              !previous.valid_until ||
              Date.parse(previous.valid_until) <= Date.parse(event.created_at)
            )
              return previous;
            return { ...previous, valid_until: event.created_at };
          })
        : history;
      if (delivery.control_version < current.control_version) return true;

      const next = {
        ...current,
        control_version: delivery.control_version,
        events: [...retained.slice(-99), event],
      };

      latest.current = next;
      setOrder(next);
      return true;
    };
    return () => {
      inbox.current = null;
    };
  }, [inbox]);

  const update = useCallback(
    (o: Order): void => {
      const current = latest.current;
      if (
        current &&
        (o.control_version < current.control_version ||
          Date.parse(o.server_time) < Date.parse(current.server_time))
      )
        return;
      if (
        current &&
        current.status === o.status &&
        (current.events?.at(-1)?.seq ?? 0) > (o.events?.at(-1)?.seq ?? 0)
      )
        return;
      if (!current || o.status !== current.status) {
        void refresh().catch(() => {});
        open((s) => (s === "problem" && !o.my_case ? s : ""));
      }
      if (current && current.duration !== o.duration) {
        extension.current = null;
        open((s) => (s === "extend" ? "" : s));
        void refresh().catch(() => {});
      }

      latest.current = o;
      setOrder(o);
      clockOffset.current = Date.parse(o.server_time) - Date.now();
      syncClock(clockOffset.current);
      failed("");
    },
    [refresh],
  );

  const load = useCallback(async (): Promise<void> => {
    const n = ++requestVersion.current;
    try {
      const o = await api<Order>("/orders/" + id);
      if (n === requestVersion.current) update(o);
    } catch (e) {
      if (n === requestVersion.current) failed(failure(e));
    }
  }, [id, update]);

  const act: Act = useCallback(
    async (name: string, data?: Record<string, unknown>): Promise<void> => {
      const context =
        name === "command"
          ? {
              control_version: latest.current?.control_version,
              issued_at: new Date(Date.now() + clockOffset.current).toISOString(),
            }
          : {};
      const result = await action(id, name, { ...context, ...data });

      update(result);
    },
    [id, update],
  );

  useEffect(() => {
    void load();
  }, [load, version]);
  useEffect(() => {
    void api<Catalog>("/catalog")
      .then(setCatalog)
      .catch((e) => failed(failure(e)));
  }, [retry]);
  useEffect(() => {
    if (order && ended(order)) return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load, status]);

  useEffect(() => {
    if (!runVideo || !video.current || !latest.current) {
      show(false);
      return;
    }
    const abort = new AbortController();
    const active = latest.current;
    mediaFailure("");
    show(false);
    const bad = (v: string): void => {
      if (!abort.signal.aborted) {
        mediaFailure(v);
        show(false);
      }
    };
    void connectVideo(
      active,
      video.current,
      abort.signal,
      (on) => {
        if (!abort.signal.aborted) show(on);
      },
      bad,
    )
      .then(async (room) => {
        if (abort.signal.aborted) {
          room.disconnect();
          return;
        }
        connection.current = room;
        const state = latest.current;
        if (
          !customer &&
          state &&
          (state.status === "accepted" || state.status === "paused") &&
          !state.ready_at
        ) {
          try {
            await act("ready");
          } catch (e) {
            if (!abort.signal.aborted) mediaFailure(failure(e));
          }
        }
      })
      .catch((e) => bad(failure(e)));
    return () => {
      abort.abort();
      connection.current = null;
      show(false);
    };
  }, [runVideo, customer, act, retry]);

  useEffect(() => {
    if (paused || !available) toggle(false);
  }, [paused, available]);

  useEffect(() => {
    if (!live || (actual && !connected)) return;
    const send = (): void => {
      void post<{ active: boolean }>("/orders/" + id + "/beat")
        .then((r) => {
          if (!r.active) void load();
        })
        .catch((e) => failed(failure(e)));
    };
    send();
    const timer = setInterval(send, 6000);
    return () => clearInterval(timer);
  }, [live, actual, connected, id, load]);

  useEffect(() => {
    if (!where || customer || !(status === "accepted" || live) || !navigator.geolocation) return;
    let last = 0;
    let active = true;
    const send = (v: GeolocationPosition): void => {
      if (!active || Date.now() - last < 5000) return;
      if (Date.now() - v.timestamp > 15000) {
        locFail("Нет свежей геопозиции");
        return;
      }
      last = Date.now();
      const { latitude: lat, longitude: lon, accuracy, speed } = v.coords;
      void post("/orders/" + id + "/progress", { lat, lon, accuracy, speed, location_version: sharing })
        .then(() => {
          if (active) locFail("");
        })
        .catch((e) => {
          if (active) locFail(failure(e));
        });
    };
    const denied = (e: GeolocationPositionError): void => {
      if (!active) return;
      if (e.code === e.PERMISSION_DENIED) {
        locFail("Нет доступа к геопозиции");
        share(null);
        void act("unshare").catch((e) => locFail(failure(e)));
      } else locFail("Нет свежей геопозиции");
    };
    const options = { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 };
    const watch = navigator.geolocation.watchPosition(send, denied, options);
    const timer = window.setInterval(() => {
      if (Date.now() - last >= 15000) navigator.geolocation.getCurrentPosition(send, denied, options);
    }, 20000);
    return () => {
      active = false;
      window.clearInterval(timer);
      navigator.geolocation.clearWatch(watch);
    };
  }, [where, sharing, customer, status, id, live, act]);

  useEffect(() => {
    if (!snapshot || actual || !preview.current) return;
    const el = preview.current;
    let disposed = false;
    let stop: (() => void) | undefined;
    void protect(localStorage.getItem("videoDevice") || "", mediaFailure)
      .then((feed) => {
        if (disposed) {
          feed.close();
          return;
        }
        el.srcObject = feed.stream;
        const handle = (): void => {
          el.dataset.ready = "yes";
        };
        el.onplaying = handle;
        stop = feed.close;
        pending.current = feed;
      })
      .catch((e) => mediaFailure(failure(e)));
    return () => {
      disposed = true;
      pending.current = undefined;
      stop?.();
      el.srcObject = null;
    };
  }, [snapshot, actual]);

  const pending = useRef<Awaited<ReturnType<typeof protect>> | undefined>(undefined);

  async function frame(): Promise<void> {
    const feed = connection.current?.feed || pending.current;
    if (!feed) throw new Error("Дождитесь подключения камеры");
    const form = new FormData();
    form.append("image", await feed.capture(), "frame.jpg");
    await api("/orders/" + id + "/frame", "POST", form);
    ask(false);
    await load();
  }

  useEffect(() => {
    if (!live) ask(false);
  }, [live]);

  if (!order)
    return network ? (
      <div className="center">
        <Warning text={network} retry={() => void load()} />
        <button className="under" onClick={() => nav("orders")}>
          К заказам
        </button>
      </div>
    ) : (
      <Loading />
    );
  const o = order;
  const closed = (): void => {
    open("");
    form.reset();
  };
  const report = sheet === "problem" ? <Report order={o} close={closed} update={load} /> : null;
  if (ended(o))
    return (
      <>
        {report}
        <Receipt order={o} act={act} update={load} nav={nav} />
      </>
    );
  const started = live || paused;
  const used = Math.min(
    o.duration,
    o.elapsed + (o.timer_start ? Math.max(0, Math.floor((time - Date.parse(o.timer_start)) / 1000)) : 0),
  );
  const cost = Math.ceil((used * o.rate) / 3600);
  const deadline = Math.ceil((Date.parse(o.deadline) - time) / 1000);
  const charged = customer ? cost : cost - Math.floor(cost / 10);
  const options = o.extension_minutes ?? [];
  const extra = Math.ceil((o.rate * (o.duration + minutes * 60)) / 3600) - o.amount;
  const invitation = !customer && o.status === "pending";
  const showEarnings = invitation || (!customer && o.status === "accepted");
  const waitingForOwner = paused && o.kind === "errand" && o.paused_by === o.customer;
  const canResume = customer && waitingForOwner;
  const earnings = o.amount - Math.floor(o.amount / 10);
  const viewer = available && o.kind === "video";
  const picture = o.demo && viewer;
  const n = o.demo_scene;
  const scene = "/cities/" + o.city + (o.city === "tokyo" ? ["", "-b", "-c"][n % 3] : "") + ".webp";
  const mapVisible = !viewer || map;
  const validPhoto = o.events?.findLast(
    (e) => e.code === "photo_request" && e.valid_until && Date.parse(e.valid_until) > time,
  );
  const readyPhoto =
    live &&
    o.events?.findLast((e) => e.code === "photo_ready" && e.valid_until && Date.parse(e.valid_until) > time);
  const statusLabel =
    scheduled && o.status === "accepted" ? "Начало " + when(o.scheduled_at) : statusText[o.status];
  const progress = o.progress ? (o.progress.at * 1000 + 45000 < time ? "stale" : o.progress.status) : "";
  const retryMedia = (): void => {
    toggle(true);
    mediaFailure("");
    reconnect((i) => i + 1);
  };
  const disableReady = !!o.ready_at || (actual && !connected);

  function offerExtension(): void {
    const next = options[0];

    if (!next) return;

    form.reset();
    select(next);
    extension.current = { key: crypto.randomUUID(), duration: o.duration, minutes: next };
    open("extend");
  }

  async function extend(): Promise<void> {
    const intent = extension.current;

    if (!intent || intent.duration !== o.duration || !options.includes(intent.minutes)) return;

    try {
      await act("extend", {
        minutes: intent.minutes,
        expected_duration: intent.duration,
        amount: extra,
        request_key: intent.key,
      });
    } catch (error) {
      await load();

      if (latest.current?.duration === intent.duration) throw error;
    }

    closed();
  }

  return (
    <>
      {report}
      <div className="stage">
        <div className="visual">
          {viewer && (
            <div className={"feed" + (map ? " minimized" : "")}>
              {picture ? (
                <img className="scene" src={scene} alt={o.label} />
              ) : (
                <video ref={video} muted autoPlay playsInline />
              )}
              {!connected && !picture && !map && (
                <div className="no-video">
                  <Video size={36} />
                  {paused
                    ? "Эфир на паузе"
                    : customer
                      ? "Подключаем исполнителя"
                      : joined
                        ? "Подключаем камеру"
                        : "Камера выключена"}
                </div>
              )}
              {map && (
                <button className="pip" aria-label="Вернуться к видео" onClick={() => switchMap(false)} />
              )}
            </div>
          )}
          {mapVisible && (
            <WorldMap
              center={o}
              target={point || o}
              live={o.progress || undefined}
              route
              display
              pin={
                customer && available && !paused
                  ? (p) => {
                      setPoint(p);
                      open("destination");
                    }
                  : undefined
              }
            />
          )}
          <div className="stage-top">
            <button className="circle" aria-label="К заказам" onClick={() => nav("orders")}>
              <X size={20} />
            </button>
            <div className="stamp">
              {live && <i className="dot" />}
              {picture ? "Демо · фото" : statusLabel}
              <b>{clock(live ? o.duration - used : deadline)}</b>
            </div>
            <div className="push flex">
              {viewer && (
                <button
                  className="circle"
                  aria-label={map ? "Видео" : "Карта"}
                  onClick={() => switchMap(!map)}
                >
                  {map ? <Video size={20} /> : <MapIcon size={20} />}
                </button>
              )}
              {viewer && !map && (
                <button
                  className="circle desktop"
                  title="На весь экран"
                  onClick={() =>
                    void document
                      .querySelector(".stage")
                      ?.requestFullscreen?.()
                      .catch(() => {})
                  }
                >
                  <Maximize2 size={19} />
                </button>
              )}
            </div>
          </div>
          {available && (
            <div className="stage-bottom">
              {live && (
                <button
                  className="round"
                  title="Пауза"
                  disabled={form.busy}
                  onClick={() => void form.run(() => act("pause"))}
                >
                  <Pause fill="currentColor" size={20} />
                </button>
              )}
              {started && (
                <button className="round stop" title="Завершить" onClick={() => open("end")}>
                  <Square fill="currentColor" size={16} />
                  Завершить
                </button>
              )}
              {started && !customer && (
                <button
                  className="round danger"
                  aria-label="Экстренно остановить"
                  onClick={() => {
                    connection.current?.disconnect();
                    toggle(false);
                    void act("emergency").catch((e) => failed(failure(e)));
                  }}
                >
                  <Hand size={21} />
                </button>
              )}
              {live && customer && options.length > 0 && (
                <button className="round" title="Продлить" onClick={offerExtension}>
                  <Plus size={22} />
                </button>
              )}
            </div>
          )}
        </div>
        <section className="control">
          <div className="call-info">
            <div className="flex between">
              <h2>{counterpart(o)}</h2>
              <b>{showEarnings ? `До ${money(earnings)}` : money(started ? charged : o.amount)}</b>
            </div>
            <div className="flex muted">
              <MapPin size={16} />
              {o.label} · {shortTime(o.duration / 60)}
            </div>
            {showEarnings && (
              <>
                <div className="flex">
                  <b>{o.kind === "video" ? "Эфир с камерой" : "Поручение"}</b>
                  {invitation && ` · подключение за ${o.eta} мин`}
                </div>
                {!invitation && !o.ready_at && <div>Подключиться до {when(o.deadline)}</div>}
                <div className="muted">Доход после комиссии 10%</div>
              </>
            )}
            <p>{o.task}</p>
            {o.progress && (
              <div className="flex muted">
                <LocateFixed size={17} />
                {movements[progress]} · {o.progress.meters} м
              </div>
            )}
          </div>
          {customer && o.delegated && (
            <button
              className="second"
              disabled={form.busy}
              onClick={() => void form.run(() => act("take_over"))}
            >
              Взять управление
            </button>
          )}
          <Warning text={network} retry={() => void load()} />
          <Warning text={mediaError} retry={retryMedia} />
          <Warning text={form.error} />
          <Warning text={locError} />
          {!available && (
            <div className="waiting">
              <Clock3 size={34} strokeWidth={1.6} />
              <h2>{invitation ? "Время на ответ" : statusText[o.status]}</h2>
              <b className="countdown">{clock(deadline)}</b>
              {scheduled && <span>{when(o.scheduled_at)}</span>}
              {!customer && o.status === "pending" && (
                <button
                  className="primary"
                  disabled={form.busy}
                  onClick={() => void form.run(() => act("accept"))}
                >
                  Принять заказ
                </button>
              )}
              <button className="second" onClick={() => open(customer ? "cancel" : "decline")}>
                {customer ? "Отменить заказ" : "Отказаться"}
              </button>
            </div>
          )}
          {available && (
            <>
              {scheduled && <div className="statement">{statusLabel}</div>}
              {!scheduled && (
                <>
                  {!customer && actual && !joined && (
                    <button className="primary" disabled={form.busy} onClick={() => toggle(true)}>
                      <Camera size={19} />
                      Подключить камеру
                    </button>
                  )}
                  {!customer && !live && (!actual || connected) && !o.ready_at && (
                    <button
                      disabled={disableReady || form.busy}
                      className="primary"
                      onClick={() => void form.run(() => act("ready"))}
                    >
                      {paused && !waitingForOwner ? "Продолжить" : "Я готов"}
                    </button>
                  )}
                  {!customer && o.ready_at && !live && (
                    <span className="muted">Ждём подтверждения заказчика</span>
                  )}
                  {customer && !live && (canResume || (viewer && (o.ready_at || picture))) && (
                    <button
                      disabled={form.busy || (actual && !connected)}
                      className="primary"
                      onClick={() => void form.run(() => act("start"))}
                    >
                      <Play fill="currentColor" size={18} />
                      {paused ? "Продолжить" : "Начать сеанс"}
                    </button>
                  )}
                  {customer && !live && !viewer && !canResume && (
                    <span className="muted">Ждём готовности исполнителя</span>
                  )}
                  {live && actual && !connected && customer && (
                    <button onClick={retryMedia} className="second">
                      Переподключиться
                    </button>
                  )}
                </>
              )}
              {validPhoto && !customer && (
                <button className="second" onClick={() => ask(true)}>
                  <Camera size={19} />
                  Запрошен снимок
                </button>
              )}
              {readyPhoto && customer && (
                <button
                  className="second"
                  onClick={() => {
                    open("photo");
                    reloadPhoto((x) => x + 1);
                  }}
                >
                  <Camera size={19} />
                  Открыть снимок
                </button>
              )}
              {catalog ? (
                <Chat
                  order={o}
                  me={me}
                  catalog={catalog}
                  time={time}
                  act={act}
                  form={form}
                  dialog={!!sheet || snapshot}
                  freeText={health.free_text}
                />
              ) : (
                <button className="second" onClick={() => reconnect((x) => x + 1)}>
                  Загрузить команды
                </button>
              )}
              <div className="call-actions">
                {customer && live && !o.demo && (
                  <button
                    disabled={!!validPhoto || form.busy}
                    onClick={() =>
                      void form.run(async () => {
                        await post("/orders/" + id + "/snapshot");
                        await load();
                      })
                    }
                  >
                    <Camera size={17} />
                    {validPhoto ? "Запрошено" : "Снимок"}
                  </button>
                )}
                {!customer && !paused && (
                  <button
                    aria-pressed={where}
                    onClick={() => {
                      if (!where) {
                        if (!navigator.geolocation) {
                          locFail("Нет доступа к геопозиции");
                          return;
                        }
                        share(o.location_version);
                        return;
                      }
                      share(null);
                      void act("unshare")
                        .then(() => locFail(""))
                        .catch((e) => locFail(failure(e)));
                    }}
                  >
                    <LocateFixed size={17} />
                    {where ? "Скрыть геопозицию" : "Поделиться позицией"}
                  </button>
                )}
                {!live && !paused && <button onClick={() => open("cancel")}>Отмена</button>}
                {!o.demo && (
                  <button onClick={() => open("problem")}>
                    <Flag size={16} />
                    Жалоба
                  </button>
                )}
              </div>
            </>
          )}
        </section>
        {sheet === "photo" && (
          <Modal title="Снимок" close={closed}>
            <img
              className="preview"
              alt="Время хранения снимка истекло"
              src={`/api/orders/${id}/frame?v=${pictures}`}
            />
          </Modal>
        )}
        {snapshot && (
          <Modal title="Поделиться снимком?" close={() => ask(false)}>
            <div className="stack">
              {!actual && <video autoPlay playsInline muted className="preview" ref={preview} />}
              <div className="flex">
                <ShieldCheck size={19} />
                Доступ на 3 минуты
              </div>
              <Warning text={mediaError || form.error} />
              <button
                disabled={!validPhoto || form.busy}
                className="primary"
                onClick={() => void form.run(frame)}
              >
                Отправить кадр
              </button>
              <button className="second" onClick={() => ask(false)}>
                Отмена
              </button>
            </div>
          </Modal>
        )}
        {sheet === "destination" && point && (
          <Modal
            title="Изменить точку?"
            close={() => {
              closed();
              setPoint(undefined);
            }}
          >
            <div className="stack">
              <span>
                {point.lat.toFixed(5)}, {point.lon.toFixed(5)}
              </span>
              <Warning text={form.error} />
              <button
                disabled={form.busy}
                onClick={() =>
                  void form.run(async () => {
                    await act("destination", { ...point });
                    setPoint(undefined);
                    closed();
                  })
                }
                className="primary"
              >
                Направить к точке
              </button>
            </div>
          </Modal>
        )}
        {sheet === "extend" && (
          <Modal title="Продлить сеанс" close={closed}>
            <div className="stack">
              {options.length > 0 && (
                <Segments
                  items={options}
                  selected={minutes}
                  change={(value) => {
                    if (form.busy || minutes === value) return;

                    select(value);
                    extension.current = { key: crypto.randomUUID(), duration: o.duration, minutes: value };
                    form.reset();
                  }}
                  label={shortTime}
                />
              )}
              {options.includes(minutes) ? (
                <>
                  <div className="statement">
                    Доплата<b>{money(extra)}</b>
                  </div>
                  <Warning text={form.error} />
                  <button disabled={form.busy} className="primary" onClick={() => void form.run(extend)}>
                    Продлить за {money(extra)}
                  </button>
                </>
              ) : (
                <Warning text="Выбранное время уже недоступно" />
              )}
            </div>
          </Modal>
        )}
        {sheet === "end" && (
          <Modal title="Завершить сеанс?" close={closed}>
            <div className="stack">
              <div className="statement">
                {clock(used)}
                <b>{money(charged, 9)}</b>
              </div>
              <Warning text={form.error} />
              <button
                disabled={form.busy}
                className="primary danger"
                onClick={() => void form.run(() => act("finish"))}
              >
                Завершить сеанс
              </button>
              <button className="second" onClick={closed}>
                Вернуться
              </button>
            </div>
          </Modal>
        )}
        {(sheet === "cancel" || sheet === "decline") && (
          <Modal title={customer ? "Отменить заказ?" : "Отказаться от заказа?"} close={closed}>
            <div className="stack">
              {customer ? (
                <div className="statement">
                  Возврат<b>{money(o.amount)}</b>
                </div>
              ) : (
                <label>
                  Причина
                  <select value={reason} onChange={(e) => change(e.target.value)}>
                    {[
                      "Не могу подключиться",
                      "Недоступное место",
                      "Невыполнимое задание",
                      "Небезопасно",
                      "Другая причина",
                    ].map((r) => (
                      <option key={r}>{r}</option>
                    ))}
                  </select>
                </label>
              )}
              <Warning text={form.error} />
              <button
                disabled={form.busy}
                className="primary danger"
                onClick={() => void form.run(() => act(sheet, { text: customer ? "" : reason }))}
              >
                {customer ? "Отменить заказ" : "Отказаться"}
              </button>
              <button className="second" onClick={closed}>
                Назад
              </button>
            </div>
          </Modal>
        )}
      </div>
    </>
  );
}
