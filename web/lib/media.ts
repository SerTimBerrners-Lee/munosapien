import type { FaceDetector } from "@mediapipe/tasks-vision";
import type { Room } from "livekit-client";
import { post, type Order, type Diagnostic } from "./api";

export type Feed = {
  stream: MediaStream;
  close: () => void;
  metrics: () => Diagnostic;
  capture: () => Promise<Blob>;
};

type Box = { x: number; y: number; w: number; h: number; time: number };

type Viewport = { x: number; y: number; side: number };

// BlazeFace's near-field model sees an entire street as a single small image.
// Overlap adjacent crops so a face close to a crop boundary can be seen whole.
function viewports(w: number, h: number): Viewport[] {
  const narrow = Math.min(w, h);
  const side = Math.round(narrow * (Math.max(w, h) / narrow > 1.5 ? 1 : 0.7));
  if (side < 2) throw new Error("Слишком низкое разрешение камеры");
  const columns = Math.ceil((w - side) / (side * 0.8)) + 1;
  const rows = Math.ceil((h - side) / (side * 0.8)) + 1;
  if (rows * columns > 18) throw new Error("Выберите обычное соотношение сторон камеры");
  const views: Viewport[] = [];
  for (let i = 0; i < columns; i++) {
    for (let j = 0; j < rows; j++) {
      views.push({
        x: Math.round(((w - side) * i) / Math.max(1, columns - 1)),
        y: Math.round(((h - side) * j) / Math.max(1, rows - 1)),
        side,
      });
    }
  }

  return views;
}

async function detector(): Promise<FaceDetector> {
  const { FilesetResolver, FaceDetector } = await import("@mediapipe/tasks-vision");
  const set = await FilesetResolver.forVisionTasks("/vision");
  return FaceDetector.createFromOptions(set, {
    baseOptions: { modelAssetPath: "/models/face.tflite", delegate: "CPU" },
    runningMode: "VIDEO",
    minDetectionConfidence: 0.3,
  });
}

export async function cameras(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  return (await navigator.mediaDevices.enumerateDevices()).filter((m) => m.kind === "videoinput");
}

export async function protect(deviceId: string, onFailure: (text: string) => void): Promise<Feed> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Браузер не предоставляет доступ к камере");
  const mask = await detector().catch(() => {
    throw new Error("Недоступна защита лиц. Передача остановлена");
  });
  const raw = await navigator.mediaDevices
    .getUserMedia({
      video: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        facingMode: deviceId ? undefined : { ideal: "environment" },
        width: { ideal: deviceId ? 1920 : 1280 },
        height: { ideal: deviceId ? 1080 : 720 },
        frameRate: { ideal: 24, max: 30 },
      },
      audio: false,
    })
    .catch(() => {
      mask.close();
      throw new Error("Проверьте доступ к камере");
    });
  const hidden = document.createElement("video");
  hidden.muted = true;
  hidden.playsInline = true;
  hidden.srcObject = raw;
  const target = document.createElement("canvas");
  const source = document.createElement("canvas");
  const ctx = target.getContext("2d", { alpha: false });
  const src = source.getContext("2d", { alpha: false });
  let stream: MediaStream | undefined;
  let closed = false;
  let frames = 0,
    dropped = 0,
    totalLag = 0,
    timer = 0,
    stale = 0;
  let started = performance.now(),
    last = 0;
  let boxes: Box[] = [];

  function block(): void {
    if (ctx) {
      ctx.fillStyle = "#101010";
      ctx.fillRect(0, 0, target.width, target.height);
    }
  }
  function close(): void {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    clearInterval(stale);
    block();
    stream?.getTracks().forEach((t) => t.stop());
    raw.getTracks().forEach((t) => t.stop());
    mask.close();
    hidden.srcObject = null;
  }
  function fail(): void {
    if (!closed) {
      close();
      onFailure("Камера или защита лиц отключилась. Передача остановлена");
    }
  }
  try {
    if (!ctx || !src || !target.captureStream) throw new Error("Эта камера не поддерживается");
    await hidden.play();
    const scale = Math.min(1, 1920 / Math.max(hidden.videoWidth, hidden.videoHeight));
    const w = (target.width = source.width = Math.floor((hidden.videoWidth * scale) / 2) * 2);
    const h = (target.height = source.height = Math.floor((hidden.videoHeight * scale) / 2) * 2);
    if (!w || !h) throw new Error("Камера не передала изображение");
    const views = viewports(w, h);
    const crop = document.createElement("canvas");
    crop.width = crop.height = 128;
    const tile = crop.getContext("2d", { alpha: false, willReadFrequently: true });
    const context = document.createElement("canvas");
    const factor = Math.min(1, 256 / Math.max(w, h));
    context.width = Math.max(2, Math.round(w * factor));
    context.height = Math.max(2, Math.round(h * factor));
    const wide = context.getContext("2d", { alpha: false, willReadFrequently: true });
    const layer = document.createElement("canvas");
    const blur = layer.getContext("2d", { alpha: false });
    if (!tile || !blur || !wide) throw new Error("Не удалось запустить фильтр");
    let timestamp = 0;
    const inspect = (frame: HTMLCanvasElement, time: number, view?: Viewport): void => {
      timestamp = Math.max(Math.floor(performance.now()), timestamp + 1);
      const detections = mask.detectForVideo(frame, timestamp).detections;
      const factor = (view?.side ?? w) / frame.width;
      const vertical = (view?.side ?? h) / frame.height;
      for (const detection of detections) {
        const box = detection.boundingBox;
        if (
          !box ||
          !(box.width > 0 && box.height > 0) ||
          !Number.isFinite(box.originX + box.originY + box.width + box.height)
        ) {
          throw new Error("Нет границ лица");
        }
        const x = (view?.x ?? 0) + box.originX * factor;
        const y = (view?.y ?? 0) + box.originY * vertical;
        const width = box.width * factor,
          height = box.height * vertical;
        const margin = Math.max(12, Math.max(width, height) * 0.46);
        boxes.push({ x: x - margin, y: y - margin, w: width + 2 * margin, h: height + 2 * margin, time });
      }
    };
    block();
    stream = target.captureStream(24);
    raw.getVideoTracks()[0].addEventListener("ended", fail);
    started = performance.now();
    const paint = (): void => {
      if (closed) return;
      const stamp = performance.now();
      if (hidden.readyState < 2 || hidden.paused || raw.getVideoTracks()[0].muted) {
        block();
        dropped++;
        timer = window.setTimeout(paint, 80);
        return;
      }
      src.drawImage(hidden, 0, 0, w, h);
      // Raw pixels only exist in a detached source. Publish after detection and masking.
      boxes = boxes.filter((b) => stamp - b.time < 320);
      wide.drawImage(source, 0, 0, context.width, context.height);
      inspect(context, stamp);
      for (const view of views) {
        tile.drawImage(source, view.x, view.y, view.side, view.side, 0, 0, crop.width, crop.height);
        inspect(crop, stamp, view);
      }
      if (boxes.length) {
        // Mask on the private canvas first, including recent positions during motion.
        const block = boxes.reduce((value, b) => Math.max(value, b.w / 9, b.h / 9), 36);
        const bw = Math.max(1, Math.floor(w / block)),
          bh = Math.max(1, Math.floor(h / block));
        if (layer.width !== bw || layer.height !== bh) {
          layer.width = bw;
          layer.height = bh;
        }
        blur.imageSmoothingQuality = "high";
        blur.drawImage(source, 0, 0, layer.width, layer.height);
        src.save();
        src.beginPath();
        boxes.forEach((b) => src.rect(b.x, b.y, b.w, b.h));
        src.clip();
        src.imageSmoothingEnabled = true;
        src.drawImage(layer, 0, 0, w, h);
        src.restore();
      }
      ctx.drawImage(source, 0, 0);
      frames++;
      const elapsed = performance.now() - stamp;
      totalLag += elapsed;
      last = performance.now();
      if (elapsed > 80) dropped++;
      timer = window.setTimeout(
        () => {
          try {
            paint();
          } catch {
            fail();
          }
        },
        Math.max(1, 42 - elapsed),
      );
    };
    paint();
    stale = window.setInterval(() => {
      if (performance.now() - Math.max(started, last) > 4000) fail();
    }, 800);
    return {
      stream,
      close,
      metrics: (): Diagnostic => ({
        width: w,
        height: h,
        frames,
        seconds: (performance.now() - started) / 1000,
        latency_ms: totalLag / Math.max(1, frames),
        dropped: Math.min(dropped, frames),
        privacy: !closed && frames > 0,
      }),
      capture: (): Promise<Blob> =>
        new Promise((resolve, reject) => {
          if (closed || !frames || performance.now() - last > 1000) {
            reject(new Error("Кадр недоступен"));
            return;
          }
          target.toBlob(
            (blob) => (blob ? resolve(blob) : reject(new Error("Нет снимка"))),
            "image/jpeg",
            0.78,
          );
        }),
    };
  } catch (e) {
    close();
    throw e;
  }
}

export type LiveConnection = { room: Room; feed?: Feed; disconnect: () => void };

export async function connectVideo(
  order: Order,
  video: HTMLVideoElement,
  signal: AbortSignal,
  available: (ok: boolean) => void,
  failed: (msg: string) => void,
): Promise<LiveConnection> {
  const { Room, RoomEvent, Track } = await import("livekit-client");
  const publisher = order.my_role === "provider";
  const room = new Room({ adaptiveStream: false, dynacast: false });
  let feed: Feed | undefined;
  let disposed = false;
  let frameTimer = 0;
  let canReceive = false;
  function watchVideo(): void {
    window.clearInterval(frameTimer);
    let frames = -1,
      lastFrame = performance.now();
    frameTimer = window.setInterval(() => {
      if (disposed || !canReceive || video.paused || video.readyState < 2) {
        available(false);
        return;
      }
      const count = video.getVideoPlaybackQuality?.().totalVideoFrames ?? video.currentTime;
      if (count !== frames && count > 0) {
        lastFrame = performance.now();
        frames = count;
      }
      available(performance.now() - lastFrame < 3500);
    }, 750);
  }
  const disconnect = (): void => {
    if (disposed) return;
    disposed = true;
    window.clearInterval(frameTimer);
    video.onplaying = null;
    feed?.close();
    video.srcObject = null;
    void room.disconnect();
  };
  signal.addEventListener("abort", disconnect, { once: true });
  try {
    if (publisher) {
      feed = await protect(localStorage.getItem("videoDevice") || "", (message) => {
        failed(message);
        disconnect();
      });
      if (signal.aborted) {
        feed.close();
        throw new Error("Отменено");
      }
      video.srcObject = feed.stream;
      await video.play();
    }
    const data = await post<{ url: string; token: string }>(`/orders/${order.id}/video`);
    if (signal.aborted) throw new Error("Отменено");
    room.on(RoomEvent.TrackSubscribed, (track, _, participant) => {
      if (track.kind === "video" && participant.identity === order.provider && !publisher) {
        video.onplaying = () => {
          if (!disposed) {
            available(true);
            canReceive = true;
            watchVideo();
          }
        };
        track.attach(video);
        void video.play().catch(() => failed("Разрешите воспроизведение видео"));
      }
    });
    room.on(RoomEvent.TrackUnsubscribed, () => {
      canReceive = false;
      if (!disposed) available(false);
    });
    room.on(RoomEvent.Disconnected, () => {
      if (!disposed) {
        available(false);
        disconnect();
        failed("Эфир прерван. Подключитесь снова");
      }
    });
    room.on(RoomEvent.Reconnecting, () => {
      canReceive = false;
      if (!disposed) available(false);
    });
    room.on(RoomEvent.Reconnected, () => {
      canReceive = true;
      if (!disposed && publisher) available(true);
    });
    await room.connect(data.url, data.token, { autoSubscribe: !publisher });
    if (disposed) {
      await room.disconnect();
      throw new Error("Отменено");
    }
    if (feed) {
      const fullHD = Math.min(feed.metrics().width, feed.metrics().height) >= 1080;
      await room.localParticipant.publishTrack(feed.stream.getVideoTracks()[0], {
        source: Track.Source.Camera,
        simulcast: false,
        videoEncoding: { maxBitrate: fullHD ? 3200000 : 1800000, maxFramerate: 24 },
      });
      available(true);
    }
    return { room, feed, disconnect };
  } catch (e) {
    disconnect();
    throw e;
  }
}
