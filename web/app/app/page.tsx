"use client";

import { type ReactElement, useEffect, useState, useCallback, useRef } from "react";
import dynamic from "next/dynamic";
import { Home, History, Wallet, UserRound, ArrowRight } from "lucide-react";
import {
  api,
  post,
  failure,
  ApiError,
  type Me,
  type City,
  type Health,
  type Orders,
  type Nav,
  type Order,
  type Delivery,
  type Inbox,
} from "../../lib/api";
import { Loading, Warning } from "../../lib/ui";
import { Login, Consent } from "../../lib/auth";
import { Discover } from "../../lib/home";

const ProfilePage = dynamic(() => import("../../lib/profile").then((v) => v.ProfilePage), {
  loading: Loading,
});
const Session = dynamic(() => import("../../lib/session").then((v) => v.Session), { loading: Loading });
const HistoryPage = dynamic(() => import("../../lib/session").then((v) => v.HistoryPage), {
  loading: Loading,
});
const Account = dynamic(() => import("../../lib/account").then((v) => v.Account), { loading: Loading });

const tabs = [
  { path: "", title: "Главная", Icon: Home },
  { path: "orders", title: "Заказы", Icon: History },
  { path: "wallet", title: "Кошелёк", Icon: Wallet },
  { path: "profile", title: "Профиль", Icon: UserRound },
];

function navigate(path: string): void {
  if (path) location.hash = path;
  else if (location.hash) location.hash = "";
  else location.reload();
}

function routeFromBrowser(): string {
  return location.hash.slice(1).replace(/^\/+/, "");
}

type HeaderProps = { route: string; me: Me | null; to: Nav; login: () => void; count: number };

function Header({ route, me, to, login, count }: HeaderProps): ReactElement {
  const tab = route.startsWith("order")
    ? "orders"
    : ["agents", "admin", "provider"].includes(route)
      ? "profile"
      : route;
  return (
    <header className="top">
      <button className="brand" onClick={() => to("")}>
        Munosapien
      </button>
      <nav aria-label="Разделы">
        {tabs.map(({ path, title, Icon }) => (
          <button key={path} className={path === tab ? "current" : ""} onClick={() => to(path)}>
            <Icon strokeWidth={2.2} size={21} />
            {title}
            {path === "orders" && count > 0 && <b className="badge">{count}</b>}
          </button>
        ))}
      </nav>
      {me ? (
        <button onClick={() => to("profile")} className="user" aria-label="Открыть профиль">
          <span>{me.alias}</span>
          <div className="avatar">
            <UserRound size={20} strokeWidth={2.1} />
          </div>
        </button>
      ) : (
        <button className="login" onClick={login}>
          Войти
        </button>
      )}
    </header>
  );
}

export default function Page(): ReactElement {
  const [route, setRoute] = useState("");
  const [me, setMe] = useState<Me | null>(null);
  const [health, setHealth] = useState<Health>();
  const [cities, setCities] = useState<City[]>([]);
  const [login, toggle] = useState(false);
  const [authorize, consent] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [reload, retry] = useState(0);
  const [version, notify] = useState(0);
  const [market, touch] = useState(0);
  const [active, open] = useState<Order>();
  const [requests, number] = useState(0);
  const user = me?.id;
  const online = me?.provider?.online;
  const next = useRef("");
  const inbox = useRef<Inbox | null>(null);
  const seq = useRef(0);

  const refresh = useCallback(async (): Promise<void> => {
    const request = ++seq.current;
    try {
      const profile = await api<Me | null>("/auth/session");
      if (request === seq.current) {
        setMe(profile);
        if (!profile) {
          open(undefined);
          number(0);
        }
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        if (request === seq.current) {
          setMe(null);
          open(undefined);
          number(0);
        }
      } else throw e;
    }
  }, []);

  useEffect(() => {
    function update(): void {
      setRoute(routeFromBrowser());
      window.scrollTo(0, 0);
    }
    update();
    consent(new URLSearchParams(location.search).get("authorize"));
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);

  useEffect(() => {
    let alive = true;
    setError("");
    void Promise.all([api<City[]>("/cities"), api<Health>("/health"), refresh()])
      .then(([areas, config]) => {
        if (!alive) return;
        if (!areas.length) throw new Error("Список городов недоступен");
        setCities(areas);
        setHealth(config);
      })
      .catch((e) => {
        if (alive) setError(failure(e));
      });
    return () => {
      alive = false;
    };
  }, [refresh, reload]);

  useEffect(() => {
    if (health && !me && (route || authorize)) toggle(true);
  }, [health, route, authorize, me]);

  useEffect(() => {
    if (!user) return;
    let disposed = false;
    let socket: WebSocket | undefined;
    let backoff = 1000;
    let reconnect: number;
    function connect(): void {
      if (disposed) return;
      socket = new WebSocket(
        (location.protocol === "https:" ? "wss" : "ws") + "://" + location.host + "/api/ws",
      );
      socket.onopen = () => {
        backoff = 1000;
        notify((x) => x + 1);
      };
      socket.onmessage = ({ data }) => {
        try {
          const msg: Delivery | { type: "availability" | "order" | "wallet" | "offers" | "refresh" } =
            JSON.parse(data);
          if (msg.type === "message" && inbox.current?.(msg)) return;
          if (msg.type === "availability") {
            touch((x) => x + 1);
            return;
          }
          if (msg.type === "wallet") void refresh().catch(() => {});
          notify((x) => x + 1);
        } catch {
          return;
        }
      };
      socket.onclose = () => {
        if (!disposed) {
          reconnect = window.setTimeout(connect, backoff);
          backoff = Math.min(backoff * 2, 30000);
        }
      };
    }
    function sync(): void {
      if (document.hidden) return;
      void refresh().catch(() => {});
      notify((x) => x + 1);
    }
    connect();
    const poll = window.setInterval(sync, 20000);
    document.addEventListener("visibilitychange", sync);
    return () => {
      disposed = true;
      window.clearTimeout(reconnect);
      window.clearInterval(poll);
      socket?.close();
      document.removeEventListener("visibilitychange", sync);
    };
  }, [user, refresh]);

  useEffect(() => {
    if (!online) return;
    const beat = (): void => {
      void post("/provider/heartbeat").catch(() => {});
    };
    beat();
    const timer = setInterval(beat, 25000);
    return () => clearInterval(timer);
  }, [online]);

  useEffect(() => {
    if (!health) return;
    function reload(): void {
      void api<City[]>("/cities")
        .then((c) => {
          if (c.length) setCities(c);
        })
        .catch(() => {});
    }
    const timer = window.setTimeout(reload, 1000);
    const poll = window.setInterval(reload, 30000);
    return () => {
      clearTimeout(timer);
      clearInterval(poll);
    };
  }, [health, market]);

  useEffect(() => {
    if (!user) return;
    const ac = new AbortController();
    const timer = setTimeout(
      () =>
        void api<Orders>("/orders", "GET", undefined, ac.signal)
          .then((result) => {
            const list = result.orders.filter((o) =>
              ["accepted", "live", "pending", "paused", "open"].includes(o.status),
            );
            open(list.find((o) => o.my_role === "provider" && o.status === "pending") || list[0]);
            number(
              result.offers.length +
                list.filter((o) => o.status === "pending" && o.my_role === "provider").length,
            );
          })
          .catch(() => {}),
      250,
    );
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [user, version, route]);

  function to(path: string): void {
    if (path && !me) {
      next.current = path;
      toggle(true);
      return;
    }
    if (path === "" && !route) {
      touch((x) => x + 1);
      retry((x) => x + 1);
      return;
    }
    navigate(path);
  }

  function cancel(): void {
    next.current = "";
    toggle(false);
    if (authorize) {
      location.replace("/app/");
      return;
    }
    if (route) navigate("");
  }

  async function loggedIn(): Promise<void> {
    try {
      await refresh();
      toggle(false);
      if (next.current) {
        navigate(next.current);
        next.current = "";
      }
      touch((x) => x + 1);
    } catch (e) {
      setError(failure(e));
    }
  }

  if (error)
    return (
      <main className="center">
        <Warning text={error} retry={() => retry((x) => x + 1)} />
      </main>
    );
  if (!health)
    return (
      <main className="center">
        <Loading />
      </main>
    );

  const order = route.startsWith("order/") ? route.slice(6) : "";
  return (
    <main className={order ? "on-call" : route ? "sub-page" : "landing"}>
      <Header route={route} me={me} to={to} login={() => toggle(true)} count={requests} />
      {(!route || !me) && (
        <Discover
          key={reload}
          cities={cities}
          me={me}
          health={health}
          nav={to}
          version={market}
          login={() => toggle(true)}
        />
      )}
      {me && route && (
        <div className={order ? "call-shell" : "scroll-page"}>
          {order ? (
            <Session
              key={order}
              id={order}
              me={me}
              nav={to}
              version={version}
              refresh={refresh}
              health={health}
              inbox={inbox}
            />
          ) : route === "orders" ? (
            <HistoryPage me={me} nav={to} version={version} />
          ) : ["wallet", "agents", "admin"].includes(route) ? (
            <Account key={route} section={route} nav={to} refresh={refresh} me={me} version={version} />
          ) : (
            <ProfilePage
              key={route}
              startAsProvider={route === "provider"}
              me={me}
              cities={cities}
              nav={to}
              refresh={refresh}
            />
          )}
        </div>
      )}
      {!order && active && route !== "orders" && (
        <button className="ongoing" onClick={() => to("order/" + active.id)}>
          <i className="dot" />
          {active.my_role === "provider" && active.status === "pending" ? "Новый заказ" : "Текущий заказ"}
          <ArrowRight size={18} />
        </button>
      )}
      {login && <Login close={cancel} done={() => void loggedIn()} demo={health.mode === "sandbox"} />}
      {me && authorize && <Consent query={authorize} />}
    </main>
  );
}
