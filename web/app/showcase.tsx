"use client";

import { type ReactElement, useEffect, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUpRight, MapPin, Menu, Play, X } from "lucide-react";
import { timeAt } from "../lib/api";
import { NearbyPhoto } from "./nearby-photo";

const pages = [
  ["#how", "Как это работает"],
  ["#cities", "Города"],
  ["#host", "Исполнителям"],
  ["#ai", "ИИ-агенты"],
  ["#faq", "Вопросы"],
] as const;

const scenes = [
  { id: "tokyo", name: "Токио", country: "Япония", zone: "Asia/Tokyo", view: "Вечер на улицах Токио" },
  {
    id: "istanbul",
    name: "Стамбул",
    country: "Турция",
    zone: "Europe/Istanbul",
    view: "Паром у Галатского моста в Стамбуле",
  },
  {
    id: "paris",
    name: "Париж",
    country: "Франция",
    zone: "Europe/Paris",
    view: "Утро с видом на Эйфелеву башню в Париже",
  },
] as const;

function forwardAppLinks(): void {
  const { search, hash } = location;
  const authorization = new URLSearchParams(search).has("authorize");
  const inApp = /^#\/?(?:wallet|orders|order\/[^/]+|profile|provider|agents|admin)$/.test(hash);

  if (authorization || inApp) location.replace("/app/" + search + hash);
}

export function IntroNav(): ReactElement {
  const [menu, setMenu] = useState(false);
  const [solid, setSolid] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const header = useRef<HTMLElement>(null);

  useEffect(() => {
    function scroll(): void {
      setSolid(window.scrollY > 50);
    }

    function onRoute(): void {
      forwardAppLinks();
      setMenu(false);
    }

    scroll();
    onRoute();
    window.addEventListener("scroll", scroll, { passive: true });
    window.addEventListener("hashchange", onRoute);

    return () => {
      window.removeEventListener("scroll", scroll);
      window.removeEventListener("hashchange", onRoute);
    };
  }, []);

  useEffect(() => {
    if (!menu) return;

    function escape(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        setMenu(false);
        toggle.current?.focus();
      }
    }

    function outside(event: Event): void {
      if (event.target instanceof Node && !header.current?.contains(event.target)) setMenu(false);
    }

    const desktop = matchMedia("(min-width: 1001px)");
    const close = (): void => setMenu(false);

    document.addEventListener("keydown", escape);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    desktop.addEventListener("change", close);

    return () => {
      document.removeEventListener("keydown", escape);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      desktop.removeEventListener("change", close);
    };
  }, [menu]);

  return (
    <header className="intro-nav" data-solid={solid || menu} data-menu={menu} ref={header}>
      <div className="shell nav-line">
        <a className="wordmark" href="#top" onClick={() => setMenu(false)}>
          Munosapien
        </a>
        <a className="open-app" href="/app/" aria-label="Открыть приложение">
          <span>
            Открыть<span className="app-word"> приложение</span>
          </span>
          <ArrowUpRight size={18} />
        </a>
        <button
          ref={toggle}
          className="menu-toggle"
          aria-label={menu ? "Закрыть меню" : "Открыть меню"}
          aria-expanded={menu}
          aria-controls="intro-links"
          onClick={() => setMenu(!menu)}
        >
          {menu ? <X /> : <Menu />}
        </button>
        <nav id="intro-links" aria-label="О проекте">
          {pages.map(([link, name]) => (
            <a key={link} href={link} onClick={() => setMenu(false)}>
              {name}
            </a>
          ))}
        </nav>
      </div>
    </header>
  );
}

function useLocalClock(): number {
  const [now, setNow] = useState(0);

  useEffect(() => {
    let timer: number;

    function tick(): void {
      clearTimeout(timer);
      if (document.hidden) return;
      const time = Date.now();
      setNow(time);
      timer = window.setTimeout(tick, 60000 - (time % 60000));
    }

    tick();
    document.addEventListener("visibilitychange", tick);

    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, []);

  return now;
}

export function Panoramas(): ReactElement {
  const [index, select] = useState(0);
  const [exploring, prepare] = useState(false);
  const [picture, display] = useState(0);
  const photos = useRef<HTMLDivElement>(null);
  const scene = scenes[picture];
  const clock = useLocalClock();
  const touch = useRef<{ x: number; y: number } | null>(null);

  function step(direction: number): void {
    prepare(true);
    select((value) => (value + direction + scenes.length) % scenes.length);
  }

  useEffect(() => {
    const image = photos.current?.querySelectorAll("img")[index];
    if (!image) return;

    function show(): void {
      display(index);
    }

    if (image.complete && image.naturalWidth) {
      show();
      return;
    }

    image.addEventListener("load", show);

    return () => image.removeEventListener("load", show);
  }, [index]);

  return (
    <section
      className="panorama"
      aria-labelledby="headline"
      aria-roledescription="Карусель"
      onTouchStart={(event) => {
        const first = event.touches[0];
        touch.current = event.touches.length === 1 ? { x: first.clientX, y: first.clientY } : null;
      }}
      onTouchCancel={() => {
        touch.current = null;
      }}
      onTouchEnd={(event) => {
        const start = touch.current;
        touch.current = null;
        if (!start || event.touches.length > 0) return;

        const dx = event.changedTouches[0].clientX - start.x;
        const dy = event.changedTouches[0].clientY - start.y;
        if (Math.abs(dx) > 55 && Math.abs(dx) > 1.8 * Math.abs(dy)) step(dx > 0 ? -1 : 1);
      }}
    >
      <div className="panorama-art" ref={photos}>
        {scenes.map(
          ({ id, view }, i) =>
            (i === 0 || exploring) && (
              <img
                key={id}
                src={`/landing/${id}.webp`}
                alt={view}
                aria-hidden={i !== picture}
                width="1672"
                height="941"
                data-scene={id}
                fetchPriority={i === 0 ? "high" : "low"}
              />
            ),
        )}
      </div>
      <div className="shell lead-frame">
        <div className="lead-copy">
          <div className="lead-tag">
            <i />
            Видеопрогулки и поручения
          </div>
          <h1 id="headline">
            Весь мир
            <br />
            <span>
              от первого лица<span className="stop">.</span>
            </span>
          </h1>
          <p>
            Местный житель покажет город в прямом эфире. Вы выбираете маршрут, задаёте вопросы и даёте
            поручения.
          </p>
          <div className="lead-actions">
            <a className="action" href="/app/">
              Выбрать город
              <ArrowRight size={21} />
            </a>
            <a className="action action-outline" href="#demo">
              <Play size={16} fill="currentColor" />
              Попробовать демо
            </a>
          </div>
        </div>
        <div className="scene-bar">
          <div
            className="scene-picker"
            role="group"
            aria-label="Фотографии городов"
            onFocus={() => prepare(true)}
            onPointerEnter={() => prepare(true)}
          >
            <button
              type="button"
              className="round-control"
              aria-label="Предыдущий город"
              onClick={() => step(-1)}
            >
              <ArrowLeft />
            </button>
            <button
              type="button"
              className="round-control"
              aria-label="Следующий город"
              onClick={() => step(1)}
            >
              <ArrowRight />
            </button>
            <span className="scene-index" aria-hidden="true">
              0{picture + 1}
            </span>
            <span className="scene-track" aria-hidden="true">
              <i style={{ transform: `translateX(${picture * 100}%)` }} />
            </span>
            <span className="scene-total" aria-hidden="true">
              0{scenes.length}
            </span>
          </div>
          <a className="down" href="#how" aria-label="К описанию прогулки">
            <ArrowDown size={20} />
          </a>
          <div className="scene-location">
            <a href={`/app/?city=${scene.id}`} aria-live="polite" aria-atomic="true">
              <MapPin size={19} />
              <span>
                {scene.name}, {scene.country}
              </span>
              <ArrowUpRight size={16} />
            </a>
            <time aria-label={`Местное время, ${scene.name}`}>{clock ? timeAt(scene.zone, clock) : ""}</time>
          </div>
        </div>
      </div>
    </section>
  );
}

const destinations = [
  ["tokyo", "Токио", "Япония", "Asia/Tokyo"],
  ["paris", "Париж", "Франция", "Europe/Paris"],
  ["istanbul", "Стамбул", "Турция", "Europe/Istanbul"],
  ["new-york", "Нью-Йорк", "США", "America/New_York"],
  ["london", "Лондон", "Великобритания", "Europe/London"],
  ["rome", "Рим", "Италия", "Europe/Rome"],
  ["bangkok", "Бангкок", "Таиланд", "Asia/Bangkok"],
  ["dubai", "Дубай", "ОАЭ", "Asia/Dubai"],
] as const;

export function Destinations(): ReactElement {
  const rail = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState({ first: true, last: false });
  const now = useLocalClock();

  useEffect(() => {
    const row = rail.current;
    if (!row) return;

    function sync(): void {
      if (!row) return;
      const first = row.scrollLeft <= 2;
      const last = row.scrollWidth - row.clientWidth - row.scrollLeft < 3;
      setPosition((previous) =>
        previous.first === first && previous.last === last ? previous : { first, last },
      );
    }

    const observer = new ResizeObserver(sync);
    observer.observe(row);
    row.addEventListener("scroll", sync, { passive: true });
    sync();

    return () => {
      observer.disconnect();
      row.removeEventListener("scroll", sync);
    };
  }, []);

  function page(direction: number): void {
    const row = rail.current;
    if (!row) return;
    const items = row.querySelectorAll("a");
    const width = items[1].offsetLeft - items[0].offsetLeft;
    const count = Math.max(1, Math.round(row.clientWidth / width));

    row.scrollBy({ left: width * direction * count });
  }

  return (
    <section className="shell places" id="cities" aria-labelledby="places-title">
      <div className="row-title">
        <h2 id="places-title">Куда отправимся?</h2>
        <div className="rail-arrows">
          <button
            type="button"
            className="round-control"
            aria-label="Предыдущие города"
            disabled={position.first}
            onClick={() => page(-1)}
          >
            <ArrowLeft />
          </button>
          <button
            type="button"
            className="round-control"
            aria-label="Следующие города"
            disabled={position.last}
            onClick={() => page(1)}
          >
            <ArrowRight />
          </button>
        </div>
      </div>
      <div className="destination-rail" ref={rail}>
        {destinations.map(([slug, name, country, zone]) => (
          <a className="place" key={slug} href={`/app/?city=${slug}`}>
            <div className="place-cover">
              <NearbyPhoto src={`/cities/${slug}.webp`} alt="" width="1440" height="1024" />
              <time>{now ? timeAt(zone, now) : ""}</time>
            </div>
            <div className="place-info">
              <div>
                <h3>{name}</h3>
                <span>{country}</span>
              </div>
              <ArrowUpRight />
            </div>
          </a>
        ))}
      </div>
    </section>
  );
}
