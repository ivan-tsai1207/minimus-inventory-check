import { requireRole } from "@/lib/auth/requireRole";
import { NextResponse } from "next/server";

export async function GET(request: Request) {
  try {
    await requireRole(["admin", "manager", "operator", "viewer"]);
  } catch {
    return NextResponse.json(
      { error: "請先使用有效帳號登入。" },
      { status: 403 },
    );
  }
  let url: URL;
  try {
    url = new URL(new URL(request.url).searchParams.get("url") || "");
  } catch {
    return NextResponse.json(
      { error: "請貼上 Google Sheets 網址。" },
      { status: 400 },
    );
  }
  const id = url.pathname.match(
    /^\/spreadsheets\/d\/([a-zA-Z0-9_-]+)(?:\/|$)/,
  )?.[1];
  if (url.protocol !== "https:" || url.hostname !== "docs.google.com" || !id)
    return NextResponse.json(
      { error: "請確認 Google Sheets 網址。" },
      { status: 400 },
    );
  try {
    const upstream = await fetch(
      "https://docs.google.com/spreadsheets/d/" + id + "/export?format=xlsx",
      { cache: "no-store", signal: AbortSignal.timeout(18000) },
    );
    if (
      !upstream.ok ||
      !upstream.body ||
      upstream.headers.get("content-type")?.includes("text/html")
    )
      return NextResponse.json(
        {
          error:
            "無法讀取這份試算表。可在有權限的帳號下載 Excel，再選「上傳檔案」。",
        },
        { status: 422 },
      );
    const reader = upstream.body.getReader(),
      chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 8 * 1024 * 1024) {
        await reader.cancel();
        return NextResponse.json(
          { error: "檔案超過 8 MB，請縮小匯入範圍。" },
          { status: 413 },
        );
      }
      chunks.push(value);
    }
    const file = Buffer.concat(chunks);
    if (file[0] !== 80 || file[1] !== 75)
      return NextResponse.json(
        { error: "沒有收到 Excel 檔案，請改用上傳。" },
        { status: 422 },
      );
    return new Response(file, {
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json(
      { error: "暫時無法連線至 Google Sheets，請再試一次或上傳檔案。" },
      { status: 502 },
    );
  }
}
