import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import dynamic from "next/dynamic";
import {
  ArrowRight,
  Bike,
  Camera,
  ChevronDown,
  ChevronRight,
  Clock3,
  Glasses,
  Locate,
  Map as MapIcon,
  MapPin,
  Mic,
  Search,
  Smartphone,
  Star,
  Video,
  Wallet,
  X,
} from "lucide-react";
import {
  api,
  post,
  resolveArea,
  nanos,
  money,
  shortTime,
  timeAt,
  when,
  failure,
  deviceText,
  moveText,
  GRAM,
  type City,
  type Point,
  type Provider,
  type Me,
  type Place,
  type Health,
  type Order,
  type Nav,
} from "./api";
import { Back, Segments, Modal, Loading, Warning, useForm, useNow } from "./ui";
import { listen } from "./speech";

const WorldMap = dynamic(() => import("./map"), { ssr: false });

type Props = { me: Me | null; cities: City[]; health: Health; nav: Nav; login: () => void; version: number };

function Proximity({ city, now }: { city: City; now: number }): ReactElement {
  return (
    <span className="subtext">
      {city.online > 0 && <i className="dot" />}
      {city.online} онлайн <span className="separator">·</span> {now ? timeAt(city.zone, now) : ""}
    </span>
  );
}

function PersonIcon({ person: p }: { person: Provider }): ReactElement {
  const Icon =
    p.movement === "bike"
      ? Bike
      : p.device === "phone"
        ? Smartphone
        : p.device === "glasses"
          ? Glasses
          : Camera;
  return (
    <div className={"device-pic " + p.device}>
      <Icon size={40} strokeWidth={2} />
    </div>
  );
}

export function Discover({ me, cities, health, nav, login, version }: Props): ReactElement {
  const [arrival] = useState(() => {
    const slug = new URLSearchParams(location.search).get("city");

    return cities.find((item) => item.slug === slug);
  });
  const [slug, change] = useState(arrival?.slug ?? cities[0].slug);
  const [other, include] = useState<City>();
  const city = cities.find((c) => c.slug === slug) ?? other ?? cities[0];
  const request = useRef(0);
  const [point, setPoint] = useState<Point>(city);
  const [label, setLabel] = useState(city.district + ", " + city.name);
  const [page, setPage] = useState<"home" | "select" | "checkout" | "open">(arrival ? "select" : "home");
  const [showMap, setMap] = useState(false);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState(false);
  const [results, setResults] = useState<Place[]>([]);
  const [people, setPeople] = useState<Provider[]>([]);
  const [selected, setSelected] = useState("");
  const [fetching, setFetching] = useState(true);
  const [fetchError, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const [minutes, setMin] = useState(30);
  const [voice, hearing] = useState(false);
  const [micFail, setMicFail] = useState("");
  const [filters, setFilters] = useState(false);
  const [onlyReady, setOnlyReady] = useState(false);
  const [onlyHands, setOnlyHands] = useState(false);
  const [area, setRadius] = useState(3000);
  const [scroll, setScroll] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const now = useNow(20000);
  const home = page === "home";
  const subset = useMemo(
    () =>
      people.filter((p) => p.id !== me?.id && (!onlyReady || p.eta === 1) && (!onlyHands || p.quality >= 20)),
    [people, me?.id, onlyReady, onlyHands],
  );
  const active = subset.find((p) => p.id === selected) ?? subset[0];

  useEffect(() => {
    // Consume this entry point once, so returning home does not reopen the same city.
    const url = new URL(location.href);
    if (url.searchParams.has("city")) {
      url.searchParams.delete("city");
      history.replaceState(history.state, "", url);
    }
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    async function fetchPeople(): Promise<void> {
      try {
        const data = await api<Provider[]>(
          `/providers?lat=${point.lat}&lon=${point.lon}&minutes=${minutes}&radius=${area}`,
          "GET",
          undefined,
          ac.signal,
        );
        if (ac.signal.aborted) return;
        setPeople(data);
        setError("");
      } catch (e) {
        if (!ac.signal.aborted) setError(failure(e));
      } finally {
        if (!ac.signal.aborted) setFetching(false);
      }
    }
    void fetchPeople();
    const timer = setInterval(() => void fetchPeople(), 25000);
    return () => {
      ac.abort();
      clearInterval(timer);
    };
  }, [point.lat, point.lon, minutes, version, retry, area]);

  useEffect(() => {
    setResults([]);
    if (q.trim().length < 2) return;
    const ac = new AbortController();
    const timer = setTimeout(() => {
      api<Place[]>("/places?q=" + encodeURIComponent(q), "GET", undefined, ac.signal)
        .then((data) => {
          if (!ac.signal.aborted) setResults(data.filter((hit) => !("slug" in hit)));
        })
        .catch((e) => {
          if (!ac.signal.aborted) setMicFail(failure(e));
        });
    }, 380);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [q, me?.id, health.maps]);

  function enter(p: Point, name: string, which?: City): void {
    request.current++;
    if (which) {
      include(which);
      change(which.slug);
    }
    setLabel(name);
    setPoint({ lat: p.lat, lon: p.lon });
    setPeople([]);
    setSelected("");
    setFetching(true);
    setRetry((x) => x + 1);
    setQ("");
    setSearch(false);
    setMap(false);
    setPage("select");
    panel.current?.scrollTo(0, 0);
  }

  function selectCity(c: City): void {
    enter(c, c.district + ", " + c.name, c);
  }

  function choose(p: Provider): void {
    setSelected(p.id);
    setPage("select");
    setMap(false);
    setSearch(false);
    setQ("");
    setTimeout(
      () =>
        document.getElementById("provider-" + p.id)?.scrollIntoView({ block: "nearest", behavior: "smooth" }),
      50,
    );
  }
  function back(): void {
    if (page === "select" || showMap) {
      setPage("home");
      setMap(false);
      setSelected("");
      setPoint(city);
      setLabel(city.district + ", " + city.name);
      setOnlyHands(false);
      setOnlyReady(false);
      setRadius(3000);
      setScroll(false);
    } else {
      setPage("select");
    }
    panel.current?.scrollTo(0, 0);
  }
  function pin(p: Point): void {
    openPlace({ ...p, name: `${p.lat.toFixed(5)}, ${p.lon.toFixed(5)}` });
  }
  function openPlace(place: Place): void {
    if (place.area) {
      enter(place, place.name, place.area);
      return;
    }
    const n = ++request.current;
    void resolveArea(place)
      .then((region) => {
        if (n === request.current) enter(place, place.name, region);
      })
      .catch((e) => {
        if (n === request.current) setMicFail(failure(e));
      });
  }
  const term = q.toLocaleLowerCase().trim();
  const list = cities.filter((c) =>
    [c.name, c.country, c.slug, c.district].some((s) => s.toLowerCase().includes(term)),
  );
  const checkout = page === "checkout" || page === "open";
  const markerPeople = subset;
  const start = (open: boolean): void => {
    if (!me) {
      login();
      return;
    }
    if (!open) setSelected(active.id);
    setPage(open ? "open" : "checkout");
    panel.current?.scrollTo(0, 0);
  };
  async function speak(): Promise<void> {
    hearing(true);
    setMicFail("");
    try {
      setQ(await listen(me?.lang || "ru"));
      setSearch(true);
    } catch (e) {
      setMicFail(failure(e));
    } finally {
      hearing(false);
    }
  }

  return (
    <div
      className={`explore ${home ? "home" : "chosen"} ${showMap ? "show-map" : ""} ${checkout ? "checkout" : ""} ${scroll ? "expanded" : ""}`}
    >
      <div className="explore-map">
        <WorldMap
          center={point}
          people={markerPeople}
          current={home ? "" : active?.id}
          target={home ? undefined : point}
          choose={checkout ? undefined : choose}
          pin={checkout ? undefined : pin}
          city={city.name}
          title={home ? city.district + ", " + city.name : undefined}
          time={now ? timeAt(city.zone, now) : ""}
          display={showMap}
          home={home}
        />
        <div className="map-back">
          <Back go={back} />
        </div>
      </div>
      <div className="panel" ref={panel}>
        {!home && (
          <button aria-label="Развернуть панель" onClick={() => setScroll(!scroll)} className="grab">
            <span />
          </button>
        )}
        {home && (
          <>
            <div className="search-bar">
              <div className="search">
                <Search size={24} />
                <input
                  aria-label="Куда отправимся?"
                  placeholder="Куда отправимся?"
                  value={q}
                  onChange={(e) => {
                    setSearch(true);
                    setQ(e.target.value);
                  }}
                  onFocus={() => setSearch(true)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      if (list[0]) selectCity(list[0]);
                      else if (results[0]) openPlace(results[0]);
                    }
                    if (e.key === "Escape") {
                      setSearch(false);
                      setQ("");
                    }
                  }}
                />
                {search || q ? (
                  <button
                    aria-label="Очистить"
                    onClick={() => {
                      setQ("");
                      setSearch(false);
                    }}
                  >
                    <X size={20} />
                  </button>
                ) : (
                  <button
                    aria-label="Голосовой поиск"
                    className={voice ? "active-mic" : ""}
                    onClick={() => void speak()}
                  >
                    <Mic size={22} strokeWidth={2.5} />
                  </button>
                )}
              </div>
              <button className="circle mobile-map" title="Открыть карту" onClick={() => setMap(true)}>
                <MapIcon size={22} />
              </button>
            </div>
            <Warning text={micFail} />
            {search && (
              <button
                className="row pin-row"
                onClick={() => {
                  setSearch(false);
                  setQ("");
                  setMap(true);
                }}
              >
                <Locate size={22} />
                <b>Выбрать на карте</b>
                <ChevronRight className="push" size={18} />
              </button>
            )}
            {results.map((r, i) => (
              <button className="row" key={i} onClick={() => openPlace(r)}>
                <MapPin size={20} />
                {r.name}
              </button>
            ))}
            {!search && <h2 className="popular">Сейчас популярно</h2>}
            <div className="city-list">
              {list.map((c, i) => (
                <button
                  className={i === 0 && !search ? "feature city" : "city"}
                  key={c.slug}
                  onClick={() => selectCity(c)}
                >
                  <img src={"/cities/" + c.slug + ".webp"} alt="" loading={i < 4 ? "eager" : "lazy"} />
                  <div className="city-meta">
                    <div>
                      <h3>{c.name}</h3>
                      <Proximity city={c} now={now} />
                    </div>
                    {i === 0 && !search ? <ArrowRight size={27} /> : <ChevronRight size={21} />}
                  </div>
                </button>
              ))}
            </div>
          </>
        )}
        {page === "select" && (
          <>
            <div className="panel-head">
              <Back go={back} />
              <div className="grow">
                <h2>{label}</h2>
                <span className="muted">
                  {city.country} · {now ? timeAt(city.zone, now) : ""}
                </span>
              </div>
            </div>
            <Segments items={[15, 30, 60, 120]} selected={minutes} change={setMin} label={shortTime} />
            <div className="flex between filters-row">
              <h3>Исполнители</h3>
              <button className="small-link" onClick={() => setFilters(true)}>
                Фильтры {(onlyHands || onlyReady || area !== 3000) && "•"}
                <ChevronDown size={16} />
              </button>
            </div>
            {fetching ? <Loading /> : <Warning text={fetchError} retry={() => setRetry((i) => i + 1)} />}
            <div className="providers">
              {subset.map((p) => (
                <button
                  className="provider"
                  id={"provider-" + p.id}
                  key={p.id}
                  onClick={() => choose(p)}
                  aria-pressed={active?.id === p.id}
                >
                  <PersonIcon person={p} />
                  <div className="grow">
                    <div className="flex alias">
                      {p.alias}
                      {p.demo && <small>Демо</small>}
                      {(p.reviews > 0 || p.rating < 5) && (
                        <span className="rating">
                          <Star size={13} fill="currentColor" />
                          {p.rating.toFixed(2)}
                        </span>
                      )}
                    </div>
                    <div className="muted">
                      {deviceText[p.device]} · {p.eta} мин
                    </div>
                    <small>
                      {moveText[p.movement]} · до {shortTime(p.max_minutes)}
                    </small>
                  </div>
                  <div className="price">
                    {money(Math.ceil((p.hourly * minutes) / 60))}
                    <small>{money(p.hourly)}/ч</small>
                  </div>
                </button>
              ))}
            </div>
            <div className="dock">
              {active && (
                <button className="primary" onClick={() => start(false)}>
                  Заказать за {money(Math.ceil((active.hourly * minutes) / 60))}
                </button>
              )}
              <button className={active ? "second" : "primary"} onClick={() => start(true)}>
                <MapPin size={19} />
                Оставить заявку на точке
              </button>
            </div>
          </>
        )}
        {checkout && me && (
          <Checkout
            me={me}
            city={city}
            person={page === "open" ? undefined : people.find((p) => p.id === selected)}
            isOpen={page === "open"}
            minutes={minutes}
            point={point}
            label={label}
            back={back}
            nav={nav}
          />
        )}
      </div>
      {filters && (
        <Modal title="Фильтры" close={() => setFilters(false)}>
          <div className="stack">
            <label className="check">
              <input type="checkbox" checked={onlyReady} onChange={(e) => setOnlyReady(e.target.checked)} />
              Подключение за минуту
            </label>
            <label className="check">
              <input type="checkbox" checked={onlyHands} onChange={(e) => setOnlyHands(e.target.checked)} />
              Свободные руки
            </label>
            <label>
              Расстояние
              <Segments
                items={[1000, 3000, 10000, 30000]}
                selected={area}
                change={setRadius}
                label={(m) => m / 1000 + " км"}
              />
            </label>
            <button className="primary" onClick={() => setFilters(false)}>
              Показать
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

function Checkout({
  me,
  person,
  city,
  label,
  point,
  back,
  minutes,
  isOpen,
  nav,
}: {
  me: Me;
  person?: Provider;
  city: City;
  label: string;
  point: Point;
  minutes: number;
  isOpen: boolean;
  back: () => void;
  nav: Nav;
}): ReactElement {
  const [kind, setKind] = useState<"video" | "errand">("video");
  const [draft, setDraft] = useState<string | null>(null);
  const task = draft ?? (kind === "video" ? "Прогулка по району" : "Уточните стоимость товара");
  const [value, setValue] = useState("10");
  const [startAt, setStartAt] = useState("");
  const key = useRef("");
  const form = useForm();
  const amount = person ? Math.ceil((person.hourly * minutes) / 60) : nanos(value);
  const unavailable = !person && !isOpen;

  async function submit(): Promise<void> {
    if (!key.current) key.current = crypto.randomUUID();
    const order = await post<Order>("/orders", {
      request_key: key.current,
      city: city.slug,
      label,
      lat: point.lat,
      lon: point.lon,
      provider: person?.id ?? null,
      eta: person?.eta,
      minutes,
      kind,
      task,
      budget: amount,
      scheduled_at: startAt ? new Date(startAt).toISOString() : undefined,
    });
    nav("order/" + order.id);
  }
  return (
    <>
      <div className="panel-head">
        <Back go={back} />
        <h2>{isOpen ? "Заявка на точке" : "Подтвердите заказ"}</h2>
      </div>
      <div className="stack grow">
        {person && (
          <div className="flex">
            <PersonIcon person={person} />
            <div>
              <h3>{person.alias}</h3>
              <span className="muted">
                {deviceText[person.device]} · через {person.eta} мин
              </span>
            </div>
          </div>
        )}
        <div className="flex">
          <MapPin />
          <b>{label}</b>
        </div>
        <div className="flex">
          <Clock3 />
          <b>{shortTime(minutes)}</b>
          <span className="push muted">{startAt ? when(new Date(startAt).toISOString()) : "Сейчас"}</span>
        </div>
        <Segments
          items={["video", "errand"] as const}
          selected={kind}
          change={setKind}
          label={(v) => (v === "video" ? "С эфиром" : "Поручение")}
        />
        <label>
          Задача
          <textarea rows={2} maxLength={650} value={task} onChange={(e) => setDraft(e.target.value)} />
        </label>
        <div className="chips">
          {["Прогулка по району", "Покажите указанное место", "Уточните стоимость товара"].map((v) => (
            <button key={v} onClick={() => setDraft(v)}>
              {v}
            </button>
          ))}
        </div>
        <details>
          <summary>Запланировать</summary>
          <input type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
        </details>
        {isOpen && (
          <label>
            Максимальная сумма, GRAM
            <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
          </label>
        )}
        <div className="row">
          <Wallet size={21} />
          {me.sandbox ? "Тестовый баланс" : "Баланс"}
          <b className="push">{money(me.balance)}</b>
        </div>
        {person?.demo && (
          <span className="muted demo-label">
            <Video size={16} /> Демо · без реального исполнителя
          </span>
        )}
      </div>
      <div className="dock">
        <Warning text={unavailable ? "Исполнитель уже занят" : form.error} />
        {amount > me.balance ? (
          <button className="primary" onClick={() => nav("wallet")}>
            Перейти в кошелёк
          </button>
        ) : (
          <button
            className="primary"
            disabled={unavailable || form.busy || !amount || !task.trim()}
            onClick={() => void form.run(submit)}
          >
            Зарезервировать {money(amount)}
          </button>
        )}
        <button className="second" onClick={back}>
          Назад
        </button>
      </div>
    </>
  );
}
