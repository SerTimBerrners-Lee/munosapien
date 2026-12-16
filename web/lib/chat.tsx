import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Hand,
  Mic,
  Send,
  Volume2,
  VolumeX,
  ChevronUp,
  TriangleAlert,
} from "lucide-react";
import { failure, type Catalog, type Order, type Me, type OrderEvent, type FormState } from "./api";
import { Warning } from "./ui";
import { say, listen } from "./speech";

const arrows = [
  { code: "MOVE_FORWARD", key: "W", Icon: ArrowUp },
  { code: "TURN_LEFT", key: "A", Icon: ArrowLeft },
  { code: "STOP", key: " ", Icon: Hand },
  { code: "TURN_RIGHT", key: "D", Icon: ArrowRight },
  { code: "MOVE_BACK", key: "S", Icon: ArrowDown },
];

const reasonCodes = ["BLOCKED", "NO_FILM", "UNSAFE", "UNAVAILABLE"];

export type Act = (action: string, data?: Record<string, unknown>) => Promise<void>;

type Props = {
  me: Me;
  order: Order;
  catalog: Catalog;
  act: Act;
  form: FormState;
  time: number;
  freeText: boolean;
  dialog: boolean;
};

function Message({ msg, mine, expired }: { msg: OrderEvent; mine: boolean; expired: boolean }): ReactElement {
  return (
    <div
      className={
        "bubble" +
        (mine ? " mine" : "") +
        (msg.category === "issue" ? " issue" : "") +
        (expired ? " obsolete" : "")
      }
    >
      {msg.category === "issue" && <TriangleAlert size={16} />}
      {msg.body}
    </div>
  );
}

export function Chat({ me, order, catalog, act, form, time, freeText, dialog }: Props): ReactElement {
  const customer = order.my_role === "customer";
  const live = order.status === "live";
  const [expanded, expand] = useState(false);
  const [audio, setAudio] = useState(localStorage.getItem("audio") !== "off");
  const [voice, setVoice] = useState(false);
  const [text, setText] = useState("");
  const [issue, report] = useState(false);
  const [voiceError, warn] = useState("");
  const last = useRef(-1);
  const spokenDirection = useRef<number | null>(null);
  const recording = useRef<AbortController | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const language = me.lang;
  const phrase = (code: string): string =>
    catalog.phrases[code]?.[language] || catalog.phrases[code]?.en || code;
  const messages = order.events?.filter((e) => ["issue", "command", "reply"].includes(e.category)) || [];
  const recent = messages.at(-1)?.seq;
  const history = messages.filter(
    (e) => e.actor === me.id || !e.valid_until || Date.parse(e.valid_until) > time,
  );
  const ready = !dialog && !voice && !form.busy;
  const blocking = useRef(false);
  const disabled = !live || !ready;

  function send(code: string): void {
    if (code === "STOP" && customer && live && !dialog) {
      recording.current?.abort();
      warn("");
      void act("command", { code }).catch((e) => warn(failure(e)));
      return;
    }
    if (!ready || blocking.current) return;
    warn("");
    const name = customer ? "command" : reasonCodes.includes(code) ? "issue" : "reply";
    void form.run(async () => {
      await act(name, { code });
      report(false);
    });
  }

  async function dictate(): Promise<void> {
    if (recording.current) {
      recording.current.abort();
      return;
    }
    if (!ready || blocking.current) return;
    setVoice(true);
    warn("");
    blocking.current = true;
    const controller = new AbortController();
    const intent = customer
      ? { control_version: order.control_version, issued_at: new Date(time).toISOString() }
      : {};

    recording.current = controller;
    try {
      const message = await listen(language, controller.signal);
      if (controller.signal.aborted) return;
      recording.current = null;
      setVoice(false);
      setText(message);
      await form.run(async () => {
        await act(customer ? "command" : issue ? "issue" : "reply", { ...intent, text: message });
        setText("");
        report(false);
      });
    } catch (e) {
      if (!controller.signal.aborted) warn(failure(e));
    } finally {
      recording.current = null;
      blocking.current = false;
      setVoice(false);
    }
  }

  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight, behavior: "smooth" });
  }, [recent]);
  useEffect(() => {
    const msg = messages.findLast((m) => m.actor !== me.id);

    if (spokenDirection.current !== null) {
      const direction = messages.find((item) => item.seq === spokenDirection.current);

      if (!direction?.valid_until || Date.parse(direction.valid_until) <= time) {
        spokenDirection.current = null;

        if ("speechSynthesis" in window) speechSynthesis.cancel();
      }
    }

    if (!msg || msg.seq <= last.current) return;

    const fresh = time - Date.parse(msg.created_at) < 5500;

    if (audio && fresh && (!msg.valid_until || Date.parse(msg.valid_until) > time)) {
      say(msg.body, language);
      spokenDirection.current = msg.valid_until ? msg.seq : null;
    }

    last.current = msg.seq;
  }, [recent, order.control_version, language, audio, time, me.id]);

  useEffect(() => {
    if (dialog) recording.current?.abort();
    return () => {
      recording.current?.abort();
      if ("speechSynthesis" in window) speechSynthesis.cancel();
    };
  }, [dialog, order.status]);

  useEffect(() => {
    function key(e: KeyboardEvent): void {
      if (dialog || e.repeat || e.altKey || e.ctrlKey || e.metaKey) return;
      if (
        e.target instanceof HTMLElement &&
        e.target.closest("input,textarea,select,dialog,[contenteditable=true]")
      )
        return;
      if (customer && live && e.code === "Space" && !ready) {
        e.preventDefault();
        send("STOP");
        return;
      }
      if (!ready) return;
      if (e.code === "KeyM") {
        e.preventDefault();
        void dictate();
        return;
      }
      if (e.code === "Enter") {
        if (e.target instanceof HTMLButtonElement) return;
        e.preventDefault();
        input.current?.focus();
        return;
      }
      if (!customer || disabled) return;
      const choice = arrows.find(
        (a) =>
          e.code === (a.key === " " ? "Space" : "Key" + a.key) ||
          e.code ===
            ({ W: "ArrowUp", S: "ArrowDown", A: "ArrowLeft", D: "ArrowRight" } as Record<string, string>)[
              a.key
            ],
      );
      if (choice) {
        if (e.code === "Space" && e.target instanceof HTMLButtonElement && e.target.matches(":focus-visible"))
          return;
        e.preventDefault();
        send(choice.code);
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });

  return (
    <div className="chat">
      <div className="flex between chat-title">
        <h3>{customer ? "Команды" : "Связь с заказчиком"}</h3>
        <button
          className="circle"
          aria-pressed={audio}
          title={audio ? "Выключить озвучивание" : "Озвучивать сообщения"}
          onClick={() => {
            localStorage.setItem("audio", audio ? "off" : "on");
            if (audio && "speechSynthesis" in window) speechSynthesis.cancel();
            setAudio(!audio);
          }}
        >
          {audio ? <Volume2 size={19} /> : <VolumeX size={19} />}
        </button>
      </div>
      {customer && live && (
        <div className="directions">
          {arrows.map(({ Icon, code, key }) => (
            <button
              type="button"
              className={code}
              disabled={code === "STOP" ? dialog : disabled}
              key={code}
              onClick={() => send(code)}
              title={phrase(code)}
              aria-label={phrase(code)}
            >
              <Icon />
              <kbd>{key === " " ? "Пробел" : key}</kbd>
            </button>
          ))}
        </div>
      )}
      <div className="messages" ref={box} aria-live="polite">
        {history.map((m) => (
          <Message
            key={m.seq}
            msg={m}
            mine={m.actor === me.id}
            expired={!!m.valid_until && Date.parse(m.valid_until) <= time}
          />
        ))}
      </div>
      <div className="phrases">
        <div className={"chips" + (expanded ? " full" : "")}>
          {(customer
            ? [
                ...catalog.questions,
                ...(live ? catalog.directions.filter((d) => !arrows.some((a) => a.code === d)) : []),
              ]
            : catalog.answers.filter((code) => issue === reasonCodes.includes(code))
          ).map((code) => (
            <button key={code} disabled={!ready} onClick={() => send(code)}>
              {phrase(code)}
            </button>
          ))}
        </div>
        <button
          className="circle"
          aria-label="Все фразы"
          aria-expanded={expanded}
          onClick={() => expand(!expanded)}
        >
          <ChevronUp size={19} />
        </button>
      </div>
      {!customer && (
        <button
          className={"second" + (issue ? " alert" : "")}
          onClick={() => {
            report(!issue);
            expand(true);
          }}
        >
          <TriangleAlert size={18} />
          {issue ? "Вернуться к ответам" : "Не могу выполнить"}
        </button>
      )}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim() || !ready) return;
          warn("");
          void form.run(async () => {
            await act(customer ? "command" : issue ? "issue" : "reply", { text });
            setText("");
            report(false);
          });
        }}
      >
        <button
          type="button"
          className={voice ? "active-mic" : ""}
          title={voice ? "Отменить запись" : "Голосовой ввод (M)"}
          onClick={() => void dictate()}
          disabled={!ready && !voice}
        >
          <Mic size={21} />
        </button>
        <input
          ref={input}
          aria-label="Сообщение"
          value={text}
          placeholder={
            voice
              ? "Слушаю…"
              : issue
                ? "Причина отказа"
                : freeText
                  ? "Введите сообщение"
                  : "Введите фразу из списка"
          }
          maxLength={650}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="send" disabled={!ready || !text.trim()} title="Отправить">
          <Send size={17} />
        </button>
      </form>
      <Warning text={voiceError} />
    </div>
  );
}
