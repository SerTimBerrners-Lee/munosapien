export type Point = { lat: number; lon: number };

export type City = Point & {
  slug: string;
  name: string;
  district: string;
  country: string;
  iso: string;
  zone: string;
  online: number;
  period: string | null;
  source: string | null;
  hourly_usd: number | null;
  gram_usd: number | null;
  fx_at: string | null;
};

export type Device = "phone" | "glasses" | "external" | "stream" | "360";

export type Mobility = "walk" | "bike" | "ride" | "other";

export type Preferences = Point & {
  area?: City;
  city: string;
  device: Device;
  movement: Mobility;
  eta: number;
  hourly: number;
  max_minutes: number;
  from_hour: number;
  to_hour: number;
  online: boolean;
  timezone: string;
};

export type Diagnostic = {
  width: number;
  height: number;
  frames: number;
  seconds: number;
  latency_ms: number;
  dropped: number;
  privacy: boolean;
};

export type Provider = Preferences & {
  alias: string;
  lang: string;
  quality: number;
  rating: number;
  reviews: number;
  meters: number;
  id: string;
  demo: boolean;
};

export type Profile = Preferences & {
  visible: boolean;
  quality: number;
  equipment: Diagnostic | null;
  verified_handsfree: boolean;
  verified_360: boolean;
};

export type Rating = {
  rating: number;
  reviews: number;
  faults: number;
  as_provider: boolean;
  connection: number | null;
  picture: number | null;
  service: number | null;
  no_shows: number;
  complaints: number;
};

export type Network = "mainnet" | "testnet" | "sandbox";

export type Me = {
  id: string;
  alias: string;
  email: string;
  lang: string;
  balance: number;
  held: number;
  earned: number;
  ratings: Rating[];
  provider: Profile | null;
  sandbox: boolean;
  admin: boolean;
  network: Network;
};

export type Status =
  | "pending"
  | "open"
  | "accepted"
  | "live"
  | "paused"
  | "completed"
  | "cancelled"
  | "expired"
  | "disputed"
  | "settled";

export type Progress = Point & {
  meters: number;
  at: number;
  speed: number | null;
  accuracy: number;
  status: string;
};

export type OrderEvent = {
  actor: string | null;
  body: string;
  category: string;
  code: string;
  created_at: string;
  seq: number;
  valid_until: string | null;
};

export type Delivery = {
  type: "message";
  id: string;
  status: Status;
  supersedes: boolean;
  control_version: number;
  event: OrderEvent;
};

export type Inbox = (delivery: Delivery) => boolean;

export type Order = Point & {
  id: string;
  customer: string;
  provider: string | null;
  customer_name: string;
  provider_name: string | null;
  city: string;
  label: string;
  task: string;
  kind: "video" | "errand";
  status: Status;
  duration: number;
  amount: number;
  reserved: number;
  reason_text: string | null;
  location_version: number | null;
  control_version: number;
  paused_by: string | null;
  started_at: string | null;
  delegated: boolean;
  extension_minutes?: number[];
  demo_scene: number;
  eta: number | null;
  customer_rating: number | null;
  elapsed: number;
  rate: number;
  fee: number;
  final_cost: number;
  timer_start: string | null;
  server_time: string;
  scheduled_at: string;
  created_at: string;
  deadline: string;
  ready_at: string | null;
  demo: boolean;
  device: Device | null;
  my_role: "customer" | "provider";
  my_review: boolean;
  my_case: { id: string; resolution: string | null } | null;
  progress: Progress | null;
  events?: OrderEvent[];
};

export type Orders = { orders: Order[]; offers: Order[] };

export type Health = { ok: boolean; mode: Network; free_text: boolean; maps: boolean };

export type Place = Point & { name: string; area?: City };

export async function resolveArea(point: Point, city?: string): Promise<City> {
  return api<City>(
    "/area?lat=" + point.lat + "&lon=" + point.lon + (city ? "&city=" + encodeURIComponent(city) : ""),
  );
}

export type Catalog = {
  languages: string[];
  phrases: Record<string, Record<string, string>>;
  directions: string[];
  questions: string[];
  answers: string[];
};

export type Nav = (route: string) => void;

export type FormState = {
  busy: boolean;
  error: string;
  run: (fn: () => Promise<void>) => Promise<void>;
  reset: () => void;
};

export const GRAM = 1_000_000_000;

export const deviceText: Record<Device, string> = {
  phone: "Телефон",
  glasses: "Очки",
  external: "Внешняя камера",
  stream: "Сетевой поток",
  "360": "Камера 360°",
};

export const moveText: Record<Mobility, string> = {
  walk: "Пешком",
  bike: "Велосипед",
  ride: "Транспорт",
  other: "Другое",
};

export const languages: Record<string, string> = {
  ru: "Русский",
  en: "English",
  ja: "日本語",
  fr: "Français",
  tr: "Türkçe",
  es: "Español",
  zh: "中文",
  it: "Italiano",
};

export const reportCategories = new Map([
  ["unsafe", "Опасное действие"],
  ["unavailable", "Невыполнимое задание"],
  ["abuse", "Оскорбление или давление"],
  ["payment", "Оплата"],
  ["quality", "Качество услуги"],
  ["other", "Другое"],
]);

export const statusText: Record<Status, string> = {
  pending: "Ждём подтверждения",
  open: "Ищем исполнителя",
  accepted: "Подключение",
  live: "В процессе",
  paused: "На паузе",
  completed: "Ожидает расчёта",
  settled: "Завершён",
  cancelled: "Отменён",
  expired: "Время истекло",
  disputed: "На рассмотрении",
};

export function money(value: number, precision = 4): string {
  return (value / GRAM).toLocaleString("ru-RU", { maximumFractionDigits: precision }) + " GRAM";
}

export function parseGram(input: string): number | null {
  const amount = input.trim().replace(",", ".");

  if (!/^\d{1,5}(?:\.\d{1,9})?$/.test(amount)) return null;

  const [whole, fraction = ""] = amount.split(".");

  return Number(whole) * GRAM + Number(fraction.padEnd(9, "0"));
}

export function nanos(input: string): number {
  return parseGram(input) ?? 0;
}

export function shortTime(minutes: number): string {
  return minutes < 60
    ? `${minutes} мин`
    : minutes % 60
      ? `${Math.floor(minutes / 60)} ч ${minutes % 60} мин`
      : `${minutes / 60} ч`;
}

export function clock(seconds: number): string {
  const t = Math.max(0, Math.floor(seconds));
  const parts = [Math.floor(t / 60) % 60, t % 60];
  if (t >= 3600) parts.unshift(Math.floor(t / 3600));
  return parts.map((v) => String(v).padStart(2, "0")).join(":");
}

export function timeAt(zone: string, now: number): string {
  return new Date(now).toLocaleTimeString("ru-RU", { timeZone: zone, hour: "2-digit", minute: "2-digit" });
}

export function when(value: string): string {
  return new Date(value).toLocaleString("ru-RU", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function failure(e: unknown): string {
  return e instanceof Error ? e.message : "Не удалось выполнить действие";
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const multipart = body instanceof FormData;
  let res: Response;
  try {
    res = await fetch("/api" + path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      signal,
      headers: multipart ? { "x-muno": "web" } : { "content-type": "application/json" },
      body: multipart ? body : body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new Error("Нет связи с сервером");
  }
  if (!res.ok) {
    const data: unknown = await res.json().catch(() => null);
    const detail =
      data && typeof data === "object" && "error" in data
        ? String(data.error)
        : "Проверьте данные и повторите";
    throw new ApiError(detail, res.status);
  }
  return res.json();
}

export async function post<T>(path: string, body: unknown = {}): Promise<T> {
  return api<T>(path, "POST", body);
}

export async function action(id: string, name: string, extra: Record<string, unknown> = {}): Promise<Order> {
  return post<Order>(`/orders/${id}/actions`, { action: name, request_key: crypto.randomUUID(), ...extra });
}

export function locate(): Promise<Point> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Геолокация недоступна"));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => resolve({ lat: coords.latitude, lon: coords.longitude }),
      () => reject(new Error("Не удалось определить местоположение")),
      { enableHighAccuracy: true, maximumAge: 15000, timeout: 10000 },
    );
  });
}

export function localIcon(p: Provider): string {
  return p.movement === "bike" ? "bike" : p.device;
}
