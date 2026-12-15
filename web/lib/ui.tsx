import { useState, useRef, useCallback, useEffect, type ReactElement, type ReactNode } from "react";
import { ArrowLeft, ChevronRight, LoaderCircle, Star, X } from "lucide-react";
import { failure, type FormState } from "./api";

export function useForm(): FormState {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const run = useCallback(async (fn: () => Promise<void>): Promise<void> => {
    if (lock.current) return;
    setError("");
    lock.current = true;
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      setError(failure(err));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, error, run, reset: () => setError("") };
}

export function useNow(step = 1000): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const handle = setInterval(() => setNow(Date.now()), step);
    return () => clearInterval(handle);
  }, [step]);
  return now;
}

export function Loading(): ReactElement {
  return (
    <div className="loading" role="status" aria-label="Загрузка">
      <LoaderCircle className="spin" />
    </div>
  );
}

export function Warning({ text, retry }: { text: string; retry?: () => void }): ReactElement | null {
  if (!text) return null;
  return (
    <div role="alert" className="warning">
      {text}
      {retry && (
        <button type="button" className="under" onClick={retry}>
          Повторить
        </button>
      )}
    </div>
  );
}

export function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}): ReactElement {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="modal-body">
        <div className="flex between">
          <h2>{title}</h2>
          <button className="circle" aria-label="Закрыть" onClick={close}>
            <X size={21} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function Back({ go }: { go: () => void }): ReactElement {
  return (
    <button type="button" aria-label="Назад" className="circle back" onClick={go}>
      <ArrowLeft />
    </button>
  );
}

export function Segments<T extends string | number>({
  items,
  selected,
  change,
  label,
}: {
  items: readonly T[];
  selected: T;
  change: (v: T) => void;
  label: (v: T) => string;
}): ReactElement {
  return (
    <div className="seg">
      {items.map((v) => (
        <button type="button" key={v} aria-pressed={selected === v} onClick={() => change(v)}>
          {label(v)}
        </button>
      ))}
    </div>
  );
}

export function Item({
  icon,
  title,
  value,
  select,
}: {
  icon: ReactNode;
  title: string;
  value?: ReactNode;
  select?: () => void;
}): ReactElement {
  const inner = (
    <>
      {icon}
      <span className="grow">{title}</span>
      {value && <span className="value">{value}</span>}
      {select && <ChevronRight size={18} />}
    </>
  );
  return select ? (
    <button className="row" onClick={select}>
      {inner}
    </button>
  ) : (
    <div className="row">{inner}</div>
  );
}

export function Stars({ value, set }: { value: number; set?: (value: number) => void }): ReactElement {
  return (
    <span className="stars">
      {[1, 2, 3, 4, 5].map((i) => (
        <button type="button" key={i} aria-label={String(i)} onClick={() => set?.(i)}>
          <Star size={26} fill={value >= i ? "currentColor" : "none"} />
        </button>
      ))}
    </span>
  );
}
