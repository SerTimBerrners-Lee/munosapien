"use client";

import { useEffect, useRef, useState, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Bike, Footprints, LocateFixed, Minus, Plus, UserRound, MapPin, MoveRight } from "lucide-react";
import type { Map as MapInstance, Marker, GeoJSONSource } from "maplibre-gl";
import { api, locate, type Point, type Provider } from "./api";

type Props = {
  center: Point;
  people?: Provider[];
  current?: string;
  target?: Point;
  live?: Point;
  pin?: (p: Point) => void;
  choose?: (p: Provider) => void;
  city?: string;
  time?: string;
  title?: string;
  route?: boolean;
  display?: boolean;
  home?: boolean;
};

const fallbackURL = "https://tiles.openfreemap.org/styles/positron";

export default function WorldMap({
  center,
  people,
  current,
  target,
  live,
  pin,
  choose,
  city,
  time,
  title,
  route,
  display,
  home,
}: Props): ReactElement {
  const div = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapInstance | null>(null);
  const libRef = useRef<typeof import("maplibre-gl") | null>(null);
  const onPin = useRef(pin);
  const onChoose = useRef(choose);
  const [ready, setReady] = useState(false);
  const [styleLoaded, setStyleLoaded] = useState(false);
  const [problem, setProblem] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [geoError, setGeoError] = useState(false);
  const selected = people?.find((person) => person.id === current);
  onPin.current = pin;
  onChoose.current = choose;

  useEffect(() => {
    let removed = false;
    let m: MapInstance | undefined;
    let observer: ResizeObserver | undefined;
    const timer = window.setTimeout(() => {
      if (!removed && !mapRef.current?.isStyleLoaded()) setProblem(true);
    }, 18000);

    async function boot(): Promise<void> {
      const lib = await import("maplibre-gl");
      if (removed || !div.current) return;
      libRef.current = lib;
      m = new lib.Map({
        container: div.current,
        center: [center.lon, center.lat],
        zoom: home ? 15.1 : 15.5,
        style: fallbackURL,
        attributionControl: false,
        renderWorldCopies: false,
        dragRotate: false,
        pitchWithRotate: false,
        fadeDuration: 0,
      });
      m.addControl(new lib.AttributionControl({ compact: true }), "bottom-right");
      mapRef.current = m;
      setReady(true);
      m.on("load", () => {
        if (removed) return;
        window.clearTimeout(timer);
        setProblem(false);
        setStyleLoaded(true);
        if (m) m.getCanvas().style.cursor = "crosshair";
      });
      m.on("click", (e) => {
        if (
          e.originalEvent.target instanceof HTMLElement &&
          e.originalEvent.target.closest(".maplibregl-marker")
        )
          return;
        onPin.current?.({ lat: e.lngLat.lat, lon: e.lngLat.lng });
      });
      observer = new ResizeObserver(() => m?.resize());
      observer.observe(div.current);
    }
    boot().catch(() => {
      if (!removed) setProblem(true);
    });
    return () => {
      removed = true;
      window.clearTimeout(timer);
      observer?.disconnect();
      m?.remove();
      mapRef.current = null;
      setReady(false);
      setStyleLoaded(false);
    };
  }, [attempt]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ready) return;
    map.resize();
    const narrow = map.getContainer().clientWidth < 640;
    const duration = matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 340;
    if (target && selected) {
      const vertical = Math.min(78, Math.round(map.getContainer().clientHeight * 0.21));
      const horizontal = Math.min(66, Math.round(map.getContainer().clientWidth * 0.19));
      map.fitBounds(
        [
          [Math.min(selected.lon, target.lon), Math.min(selected.lat, target.lat)],
          [Math.max(selected.lon, target.lon), Math.max(selected.lat, target.lat)],
        ],
        {
          padding: { top: vertical, right: horizontal, bottom: vertical + 16, left: horizontal },
          duration,
          maxZoom: narrow ? 14.1 : 15.1,
          linear: true,
        },
      );
    } else {
      map.easeTo({ center: [center.lon, center.lat], zoom: home ? (narrow ? 14.15 : 15.1) : 15.5, duration });
    }
  }, [ready, home, center.lat, center.lon, display, selected?.lat, selected?.lon, target?.lat, target?.lon]);

  useEffect(() => {
    const map = mapRef.current,
      lib = libRef.current;
    if (!map || !lib || !ready) return;
    const markers: { marker: Marker; root: Root }[] = [];
    const detach: (() => void)[] = [];
    function add(p: Point, element: ReactElement, cls: string, anchor: "bottom" | "center" = "center"): void {
      if (!map || !lib) return;
      const container = document.createElement("div");
      container.className = "marker " + cls;
      const root = createRoot(container);
      root.render(element);
      const marker = new lib.Marker({ element: container, anchor }).setLngLat([p.lon, p.lat]).addTo(map);
      if (target && anchor === "center") {
        const adjust = (): void => {
          const a = map.project([p.lon, p.lat]),
            b = map.project([target.lon, target.lat]);
          const dx = a.x - b.x;
          marker.setOffset([
            Math.abs(dx) < 43 && Math.abs(a.y - b.y + 16) < 55 ? (dx < 0 ? -50 : 50) - dx : 0,
            0,
          ]);
        };
        adjust();
        map.on("zoomend", adjust);
        detach.push(() => {
          map.off("zoomend", adjust);
        });
      }
      markers.push({ root, marker });
    }

    const cells = new Map<string, Provider[]>();
    for (const provider of people ?? []) {
      const cell = provider.lat + "," + provider.lon;
      const group = cells.get(cell) ?? [];
      group.push(provider);
      cells.set(cell, group);
    }
    for (const group of cells.values()) {
      const active = group.findIndex((person) => current === person.id);
      const p = group[active] ?? group[0];
      const next = group[(active + 1) % group.length];
      add(
        p,
        <button
          className="person"
          onClick={(e) => {
            e.stopPropagation();
            onChoose.current?.(next);
          }}
          title={p.alias + " · " + p.eta + " мин"}
          aria-label={"Выбрать " + next.alias}
        >
          {p.movement === "bike" ? <Bike size={21} /> : <Walking />}
          {group.length > 1 && <b className="marker-count">{group.length}</b>}
          <span>{p.eta} мин</span>
        </button>,
        active >= 0 ? "selected" : "",
      );
    }
    if (target) {
      add(
        target,
        <div className="pin-target">
          <span />
        </div>,
        "destination",
        "bottom",
      );
    }
    if (live)
      add(
        live,
        <div className="person live">
          <UserRound size={20} />
        </div>,
        "selected",
      );
    return () => {
      detach.forEach((remove) => remove());
      for (const m of markers) {
        m.marker.remove();
        queueMicrotask(() => m.root.unmount());
      }
    };
  }, [ready, people, current, target?.lat, target?.lon, live?.lat, live?.lon]);

  useEffect(() => {
    const m = mapRef.current;
    if (!m || !ready || !styleLoaded) return;
    if (!live || !target) {
      if (m.getLayer("walk")) m.removeLayer("walk");
      if (m.getSource("walk")) m.removeSource("walk");
      return;
    }
    const ac = new AbortController();
    function draw(positions: number[][]): void {
      if (!m || ac.signal.aborted) return;
      const feature: GeoJSON.Feature<GeoJSON.LineString> = {
        type: "Feature",
        properties: {},
        geometry: { type: "LineString", coordinates: positions },
      };
      const source = m.getSource<GeoJSONSource>("walk");
      if (source) source.setData(feature);
      else {
        m.addSource("walk", { type: "geojson", data: feature });
        m.addLayer({
          id: "walk",
          type: "line",
          source: "walk",
          paint: { "line-width": 3, "line-color": "#141414", "line-dasharray": [1.8, 1.8] },
        });
      }
    }
    draw([
      [live.lon, live.lat],
      [target.lon, target.lat],
    ]);
    if (route)
      api<{ routes?: { geometry: { coordinates: number[][] } }[] }>(
        `/routes?lat=${live.lat}&lon=${live.lon}&to_lat=${target.lat}&to_lon=${target.lon}`,
        "GET",
        undefined,
        ac.signal,
      )
        .then((data) => {
          if (data.routes?.[0]?.geometry.coordinates) draw(data.routes[0].geometry.coordinates);
        })
        .catch(() => {});
    return () => ac.abort();
  }, [ready, styleLoaded, route, live?.lat, live?.lon, target?.lat, target?.lon]);

  async function here(): Promise<void> {
    try {
      const p = await locate();
      setGeoError(false);
      mapRef.current?.flyTo({ center: [p.lon, p.lat], zoom: 15 });
      onPin.current?.(p);
    } catch {
      setGeoError(true);
    }
  }

  return (
    <div className="map-shell">
      <div ref={div} className="map-view" aria-label="Карта" aria-busy={!styleLoaded && !problem} />
      {!styleLoaded && !problem && (
        <div className="loading-map" role="progressbar" aria-label="Загрузка карты" />
      )}
      {city && (
        <div className="map-stamp">
          <MapPin size={19} fill="#111" color="white" />
          <b>{title || city}</b>
          <span>{time}</span>
        </div>
      )}
      {problem ? (
        <div className="map-err">
          Не удалось загрузить карту
          <button
            onClick={() => {
              setProblem(false);
              setAttempt((i) => i + 1);
            }}
          >
            Повторить
          </button>
        </div>
      ) : null}
      <div className="map-tools">
        <div>
          <button title="Приблизить" onClick={() => mapRef.current?.zoomIn()}>
            <Plus size={21} />
          </button>
          <button title="Отдалить" onClick={() => mapRef.current?.zoomOut()}>
            <Minus size={21} />
          </button>
        </div>
        <div>
          <button title="Моё местоположение" onClick={() => void here()}>
            <LocateFixed size={21} />
          </button>
        </div>
      </div>
      {geoError && (
        <button className="map-err" onClick={() => setGeoError(false)}>
          Разрешите доступ к геопозиции
        </button>
      )}
      {home && pin && (
        <button
          className="map-cta"
          onClick={() => {
            const p = mapRef.current?.getCenter();
            pin(p ? { lat: p.lat, lon: p.lng } : center);
          }}
        >
          <Footprints size={20} />
          Выбрать точку
          <MoveRight size={20} />
        </button>
      )}
    </div>
  );
}

export function Walking(): ReactElement {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" width="23" height="23" aria-hidden="true">
      <circle cx="14" cy="3.3" r="2.3" />
      <path d="M8.2 7.3 12 6a2.8 2.8 0 0 1 3.1 1l2.4 3.4 3.6.9-.5 2.2-4.3-1-2.1-2.6-.9 4.1 2.7 2.7.7 6.1h-2.5l-.8-5.2-3-2.6-1.6 4.4-4.7 3.4-1.5-2 4.2-3.1 1.8-5.6.7-2.9-2.3 1-1 3.9-2.3-.6 1.2-5z" />
    </svg>
  );
}
