import { NextResponse } from "next/server";
import { workspaceMember, snapshot } from "@/lib/warehouse/server";
import type { Domain } from "@/lib/warehouse/server";

type Context = { params: Promise<{ domain: string }> };
const reply = (value: unknown, status = 200) =>
  NextResponse.json(value, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
const valid = (domain: string): domain is Domain =>
  domain === "inventory" || domain === "event";
const messages: Record<string, string> = {
  FORBIDDEN: "目前的帳號沒有這項操作權限。",
  INVALID_INPUT: "請核對輸入的資料。",
  INVALID_QTY: "件數必須是有效的非負整數。",
  INVALID_CODE: "請確認條碼或商品 ID 的完整文字。",
  INVALID_PRODUCT: "請確認商品 ID 與真實商品名。",
  CODE_CONFLICT: "這個條碼已對應到另一款商品。",
  PRODUCT_CONFLICT:
    "相同商品 ID 已登記為不同品名、顏色或尺寸，請核對來源清單。",
  REQUEST_CONFLICT: "操作編號與內容不一致，請重新整理。",
  SESSION_CLOSED: "這場盤點已結束，請重新載入。",
  STALE: "資料剛被更新，請依重新載入的數量再次確認。",
  ROW_MISSING: "找不到這個品項，請重新核對。",
  INCOMPLETE: "仍有未盤點或待確認品項。",
  ARCHIVED: "活動已封存。",
  INSUFFICIENT: "所選來源與位置的件數不足。",
  RETURN_LIMIT: "請先確認預計歸還數，寄出數不能超過計畫。",
  REASON_REQUIRED: "請記錄更正或結案的原因。",
  ALREADY_REVERSED: "這筆紀錄已更正。",
  MOVE_DATE: "所選時間早於這款同來源貨品的上一次移動，請核對實際作業順序。",
};
async function member() {
  try {
    return await workspaceMember();
  } catch {
    return null;
  }
}
async function receiptReply(
  domain: Domain,
  auth: Awaited<ReturnType<typeof workspaceMember>>,
  receipt: unknown,
  includeSnapshot: boolean,
) {
  if (!includeSnapshot || !receipt) return reply({ receipt });
  try {
    const data = await snapshot(domain, undefined, auth.supabase);
    return reply({ receipt, data });
  } catch {
    // The write already committed. The client keeps its request ID for reconciliation.
    return reply({ error: "暫時無法讀回儲存結果，請重新核對。" }, 503);
  }
}
export async function GET(req: Request, ctx: Context) {
  const { domain } = await ctx.params;
  if (!valid(domain)) return reply({}, 404);
  const auth = await member();
  if (!auth) return reply({ error: "請重新登入或確認帳號狀態。" }, 403);
  const params = new URL(req.url).searchParams;
  if (domain === "inventory" && params.has("rowAudit")) {
    const offset = Math.max(
      0,
      Math.min(100000, Number(params.get("offset")) || 0),
    );
    const { data, error } = await auth.supabase
      .from("audit_log")
      .select("id,action,from_value,to_value,operator,created_at")
      .eq("row_id", params.get("rowAudit"))
      .order("created_at", { ascending: false })
      .order("id")
      .range(offset, offset + 24);
    return error
      ? reply({ error: "暫時無法讀取操作紀錄。" }, 503)
      : reply({ entries: data });
  }
  if (params.has("receipt")) {
    const { data, error } = await auth.supabase
      .from("operation_receipts")
      .select("result")
      .eq("request_id", params.get("receipt"))
      .maybeSingle();
    return error
      ? reply({ error: "暫時無法核對儲存結果。" }, 503)
      : receiptReply(
          domain,
          auth,
          data?.result ?? null,
          params.get("snapshot") === "1",
        );
  }
  try {
    return reply({
      data: await snapshot(
        domain,
        params.get("id") || undefined,
        auth.supabase,
      ),
    });
  } catch {
    return reply({ error: "暫時無法讀取已儲存資料。" }, 503);
  }
}
export async function POST(req: Request, ctx: Context) {
  const { domain } = await ctx.params;
  if (!valid(domain)) return reply({}, 404);
  if (!req.headers.get("content-type")?.startsWith("application/json"))
    return reply({}, 415);
  const origin = req.headers.get("origin");
  if (origin) {
    try {
      if (
        new URL(origin).host !==
        (req.headers.get("host") || new URL(req.url).host)
      )
        return reply({}, 403);
    } catch {
      return reply({}, 403);
    }
  }
  const auth = await member();
  if (!auth) return reply({ error: "請重新登入或確認帳號狀態。" }, 403);
  let body;
  try {
    body = await req.json();
  } catch {
    return reply({ error: "操作格式錯誤。" }, 400);
  }
  if (
    !body ||
    !/^[0-9a-f-]{36}$/i.test(body.key) ||
    typeof body.action !== "string" ||
    !body.data ||
    Array.isArray(body.data)
  )
    return reply({ error: "操作格式錯誤。" }, 400);
  const { data, error } = await auth.supabase.rpc(
    domain === "inventory" ? "warehouse_write" : "activity_write",
    { p_request: body.key, p_action: body.action, p_data: body.data },
  );
  if (!error)
    return receiptReply(domain, auth, data, body.returnSnapshot === true);
  if (messages[error.message]) {
    const sku =
      error.message === "PRODUCT_CONFLICT" && error.details
        ? "商品 ID " + error.details + "。"
        : "";
    return reply(
      { error: sku + messages[error.message] },
      error.message === "FORBIDDEN" ? 403 : 409,
    );
  }
  if (error.code === "23505")
    return reply(
      { error: "已有進行中的盤點，或品項已存在。請核對最新資料。" },
      409,
    );
  if (/^22|^23/.test(error.code))
    return reply({ error: "欄位或數量無效，請核對後再試。" }, 422);
  return reply({ error: "儲存結果尚未確認，請重試核對。" }, 503);
}
