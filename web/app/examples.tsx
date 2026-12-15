"use client";

import { useState, type ReactElement } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ArrowUp,
  CornerUpLeft,
  MessageCircle,
  RotateCcw,
  Languages,
  MapPin,
} from "lucide-react";
import { GRAM, money, nanos, shortTime } from "../lib/api";
import { NearbyPhoto } from "./nearby-photo";

type Line = { ru: string; ja: string };

export type WalkScript = {
  left: Line;
  closer: Line;
  price: Line;
  response: string;
};

const frames = [
  { photo: "/cities/tokyo.webp", alt: "Освещённый перекрёсток в Токио" },
  { photo: "/cities/tokyo-c.webp", alt: "Узкий переулок с бумажными фонарями" },
  { photo: "/landing/taiyaki.webp", alt: "Витрина с японскими вафлями тайяки" },
];

export function Trial({ script }: { script: WalkScript }): ReactElement {
  const [step, setStep] = useState(0);
  const moves = [
    { icon: CornerUpLeft, command: script.left, title: "Свернуть налево" },
    { icon: ArrowUp, command: script.closer, title: "Подойти к витрине" },
    { icon: MessageCircle, command: script.price, title: "Узнать цену" },
  ];
  const previous = moves[step - 1]?.command;
  const move = moves[step];
  const finished = step === moves.length;
  const next = finished ? 0 : step + 1;
  const frame = Math.min(step, frames.length - 1);
  const Icon = finished ? RotateCcw : move.icon;

  return (
    <div className="trial" id="demo" role="group" aria-label="Демонстрация прогулки в Токио">
      <div className="trial-photos">
        {frames.map(({ photo, alt }, index) => (
          <NearbyPhoto
            src={photo}
            key={photo}
            alt={alt}
            fetchPriority={index === frame ? "high" : "low"}
            aria-hidden={index !== frame}
          />
        ))}
      </div>
      <div className="trial-head">
        <span>
          <MapPin size={16} />
          Токио
        </span>
        <span className="trial-caption">Демо</span>
      </div>
      <div className="trial-result" aria-live="polite" aria-atomic="true">
        {previous ? (
          <div className="translation" key={step}>
            <div className="translation-label">
              <Languages size={18} />
              {previous.ru}
            </div>
            <div lang="ja">{previous.ja}</div>
            {finished && (
              <div className="reply">
                Исполнитель<span>{script.response}</span>
              </div>
            )}
          </div>
        ) : (
          <div className="translation">
            <div className="translation-label">Сибуя, Япония</div>
            <div>Заглянем в переулок?</div>
          </div>
        )}
      </div>
      <div className="trial-controls">
        {step > 0 && (
          <button className="round-control" aria-label="На шаг назад" onClick={() => setStep(step - 1)}>
            <ArrowLeft />
          </button>
        )}
        <button className="action" onClick={() => setStep(next)}>
          <Icon size={18} />
          {finished ? "Повторить" : move.title}
        </button>
        {finished && (
          <a className="trial-open" href="/app/?city=tokyo" aria-label="Открыть Токио на карте">
            <span>На карте</span>
            <ArrowUpRight size={18} />
          </a>
        )}
      </div>
    </div>
  );
}

export function Income(): ReactElement {
  const [input, setInput] = useState("12");
  const [minutes, setMinutes] = useState(30);
  const rate = nanos(input);
  const valid = rate >= GRAM / 100 && rate <= 1000 * GRAM;
  // Same rounding as server/src/pricing.rs. All amounts are integer nanograms.
  const paid = Math.ceil((rate * minutes) / 60);
  const fee = Math.floor(paid / 10);

  return (
    <div className="income" role="group" aria-label="Расчёт заработка">
      <div className="income-settings">
        <label className="hour-rate">
          <span>Ставка в час</span>
          <span className="rate-line">
            <input
              inputMode="decimal"
              value={input}
              onChange={(event) => setInput(event.target.value)}
              aria-label="Ставка в час, GRAM"
              aria-invalid={!valid}
              aria-describedby={valid ? undefined : "rate-warning"}
              autoComplete="off"
              maxLength={15}
            />
            GRAM
          </span>
        </label>
        <fieldset className="choose-duration">
          <legend>Длительность</legend>
          <div>
            {[15, 30, 60, 120].map((n) => (
              <button type="button" key={n} aria-pressed={minutes === n} onClick={() => setMinutes(n)}>
                {shortTime(n)}
              </button>
            ))}
          </div>
        </fieldset>
      </div>
      <div className="estimate" aria-live="polite" aria-atomic="true">
        {valid ? (
          <>
            <span>
              Комиссия 10%<b>{money(fee, 9)}</b>
            </span>
            <span>
              Вы получите<b>{money(paid - fee, 9)}</b>
            </span>
          </>
        ) : (
          <p id="rate-warning" role="alert">
            Укажите ставку от 0,01 до 1 000 GRAM.
          </p>
        )}
      </div>
      <a href="/app/#provider" className="action action-black">
        Стать исполнителем <ArrowRight size={20} />
      </a>
    </div>
  );
}
