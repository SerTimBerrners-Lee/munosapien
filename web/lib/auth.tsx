import { type ReactElement, useEffect, useState } from "react";
import { ArrowRight, LockKeyhole } from "lucide-react";
import { api, post } from "./api";
import { Modal, Warning, useForm } from "./ui";

export function Login({
  close,
  done,
  demo,
}: {
  close: () => void;
  done: () => void;
  demo: boolean;
}): ReactElement {
  const [newAccount, setNew] = useState(false);
  const form = useForm();
  const [email, setEmail] = useState("");
  const [password, setPass] = useState("");
  const [alias, setAlias] = useState("");

  async function submit(sample?: string): Promise<void> {
    await post("/auth/" + (newAccount && !sample ? "register" : "login"), {
      email: sample ? sample + "@muno.test" : email,
      password: sample ? "Tokyo-284-local!" : password,
      alias,
      lang: "ru",
    });
    done();
  }

  return (
    <Modal title={newAccount ? "Создать аккаунт" : "Войти"} close={close}>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          void form.run(() => submit());
        }}
      >
        {newAccount && (
          <label>
            Псевдоним
            <input
              required
              minLength={2}
              maxLength={40}
              autoComplete="nickname"
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
            />
          </label>
        )}
        <label>
          Электронная почта
          <input
            type="email"
            placeholder="mail@example.com"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
        </label>
        <label>
          Пароль
          <input
            required
            minLength={10}
            type="password"
            autoComplete={newAccount ? "new-password" : "current-password"}
            value={password}
            onChange={(e) => setPass(e.target.value)}
            placeholder="Не менее 10 символов"
          />
        </label>
        <Warning text={form.error} />
        <button className="primary" disabled={form.busy}>
          {newAccount ? "Зарегистрироваться" : "Войти"}
          <ArrowRight size={20} />
        </button>
        <button
          className="under"
          type="button"
          onClick={() => {
            setNew(!newAccount);
            form.reset();
          }}
        >
          {newAccount ? "У меня есть аккаунт" : "Создать аккаунт"}
        </button>
      </form>
      {demo && (
        <div className="demo-logins">
          <span>Тестовый вход</span>
          <div className="flex">
            <button
              disabled={form.busy}
              className="second"
              onClick={() => void form.run(() => submit("demo"))}
            >
              Заказчик
            </button>
            <button
              disabled={form.busy}
              className="second"
              onClick={() => void form.run(() => submit("host"))}
            >
              Исполнитель
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

export const scopes: Record<string, string> = {
  read: "Статус и переписка",
  order: "Создание заказов",
  commands: "Управление и сообщения",
  photo: "Запрос снимков",
  extend: "Продление",
  finish: "Отмена и завершение",
};

export function Consent({ query }: { query: string }): ReactElement {
  const [access, set] = useState<{ name: string; scopes: string[]; redirect: string }>();
  const [budget, setBudget] = useState("0");
  const form = useForm();
  useEffect(() => {
    void form.run(async () => {
      set(await api("/access/request?" + query));
    });
  }, [query, form.run]);

  async function submit(allow: boolean): Promise<void> {
    const payload = {
      ...Object.fromEntries(new URLSearchParams(query)),
      allow,
      budget: Math.round(Number(budget) * 1e9),
    };
    const reply = await post<{ redirect: string }>("/access/request", payload);
    location.assign(reply.redirect);
  }

  return (
    <Modal title="Доступ агента" close={() => location.replace("/app/")}>
      {access && (
        <div className="stack">
          <h3>
            <LockKeyhole size={21} /> {access.name}
          </h3>
          <span className="muted">{new URL(access.redirect).hostname} · 24 часа</span>
          {access.scopes.map((s) => (
            <div key={s}>{scopes[s]}</div>
          ))}
          <label>
            Общий лимит, GRAM
            <input
              type="number"
              step="0.01"
              value={budget}
              min={0}
              onChange={(e) => setBudget(e.target.value)}
            />
          </label>
          <button className="primary" onClick={() => void form.run(() => submit(true))} disabled={form.busy}>
            Разрешить
          </button>
          <button className="second" onClick={() => void form.run(() => submit(false))}>
            Отказать
          </button>
        </div>
      )}
      <Warning text={form.error} />
    </Modal>
  );
}
