import { type ReactElement, useRef, useState, useEffect } from "react";
import {
  ArrowRight,
  AudioLines,
  Bike,
  Camera,
  ChevronRight,
  Clock,
  Coins,
  Glasses,
  Hourglass,
  Info,
  KeyRound,
  Languages,
  LogOut,
  MapPin,
  Settings2,
  ShieldCheck,
  Star,
  UserRound,
  Wallet,
  Wifi,
} from "lucide-react";
import {
  api,
  deviceText,
  GRAM,
  languages,
  locate,
  money,
  moveText,
  nanos,
  post,
  resolveArea,
  shortTime,
  type Place,
  type City,
  type Device,
  type Diagnostic,
  type Me,
  type Mobility,
  type Nav,
  type Preferences,
} from "./api";
import { Item, Modal, Segments, Warning, useForm } from "./ui";
import { cameras, protect, type Feed } from "./media";

type Props = { me: Me; cities: City[]; nav: Nav; refresh: () => Promise<void>; startAsProvider?: boolean };
const grades: Record<number, string> = {
  0: "Standard",
  10: "HD",
  20: "Hands Free",
  30: "Pro",
  40: "Immersive 360°",
};

function Settings({
  me,
  close,
  refresh,
}: {
  me: Me;
  close: () => void;
  refresh: () => Promise<void>;
}): ReactElement {
  const [name, setName] = useState(me.alias);
  const [lang, setLang] = useState(me.lang);
  const form = useForm();
  return (
    <Modal title="Настройки" close={close}>
      <div className="stack">
        <label>
          Псевдоним
          <input maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Язык команд
          <select value={lang} onChange={(e) => setLang(e.target.value)}>
            {Object.entries(languages).map(([v, s]) => (
              <option key={v} value={v}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <Warning text={form.error} />
        <button
          className="primary"
          disabled={form.busy}
          onClick={() =>
            void form.run(async () => {
              await api("/me", "PATCH", { alias: name, lang });
              await refresh();
              close();
            })
          }
        >
          Сохранить
        </button>
      </div>
    </Modal>
  );
}

function CameraTest({ close, after }: { close: () => void; after: () => Promise<void> }): ReactElement {
  const el = useRef<HTMLVideoElement>(null);
  const feed = useRef<Feed | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [device, setDevice] = useState(localStorage.getItem("videoDevice") || "");
  const [measured, setResult] = useState<Diagnostic>();
  const [remaining, setRemaining] = useState(0);
  const [issue, setIssue] = useState("");
  const [grade, setGrade] = useState<number>();
  const mounted = useRef(true);
  const form = useForm();

  useEffect(() => {
    mounted.current = true;
    void cameras()
      .then(setDevices)
      .catch(() => setDevices([]));
    return () => {
      mounted.current = false;
      feed.current?.close();
    };
  }, []);

  async function begin(): Promise<void> {
    setIssue("");
    setResult(undefined);
    setGrade(undefined);
    const live = await protect(device, setIssue);
    if (!mounted.current || !el.current) {
      live.close();
      return;
    }
    feed.current = live;
    try {
      el.current.srcObject = live.stream;
      await el.current.play();
      setDevices(await cameras());
      for (let i = 5; i > 0; i--) {
        setRemaining(i);
        await new Promise((resolve) => setTimeout(resolve, 1000));
        if (!mounted.current) return;
      }
      const result = live.metrics();
      setResult(result);
      const data = await post<{ quality: number }>("/provider/check", result);
      setGrade(data.quality);
      localStorage.setItem("videoDevice", device);
      await after();
    } finally {
      live.close();
      setRemaining(0);
    }
  }
  return (
    <Modal title="Проверка камеры" close={close}>
      <div className="stack">
        <video
          autoPlay
          playsInline
          muted
          className="preview"
          ref={el}
          style={{ display: form.busy ? "block" : "none" }}
        />
        <label>
          Источник видео
          <select disabled={form.busy} value={device} onChange={(e) => setDevice(e.target.value)}>
            <option value="">Основная камера</option>
            {devices
              .filter((d) => d.deviceId)
              .map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || "Камера " + (i + 1)}
                </option>
              ))}
          </select>
        </label>
        {measured && (
          <div className="summary">
            <Item icon={<Camera />} title="Изображение" value={measured.width + " × " + measured.height} />
            <Item
              icon={<AudioLines />}
              title="Частота"
              value={(measured.frames / measured.seconds).toFixed(1) + " кадр/с"}
            />
            <Item icon={<Clock />} title="Обработка кадра" value={Math.round(measured.latency_ms) + " мс"} />
            {grade !== undefined && (
              <Item icon={<ShieldCheck />} title={grades[grade]} value={"+" + grade + "%"} />
            )}
          </div>
        )}
        <Warning text={form.error || issue} />
        <button className="primary" disabled={form.busy} onClick={() => void form.run(begin)}>
          {form.busy
            ? remaining
              ? "Проверка · " + remaining
              : "Запуск камеры"
            : grade === undefined
              ? "Начать проверку"
              : "Проверить ещё раз"}
        </button>
      </div>
    </Modal>
  );
}

function hostDefaults(city: City): Preferences {
  return {
    city: city.slug,
    hourly: 12 * GRAM,
    eta: 1,
    device: "phone",
    movement: "walk",
    from_hour: 0,
    to_hour: 24,
    max_minutes: 120,
    lat: city.lat,
    lon: city.lon,
    timezone: city.zone,
    online: false,
  };
}

function hour(i: number): string {
  return String(i).padStart(2, "0") + ":00";
}

function WorkArea({
  city,
  cities,
  select,
}: {
  city: City;
  cities: City[];
  select: (p: Partial<Preferences>) => void;
}): ReactElement {
  const [query, change] = useState<string | null>(null);
  const [places, setPlaces] = useState<Place[]>([]);
  const form = useForm();
  useEffect(() => {
    setPlaces([]);
    if (!query || query.trim().length < 2) return;
    const ac = new AbortController();
    const timer = setTimeout(() => {
      void form.run(async () => {
        try {
          const rows = await api<Place[]>(
            "/places?q=" + encodeURIComponent(query.trim()),
            "GET",
            undefined,
            ac.signal,
          );
          if (!ac.signal.aborted) setPlaces(rows);
        } catch (e) {
          if (!ac.signal.aborted) throw e;
        }
      });
    }, 260);
    return () => {
      ac.abort();
      clearTimeout(timer);
    };
  }, [query, form.run]);

  async function choose(place: Place): Promise<void> {
    const area = await resolveArea(place, place.area?.slug);
    select({ city: area.slug, area, lat: place.lat, lon: place.lon, timezone: area.zone });
    change(null);
  }
  return (
    <>
      <label>
        Город
        <input
          autoComplete="off"
          value={query ?? city.name}
          onFocus={(e) => e.target.select()}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              if (places[0]) void form.run(() => choose(places[0]));
            }
          }}
        />
      </label>
      {query !== null && (
        <div className="region-list">
          {(query.trim().length < 2 ? cities : places).map((place, i) => (
            <button type="button" className="row" key={i} onClick={() => void form.run(() => choose(place))}>
              <MapPin size={18} />
              {place.name}
            </button>
          ))}
          <button type="button" className="under" onClick={() => change(null)}>
            Отмена
          </button>
        </div>
      )}
      <button
        className="second"
        type="button"
        disabled={form.busy}
        onClick={() => void form.run(async () => choose({ ...(await locate()), name: "" }))}
      >
        <MapPin size={19} />
        Моё местоположение
      </button>
      <Warning text={form.error} />
    </>
  );
}

export function ProfilePage({ me, cities, nav, refresh, startAsProvider }: Props): ReactElement {
  const [provider, role] = useState(
    () => startAsProvider || !!me.provider?.online || sessionStorage.getItem("role") === "provider",
  );
  const [settings, setSettings] = useState(false);
  const [rating, showRating] = useState(false);
  const [edit, setEdit] = useState(false);
  const [camera, setCamera] = useState(false);
  const [p, setP] = useState<Preferences>(me.provider || hostDefaults(cities[0]));
  const [amount, rate] = useState(String(p.hourly / GRAM));
  const [tip, setTip] = useState("");
  const form = useForm();
  const city = p.area || cities.find((c) => c.slug === p.city) || cities[0];
  const stars = me.ratings.find((r) => r.as_provider === provider);
  const percent = me.provider?.device === p.device ? me.provider?.quality || 0 : 0;
  const hourly = city.hourly_usd ? city.hourly_usd * (1 + percent / 100) : null;
  const suggest = hourly && city.gram_usd ? Math.round((hourly / city.gram_usd) * 100) / 100 : null;
  const display = me.provider;
  function modify(patch: Partial<Preferences>): void {
    setP((current) => ({ ...current, ...patch }));
  }

  async function save(online: boolean): Promise<void> {
    setTip("");
    const next = { ...p, hourly: nanos(amount), online };
    const stored = await post<Preferences>("/provider", next);
    setP(stored);
    setEdit(false);
    sessionStorage.setItem("role", "provider");
    await refresh();
  }
  async function toggle(): Promise<void> {
    if (display?.online) {
      await post("/provider/offline");
      await refresh();
      modify({ online: false });
    } else {
      await save(true);
      setTip("Статус обновлён");
    }
  }
  return (
    <section className="paper">
      <div className="flex between">
        <h1>Профиль</h1>
        <button aria-label="Настройки" className="circle" onClick={() => setSettings(true)}>
          <Settings2 />
        </button>
      </div>
      <div className="flex identity">
        <div className="avatar">
          <UserRound size={40} strokeWidth={1.7} />
        </div>
        <div>
          <h2>{me.alias}</h2>
          {stars?.reviews || stars?.faults ? (
            <button className="flex" aria-label="Подробнее о рейтинге" onClick={() => showRating(true)}>
              <Star size={15} fill="currentColor" />
              {stars.rating.toFixed(2)}
              <ChevronRight size={16} />
            </button>
          ) : (
            <span className="muted">Новый профиль</span>
          )}
        </div>
      </div>
      <Segments
        items={["customer", "provider"]}
        selected={provider ? "provider" : "customer"}
        change={(v) => {
          role(v === "provider");
          sessionStorage.setItem("role", v);
          form.reset();
        }}
        label={(v) => (v === "provider" ? "Исполнитель" : "Заказчик")}
      />
      {provider ? (
        <div className="list">
          <Item
            icon={<Glasses />}
            title="Оборудование"
            value={deviceText[p.device]}
            select={() => setEdit(true)}
          />
          <Item icon={<MapPin />} title="Место" value={city.name} select={() => setEdit(true)} />
          <Item
            icon={<Bike />}
            title="Передвижение"
            value={moveText[p.movement]}
            select={() => setEdit(true)}
          />
          <Item
            icon={<Wifi />}
            title="Подключение"
            value={"За " + p.eta + " мин"}
            select={() => setEdit(true)}
          />
          <Item
            icon={<Clock />}
            title="Рабочее время"
            value={hour(p.from_hour) + " – " + hour(p.to_hour)}
            select={() => setEdit(true)}
          />
          <Item
            icon={<Hourglass />}
            title="Длительность"
            value={"До " + shortTime(p.max_minutes)}
            select={() => setEdit(true)}
          />
          <Item icon={<Coins />} title="Ставка" value={money(p.hourly) + "/ч"} select={() => setEdit(true)} />
          <div className="statement">
            <span>Комиссия</span>
            <span>10%</span>
          </div>
          <div className="statement">
            <span>Вы получите</span>
            <b>{money(p.hourly - Math.floor(p.hourly / 10))}/ч</b>
          </div>
          {hourly && (
            <div className="suggest">
              <div className="statement">
                <span>Рекомендация {percent > 0 ? "+" + percent + "%" : ""}</span>
                <b>{suggest ? suggest + " GRAM/ч" : hourly.toFixed(2) + " USD/ч"}</b>
              </div>
              <small>
                ILOSTAT · {city.country} · {city.period}
                {city.source?.includes("EMTA") ? " · расчёт из месячной зарплаты" : ""}
              </small>
            </div>
          )}
          <button
            className="row"
            onClick={() =>
              void form.run(async () => {
                if (!display) await save(false);
                setCamera(true);
              })
            }
          >
            <Camera />
            Проверка камеры<span className="push muted">{display?.equipment ? grades[percent] : ""}</span>
            <ChevronRight size={18} />
          </button>
          <Warning text={form.error} />
          {display?.online && (
            <div className="notice">
              {display.visible ? "Вы на линии" : "Профиль вне выдачи · проверьте время работы и заказы"}
            </div>
          )}
          <button className="primary line" disabled={form.busy} onClick={() => void form.run(toggle)}>
            {display?.online ? "Выйти с линии" : "Выйти на линию"}
          </button>
          {tip && display?.online && (
            <button className="second" onClick={() => nav("orders")}>
              Входящие заявки
              <ArrowRight size={18} />
            </button>
          )}
        </div>
      ) : (
        <div className="list">
          <Item icon={<Wallet />} title="Кошелёк" value={money(me.balance)} select={() => nav("wallet")} />
          <Item
            icon={<Languages />}
            title="Язык команд"
            value={languages[me.lang]}
            select={() => setSettings(true)}
          />
          <Item icon={<KeyRound />} title="Доступ ИИ-агентов" select={() => nav("agents")} />
          <Item icon={<Info />} title="О проекте Munosapien" select={() => location.assign("/")} />
          {me.admin && <Item icon={<ShieldCheck />} title="Модерация" select={() => nav("admin")} />}
          <Item
            icon={<LogOut />}
            title="Выйти"
            select={() =>
              void form.run(async () => {
                await post("/auth/logout");
                sessionStorage.clear();
                location.replace("/app/");
              })
            }
          />
          <Warning text={form.error} />
        </div>
      )}
      {settings && <Settings close={() => setSettings(false)} me={me} refresh={refresh} />}
      {rating && stars && (
        <Modal title={provider ? "Рейтинг исполнителя" : "Рейтинг заказчика"} close={() => showRating(false)}>
          <div className="summary">
            <div className="statement">
              Рейтинг<b>{stars.rating.toFixed(2)} / 5</b>
            </div>
            <div className="statement">
              Оценок<b>{stars.reviews}</b>
            </div>
            {stars.service !== null && (
              <div className="statement">
                {provider ? "Качество услуги" : "Качество заданий"}
                <b>{stars.service.toFixed(2)}</b>
              </div>
            )}
            {stars.connection !== null && (
              <div className="statement">
                Связь<b>{stars.connection.toFixed(2)}</b>
              </div>
            )}
            {stars.picture !== null && (
              <div className="statement">
                Картинка<b>{stars.picture.toFixed(2)}</b>
              </div>
            )}
            {stars.no_shows > 0 && (
              <div className="statement">
                Неявки<b>{stars.no_shows}</b>
              </div>
            )}
            {stars.complaints > 0 && (
              <div className="statement">
                Подтверждённые жалобы<b>{stars.complaints}</b>
              </div>
            )}
          </div>
        </Modal>
      )}
      {camera && <CameraTest close={() => setCamera(false)} after={refresh} />}
      {edit && (
        <Modal
          title="Параметры работы"
          close={() => {
            const old = me.provider || hostDefaults(cities[0]);
            setP(old);
            rate(String(old.hourly / GRAM));
            setEdit(false);
            form.reset();
          }}
        >
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void form.run(() => save(!!display?.online));
            }}
          >
            <WorkArea city={city} cities={cities} select={modify} />
            <div className="muted">
              {p.lat.toFixed(4)}, {p.lon.toFixed(4)} · {p.timezone}
            </div>
            <div className="fields">
              <label>
                Оборудование
                <select value={p.device} onChange={(e) => modify({ device: e.target.value as Device })}>
                  {Object.entries(deviceText).map(([key, title]) => (
                    <option key={key} value={key}>
                      {title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Передвижение
                <select value={p.movement} onChange={(e) => modify({ movement: e.target.value as Mobility })}>
                  {Object.entries(moveText).map(([key, title]) => (
                    <option key={key} value={key}>
                      {title}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="fields">
              <label>
                Подключение
                <select value={p.eta} onChange={(e) => modify({ eta: +e.target.value })}>
                  {Array.from({ length: 10 }, (_, i) => (
                    <option key={i} value={i + 1}>
                      {i + 1} мин
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Длительность
                <select value={p.max_minutes} onChange={(e) => modify({ max_minutes: +e.target.value })}>
                  {[15, 30, 60, 120].map((v) => (
                    <option key={v} value={v}>
                      {shortTime(v)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="fields">
              <label>
                Начало
                <select value={p.from_hour} onChange={(e) => modify({ from_hour: +e.target.value })}>
                  {Array.from({ length: 24 }, (_, i) => (
                    <option key={i} value={i}>
                      {hour(i)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Окончание
                <select value={p.to_hour} onChange={(e) => modify({ to_hour: +e.target.value })}>
                  {Array.from({ length: 24 }, (_, i) => (
                    <option key={i} value={i + 1}>
                      {hour(i + 1)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              Ставка, GRAM/ч
              <input
                required
                type="number"
                step="0.01"
                min="0.01"
                max="1000"
                value={amount}
                onChange={(e) => rate(e.target.value)}
              />
            </label>
            {suggest && (
              <button type="button" className="under" onClick={() => rate(String(suggest))}>
                Рекомендуемая ставка {suggest} GRAM/ч
              </button>
            )}
            <div className="statement">
              <span>После комиссии 10%</span>
              <b>{money(Math.ceil(nanos(amount) * 0.9))}/ч</b>
            </div>
            <Warning text={form.error} />
            <button className="primary" disabled={form.busy}>
              Сохранить
            </button>
          </form>
        </Modal>
      )}
    </section>
  );
}
