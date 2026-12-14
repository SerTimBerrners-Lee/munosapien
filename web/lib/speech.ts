type Recognition = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: { results: { [n: number]: { [n: number]: { transcript: string } } } }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  abort: () => void;
};

type SpeechWeb = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

export function listen(lang: string, signal?: AbortSignal): Promise<string> {
  const w: SpeechWeb = window;
  const Engine = w.SpeechRecognition || w.webkitSpeechRecognition;
  return new Promise((resolve, reject) => {
    if (!Engine) {
      reject(new Error("Голосовой ввод недоступен. Введите текст"));
      return;
    }
    const r = new Engine();
    r.lang = lang;
    r.interimResults = false;
    r.continuous = false;
    const timeout = setTimeout(() => {
      stop();
      r.abort();
      reject(new Error("Не удалось распознать речь"));
    }, 12000);
    function stop(): void {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", cancel);
      r.onresult = r.onerror = r.onend = null;
    }
    function cancel(): void {
      stop();
      r.abort();
      reject(new DOMException("Запись отменена", "AbortError"));
    }
    if (signal?.aborted) {
      cancel();
      return;
    }
    signal?.addEventListener("abort", cancel, { once: true });
    r.onresult = (e) => {
      stop();
      resolve(e.results[0][0].transcript);
    };
    r.onerror = () => {
      stop();
      reject(new Error("Проверьте доступ к микрофону или введите текст"));
    };
    r.onend = () => {
      stop();
      reject(new Error("Повторите фразу"));
    };
    try {
      r.start();
    } catch (e) {
      stop();
      reject(e);
    }
  });
}

export function say(text: string, lang: string): void {
  if (!text || !("speechSynthesis" in window)) return;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = lang;
  u.rate = 1.05;
  speechSynthesis.cancel();
  speechSynthesis.speak(u);
}
