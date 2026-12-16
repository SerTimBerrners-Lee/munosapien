import type { Metadata } from "next";
import type { ReactElement } from "react";
import {
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  Bot,
  Camera,
  CircleCheck,
  Footprints,
  MapPinned,
  MessageCircle,
  Plus,
} from "lucide-react";
import catalog from "../../shared/commands.json";
import { Income, Trial, type WalkScript } from "./examples";
import { Panoramas, Destinations, IntroNav } from "./showcase";
import { NearbyPhoto } from "./nearby-photo";
import "./landing.css";

const title = "Munosapien | Видеопрогулки и поручения по всему миру";
const description =
  "Выберите город и подключитесь к камере местного жителя. Управляйте прогулкой голосом, задавайте вопросы или поручите дело на месте.";
const repository = "https://github.com/SerTimBerrners-Lee/munosapien";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL || "https://munosapien.com"),
  title,
  description,
  alternates: { canonical: "/" },
  openGraph: {
    type: "website",
    siteName: "Munosapien",
    locale: "ru_RU",
    title,
    description,
    url: "/",
    images: [{ url: "/landing/tokyo.webp", width: 1672, height: 941, alt: "Прогулка по вечернему Токио" }],
  },
  twitter: { card: "summary_large_image", title, description, images: ["/landing/tokyo.webp"] },
};

function line(phrase: { ru: string; ja: string }): { ru: string; ja: string } {
  return { ru: phrase.ru, ja: phrase.ja };
}

const walk: WalkScript = {
  left: line(catalog.TURN_LEFT),
  closer: line(catalog.MOVE_CLOSER),
  price: line(catalog.ASK_PRICE),
  response: catalog.PRICE.ru.replace("{value}", "250 JPY"),
};

const steps = [
  {
    icon: MapPinned,
    title: "Выберите место",
    text: "Сравните ставки и время подключения исполнителей на карте или оставьте заявку в нужной точке.",
  },
  {
    icon: Camera,
    title: "Подключитесь к камере",
    text: "Выберите сеанс от 15 минут до двух часов. Отсчёт начнётся, когда вы увидите изображение и нажмёте «Начать сеанс».",
  },
  {
    icon: MessageCircle,
    title: "Подскажите, куда идти",
    text: "Говорите или нажимайте кнопки. Исполнитель получит команду на своём языке и сможет ответить.",
  },
];

const faq = [
  [
    "Можно ли дать поручение без видеозвонка?",
    "Да. Выберите «Поручение», укажите точку и опишите задачу. Например, попросите узнать, открыт ли магазин и есть ли нужный товар. Исполнитель отвечает в чате и может отдельно разрешить отправку снимка.",
  ],
  [
    "Что делать, если мы говорим на разных языках?",
    "Готовые команды и ответы переведены на восемь языков. Для свободной речи нужна подключённая служба перевода и проверки. Если она недоступна, можно пользоваться готовыми фразами.",
  ],
  [
    "Сколько стоит сеанс и как его оплатить?",
    "Ставку назначает исполнитель. Оплата идёт в GRAM в сети TON. Перед началом резервируется сумма за выбранное время. Если закончить раньше, остаток вернётся в кошелёк. Комиссия сервиса 10% уже входит в стоимость. Подписки нет.",
  ],
  [
    "Что будет, если исполнитель не подключится?",
    "После подтверждения заказа у исполнителя есть от 1 до 10 минут на подключение. Если он не выйдет на связь вовремя, заказ отменится, а резерв вернётся в кошелёк заказчика.",
  ],
  [
    "Как защищена приватность?",
    "Приложение скрывает обнаруженные лица на устройстве до передачи видео. При плохом освещении или в толпе лицо может остаться незамеченным. Исполнитель может остановить съёмку, отказаться от задания и сообщить о проблеме.",
  ],
  [
    "Как подключить ИИ-агента?",
    "Выберите помощника с поддержкой MCP (Model Context Protocol). Этот протокол позволяет помощнику работать с сервисами по вашему разрешению. В профиле откройте «Доступ ИИ-агентов», выберите права, задайте срок и лимит расходов. Доступ можно отозвать в любой момент.",
  ],
  [
    "Нужны ли исполнителю специальные очки?",
    "Достаточно смартфона. Для съёмки со свободными руками подойдут очки или внешняя камера, если они передают видео в поддерживаемом формате. Источник можно проверить в профиле до выхода на линию.",
  ],
] as const;

function HowItWorks(): ReactElement {
  return (
    <section className="shell how" id="how" aria-labelledby="how-title">
      <div className="how-copy">
        <h2 id="how-title">Как это работает</h2>
        <ol className="steps">
          {steps.map(({ icon: Icon, title, text }) => (
            <li key={title}>
              <span className="step-symbol">
                <Icon size={24} strokeWidth={1.9} />
              </span>
              <div>
                <h3>{title}</h3>
                <p>{text}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <Trial script={walk} />
    </section>
  );
}

function Host(): ReactElement {
  return (
    <section id="host" className="host-section" aria-labelledby="host-title">
      <div className="shell host-content">
        <div className="host-photo">
          <NearbyPhoto
            src="/landing/host.webp"
            alt="Местная жительница в очках с камерой на смотровой площадке в Лиссабоне"
            width="1254"
            height="1254"
          />
        </div>
        <div className="host-copy">
          <h2 id="host-title">Зарабатывайте на прогулках по своему городу</h2>
          <p>Вы сами выбираете район, график и цену. Для начала хватит смартфона и стабильной связи.</p>
          <Income />
        </div>
      </div>
    </section>
  );
}

function Agent(): ReactElement {
  return (
    <section className="ai-section" id="ai" aria-labelledby="agent-title">
      <div className="shell ai-content">
        <div className="ai-copy">
          <h2 id="agent-title">Поручите дело своему ИИ-агенту</h2>
          <p>
            Агент найдёт исполнителя, уточнит, как идёт заказ, и передаст вам ответ. Вы задаёте бюджет, срок и
            доступные действия.
          </p>
          <div className="ai-links">
            <a className="action" href="/app/#agents">
              Настроить доступ
              <ArrowRight size={19} />
            </a>
            <a className="inline-link" href={repository + "/blob/main/docs/agents.md"}>
              Как подключить агента
              <ArrowUpRight size={16} />
            </a>
          </div>
        </div>
        <figure className="conversation">
          <figcaption>Пример поручения</figcaption>
          <div className="user-message">
            Узнай, есть ли в лавке у Галатской башни синий чайник. Если есть, сколько стоит?
          </div>
          <div className="agent-message">
            <span>
              <Bot size={19} />
              ИИ-агент
            </span>
            Исполнитель у лавки. Уточняю цену.
          </div>
          <div className="user-message">А почему он остановился?</div>
          <div className="agent-message">
            <span>
              <CircleCheck size={18} />
              Ответ получен
            </span>
            Ждал продавца. Синий чайник есть, стоит 850 турецких лир.
          </div>
        </figure>
      </div>
    </section>
  );
}

function Questions(): ReactElement {
  return (
    <section className="shell questions" id="faq" aria-labelledby="faq-title">
      <h2 id="faq-title">Частые вопросы</h2>
      <div className="answers">
        {faq.map(([question, answer]) => (
          <details key={question}>
            <summary>
              {question}
              <Plus aria-hidden="true" size={24} />
            </summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

export default function Landing(): ReactElement {
  return (
    <div className="intro" id="top">
      <a className="skip" href="#how">
        Перейти к описанию
      </a>
      <IntroNav />
      <main>
        <Panoramas />
        <HowItWorks />
        <Destinations />
        <Host />
        <Agent />
        <Questions />
      </main>
      <footer className="intro-footer">
        <div className="shell">
          <div className="last-invite">
            <h2>Пойдём гулять?</h2>
            <a href="/app/" className="action action-black">
              Открыть карту
              <ArrowRight size={21} />
            </a>
          </div>
          <div className="foot-line">
            <a className="wordmark" href="#top">
              Munosapien
            </a>
            <a href="#how">Как это работает</a>
            <a href="/app/#provider">
              <Footprints size={17} />
              Стать исполнителем
            </a>
            <a href={repository} lang="en">
              GitHub
              <ArrowUpRight size={16} />
            </a>
            <a className="round-control" href="#top" aria-label="Наверх">
              <ArrowUp size={19} />
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
