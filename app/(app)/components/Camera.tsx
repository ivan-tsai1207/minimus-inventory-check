"use client";
import { useEffect, useRef, useState } from "react";
import { presentationGate } from "@/lib/warehouse/scanner";
import { playScanSound, prepareScanSound } from "@/lib/warehouse/scanSound";

const readyHint = "將一張吊牌的條碼橫放在畫面中央，掃到後移開。";
const readingAngles = [0, 8, -8];

function drawViewfinder(
  video: HTMLVideoElement,
  ctx: CanvasRenderingContext2D,
) {
  const { videoWidth, videoHeight, clientWidth, clientHeight } = video;
  if (!videoWidth || !videoHeight || !clientWidth || !clientHeight)
    return false;

  // Match the centered object-fit: cover preview, including after a phone rotates.
  const scale = Math.max(clientWidth / videoWidth, clientHeight / videoHeight);
  const cropWidth = clientWidth / scale;
  const cropHeight = clientHeight / scale;
  const width = Math.min(1280, Math.round(cropWidth));
  const height = Math.max(1, Math.round((width * cropHeight) / cropWidth));
  const canvas = ctx.canvas;
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  ctx.drawImage(
    video,
    (videoWidth - cropWidth) / 2,
    (videoHeight - cropHeight) / 2,
    cropWidth,
    cropHeight,
    0,
    0,
    width,
    height,
  );
  return true;
}

function rotateFrame(
  source: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  degrees: number,
) {
  const angle = (degrees * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const { width, height } = source;
  const canvas = ctx.canvas;
  const rotatedWidth = Math.ceil(width * cos + height * Math.abs(sin));
  const rotatedHeight = Math.ceil(height * cos + width * Math.abs(sin));
  if (canvas.width !== rotatedWidth || canvas.height !== rotatedHeight) {
    canvas.width = rotatedWidth;
    canvas.height = rotatedHeight;
  }
  ctx.fillStyle = "white";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.setTransform(cos, sin, -sin, cos, canvas.width / 2, canvas.height / 2);
  ctx.drawImage(source, -width / 2, -height / 2);
  ctx.restore();
  return canvas;
}

export default function Camera({
  onCode,
  paused,
  children,
  onClose,
  requireClear = false,
  waitForClearOnOpen = false,
  searchOnly = false,
}: {
  onCode: (code: string) => void | boolean | Promise<void | boolean>;
  paused: boolean;
  children?: React.ReactNode;
  onClose: () => void;
  requireClear?: boolean;
  waitForClearOnOpen?: boolean;
  searchOnly?: boolean;
}) {
  const section = useRef<HTMLElement>(null),
    video = useRef<HTMLVideoElement>(null),
    onRead = useRef(onCode),
    hold = useRef(paused);
  const [tagHeld, setTagHeld] = useState(waitForClearOnOpen);
  const [accept] = useState(() => presentationGate(setTagHeld, requireClear, waitForClearOnOpen));
  const [enabled, setEnabled] = useState(true),
    [hint, setHint] = useState("正在開啟後鏡頭…"),
    [manual, setManual] = useState("");
  useEffect(() => {
    onRead.current = onCode;
    hold.current = paused;
  }, [onCode, paused]);
  useEffect(() => {
    section.current?.scrollIntoView({ block: "start" });
    const visibility = () => {
      if (document.hidden) setEnabled(false);
    };
    document.addEventListener("visibilitychange", visibility);
    const hide = () => setEnabled(false);
    window.addEventListener("pagehide", hide);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
    };
  }, []);
  useEffect(() => {
    if (!enabled) return;
    let ended = false,
      stream: MediaStream | undefined,
      timer: ReturnType<typeof setTimeout> | undefined;
    const player = video.current!;
    async function start() {
      let phase = "camera";
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw Error();
        // Load the decoder while the browser asks for camera permission.
        const decoder = import("@zxing/browser").then(
          (module) => module.BrowserMultiFormatReader,
          () => null,
        );
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 1280 },
          },
          audio: false,
        });
        if (ended) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        phase = "play";
        player.muted = true;
        player.playsInline = true;
        player.srcObject = stream;
        await player.play();
        phase = "decoder";
        const BrowserMultiFormatReader = await decoder;
        if (ended) return;
        if (!BrowserMultiFormatReader) throw Error("Decoder unavailable");
        const reader = new BrowserMultiFormatReader(),
          canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const rotated = document
          .createElement("canvas")
          .getContext("2d", { willReadFrequently: true });
        if (!ctx || !rotated) throw Error();
        let angleIndex = 0;
        let lastVideoTime = -1;
        const track = stream.getVideoTracks()[0];
        track.onended = () => {
          if (!ended) {
            setHint("鏡頭已中斷");
            setEnabled(false);
          }
        };
        setHint(readyHint);
        function frame() {
          if (ended) return;
          if (
            player.readyState >= 2 &&
            player.currentTime !== lastVideoTime &&
            !hold.current &&
            !document.hidden &&
            drawViewfinder(player, ctx!)
          ) {
            lastVideoTime = player.currentTime;
            let code: string | null = null;
            try {
              const degrees = readingAngles[angleIndex];
              const frameToRead = degrees
                ? rotateFrame(canvas, rotated!, degrees)
                : canvas;
              code =
                reader.decodeFromCanvas(frameToRead).getText().trim() || null;
            } catch {
              /* No readable tag in this frame. */
            }
            // Try just one angle per frame and stay on the one that reads this tag.
            if (!code) angleIndex = (angleIndex + 1) % readingAngles.length;
            if (accept(code, performance.now()) && code) {
              void Promise.resolve(onRead.current(code)).then((saved) => {
                if (saved === true && !ended && !searchOnly) playScanSound();
              }, () => {});
            }
          }
          timer = setTimeout(frame, 110);
        }
        frame();
      } catch (err) {
        stream?.getTracks().forEach((t) => t.stop());
        if (!ended) {
          console.warn(
            "MINIMUS camera",
            phase,
            err instanceof Error ? err.name + " " + err.message : "unavailable",
          );
          setHint(
            phase === "decoder"
              ? "無法載入條碼辨識，請重新啟動鏡頭或手動輸入。"
              : "無法使用鏡頭。請確認 Safari 相機權限，也可以手動輸入。",
          );
          setEnabled(false);
        }
      }
    }
    setHint("正在開啟後鏡頭…");
    void start();
    return () => {
      ended = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
      player.srcObject = null;
    };
  }, [enabled, accept, searchOnly]);
  return (
    <section ref={section} className="panel camera" aria-label={searchOnly ? "條碼搜尋" : "手機掃碼"}>
      <div className="bar">
        <h2>{searchOnly ? "掃碼搜尋商品" : "掃描吊牌"}</h2>
        <button type="button" onClick={onClose}>
          收起鏡頭
        </button>
      </div>
      <div className="camera-viewfinder" hidden={!enabled}>
        <video ref={video} autoPlay muted playsInline aria-label="後鏡頭畫面" />
      </div>
      <p role="status">
        {paused
          ? "掃碼已暫停，請先處理下方提示。"
          : enabled
            ? searchOnly && hint === readyHint
              ? "對準商品條碼，搜尋結果會顯示在下方。"
              : tagHeld && hint === readyHint
              ? "移開吊牌，再掃下一件。"
              : hint
            : hint.startsWith("無法")
              ? hint
              : "鏡頭已暫停。"}
      </p>
      {!enabled && (
        <button
          onClick={() => {
            if (!searchOnly) prepareScanSound();
            setHint("正在開啟後鏡頭…");
            setEnabled(true);
          }}
          disabled={paused}
        >
          重新啟動鏡頭
        </button>
      )}
      {children}
      {!searchOnly && <details open={!enabled || undefined}>
        <summary>手動輸入</summary>
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            const code = manual.trim();
            if (code && !paused) {
              onRead.current(code);
              setManual("");
            }
          }}
        >
          <label>
            手動輸入商品 ID 或條碼
            <input
              value={manual}
              onChange={(e) => setManual(e.target.value)}
              autoCapitalize="none"
              autoComplete="off"
            />
          </label>
          <button disabled={paused || !manual.trim()}>辨識</button>
        </form>
      </details>}
    </section>
  );
}
