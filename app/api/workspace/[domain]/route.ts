import { NextResponse } from "next/server";
import { workspaceMember, snapshot } from "@/lib/warehouse/server";
import type { Domain } from "@/lib/warehouse/server";
import { boxIdPattern, parseEventId } from "@/lib/warehouse/boxes";

type Context = { params: Promise<{ domain: string }> };
const reply = (value: unknown, status = 200) =>
  NextResponse.json(value, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
const valid = (domain: string): domain is Domain =>
  domain === "inventory" || domain === "event" || domain === "events" || domain === "boxes" || domain === "packing" || domain === "sales";
function requestedEvent(domain: Domain, params: URLSearchParams) {
  if (domain === "event") return parseEventId(params.get("eventId") ?? "1");
  if (domain === "packing") return parseEventId(params.get("eventId") ?? "");
}
function requestedBox(params: URLSearchParams) {
  const id = params.get("boxId");
  return id === null ? undefined : boxIdPattern.test(id) ? id : null;
}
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
  COUNT_ACTIVE: "這場活動已有進行中的盤點，請先完成或取消。",
  COUNT_CLOSED: "這次活動盤點已結束，請重新核對。",
  COUNT_EMPTY: "請至少掃描一件活動商品，或取消這次盤點。",
  COUNT_UNKNOWN: "找不到這個條碼。請核對吊牌，或先手動新增活動品項再掃。",
  PRODUCT_ALREADY_LISTED: "這個商品已在本輪庫存清單，請用商品 ID 搜尋。",
  ALREADY_UNCOUNTED: "這個品項目前已是未盤點。",
  BOX_COUNT_CLOSED: "這箱的盤點已結束，請重新核對。",
  BOX_CONFIRM_EMPTY: "請先確認這箱是空箱。",
  BOX_DRAFT_OPEN: "還有箱子正在盤點，請先完成或放棄該箱的暫存。",
  BOX_REMOVED: "這個箱子已刪除，請返回箱子清單。",
  BOX_HAS_ITEMS: "這箱還有商品。請先移到其他箱子，再刪除。",
  BOX_INSUFFICIENT: "來源箱內的件數不足，請核對最新清單。",
  BOX_RESERVED: "這箱有商品已保留給出庫單。請先核對出庫單再調整箱內件數。",
  SALE_MISSING: "找不到這張出庫單。",
  SALE_STATE: "目前無法執行這項出庫操作。請核對最新進度、已揀件數與退貨件數。",
  SALE_WRONG_BOX: "請核對這個品項的來源箱。",
  ACTIVITY_SUPPLY_LINKED: "這筆紀錄連動箱內件數，請在活動來源明細更正。",
  ACTIVITY_SUPPLY_ALREADY_USED: "這個品項的箱內件數或位置已變動，請先核對後續移動紀錄。",
  SCAN_NOT_CANCELLABLE: "這筆掃碼目前無法取消。請核對箱內件數與操作紀錄。",
  PICK_LIST_REQUIRED: "請先匯入這場活動的備貨清單。",
  EMPTY_PICK_LIST: "所選數量欄沒有 1 件以上的品項。",
  PICK_UNKNOWN: "這個條碼未列在本次備貨清單上。",
  ACTIVITY_PICKUP_FILLED: "這個品項的活動備貨數量已補足。",
  EVENT_EXISTS: "這一天已有同名活動，請調整活動名稱或日期。",
  EVENT_REMOVED: "這場活動已刪除，請返回活動清單。",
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
  scopeId?: number | string,
  boxId?: string,
) {
  if (!includeSnapshot || !receipt) return reply({ receipt });
  try {
    const data = await snapshot(
      domain,
      scopeId === undefined ? undefined : String(scopeId),
      auth.supabase,
      boxId,
    );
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
  const eventId = requestedEvent(domain, params);
  const boxId = domain === "boxes" || domain === "packing" ? requestedBox(params) : undefined;
  if (eventId === null) return reply({ error: "活動編號無效。" }, 400);
  if (boxId === null) return reply({ error: "箱號連結無效。" }, 400);
  if (domain === "sales" && (params.has("saleId") || params.has("q"))) {
    const order = params.get("saleId");
    const query = params.get("q")?.trim() || "";
    if ((order && !boxIdPattern.test(order)) || query.length > 120) return reply({ error: messages.INVALID_INPUT }, 400);
    const { data, error } = await auth.supabase.rpc("sales_snapshot", { p_order: order || null, p_query: query });
    return error ? reply({ error: "暫時無法讀取出庫紀錄。" }, 503) : reply({ data });
  }
  const boxHistory = params.get("boxHistory");
  if (boxHistory !== null && (domain === "boxes" || domain === "packing")) {
    const draft = params.get("draft");
    const before = params.get("before");
    if (!boxId || !boxHistory.trim() || boxHistory.length > 200 ||
        (draft !== null && !boxIdPattern.test(draft)) ||
        (before !== null && !/^[1-9]\d{0,17}$/.test(before))) {
      return reply({ error: messages.INVALID_INPUT }, 400);
    }
    const { data, error } = await auth.supabase.rpc("box_item_count_history", {
      p_box: boxId, p_event: eventId ?? null, p_draft: draft, p_sku: boxHistory, p_before: before,
    });
    if (error) return reply({ error: "暫時無法讀取箱內盤點紀錄。" }, 503);
    const entries = data.slice(0, 25);
    return reply({ entries, next: data.length > 25 ? entries[24].id : null });
  }
  const barcode = params.get("barcode");
  const supplyCode = params.get("supplyCode");
  if (supplyCode !== null && domain === "packing") {
    const code = supplyCode.trim();
    if (!code || code.length > 200) return reply({ error: messages.INVALID_CODE }, 400);
    const { data, error } = await auth.supabase.rpc("activity_supply_product", { p_event: eventId, p_code: code });
    return error ? reply({ error: "無法讀取活動商品。" }, 503) : reply({ data });
  }
  if (barcode !== null && (domain === "boxes" || domain === "packing")) {
    if (!barcode.trim() || barcode.length > 200) return reply({ error: messages.INVALID_CODE }, 400);
    const code = barcode.trim();
    const result = domain === "packing"
      ? await auth.supabase.rpc("activity_supply_product", { p_event: eventId, p_code: code })
      : await auth.supabase.from("product_codes").select("sku:product_id").eq("code", code).maybeSingle();
    return result.error ? reply({ error: "無法讀取條碼。" }, 503) :
      reply({ sku: (domain === "packing" ? result.data?.product_id : result.data?.sku) ?? code });
  }
  const pickupSku = params.get("activityPickup");
  if (domain === "inventory" && pickupSku !== null) {
    if (!pickupSku.trim() || pickupSku.length > 200) return reply({ error: messages.INVALID_PRODUCT }, 400);
    const { data, error } = await auth.supabase.rpc("activity_pickup_targets", { p_sku: pickupSku });
    return error ? reply({ error: "無法讀取活動備貨需求。" }, 503) : reply({ data });
  }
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
      .select("result,command")
      .eq("request_id", params.get("receipt"))
      .maybeSingle();
    if (data && !error) {
      const matchesScope =
        domain === "sales"
          ? data.command.startsWith("sales/")
          : domain === "inventory"
          ? data.command.startsWith("inventory/")
          : domain === "boxes"
            ? boxId ? data.result?.box === boxId && data.command.startsWith("box/") && data.command !== "box/create"
              : data.command === "box/create"
          : domain === "packing"
            ? data.result?.activity === eventId && (boxId
              ? data.result?.box === boxId && data.command.startsWith("packing/") && data.command !== "packing/create"
              : data.command === "packing/create" || data.command === "packing/import")
          : domain === "events"
            ? data.command === "event/create"
            : data.command.startsWith("event/") &&
              data.command !== "event/create" &&
              data.result?.activity === eventId;
      if (!matchesScope)
        return reply({ error: messages.REQUEST_CONFLICT }, 409);
    }
    return error
      ? reply({ error: "暫時無法核對儲存結果。" }, 503)
      : receiptReply(
          domain,
          auth,
          data?.result ?? null,
          params.get("snapshot") === "1",
          eventId ?? boxId,
          boxId,
        );
  }
  try {
    return reply({
      data: await snapshot(
        domain,
        domain === "inventory" ? params.get("id") || undefined : String(eventId ?? boxId ?? "") || undefined,
        auth.supabase,
        boxId,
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
    typeof body.data !== "object" ||
    Array.isArray(body.data)
  )
    return reply({ error: "操作格式錯誤。" }, 400);
  const params = new URL(req.url).searchParams;
  const eventId = requestedEvent(domain, params);
  const boxId = domain === "boxes" || domain === "packing" ? requestedBox(params) : undefined;
  const listAction = body.action === "create" || (domain === "packing" && body.action === "import");
  if ((domain === "boxes" || domain === "packing") && (boxId === null ||
      (boxId ? listAction || body.data.box !== boxId : !listAction || "box" in body.data))) {
    return reply({ error: "操作與所選箱號不符。" }, 400);
  }
  if (
    eventId === null ||
    (domain === "event" &&
      (body.action === "create" || (body.data.eventId ?? 1) !== eventId)) ||
    (domain === "events" &&
      (body.action !== "create" || "eventId" in body.data)) ||
    (domain === "packing" && body.data.eventId !== eventId)
  )
    return reply({ error: "操作與所選活動不符。" }, 400);
  const managingBox = ["rename", "remove", "move"].includes(body.action);
  if (domain === "sales" && body.action !== "create" && !boxIdPattern.test(body.data.order ?? "")) {
    return reply({ error: messages.INVALID_INPUT }, 400);
  }
  const command = domain === "boxes" ? managingBox ? "warehouse_box_manage" : "warehouse_box_write"
    : domain === "packing" ? managingBox ? "activity_box_manage" : "activity_packing_write"
    : domain === "sales" ? "sales_write"
    : domain === "inventory" ? "warehouse_write"
    : domain === "event" && body.action.startsWith("count_") ? "activity_count_write"
    : "activity_write";
  const { data, error } = (domain === "boxes" || domain === "packing") && body.action === "undo_scan"
    ? await auth.supabase.rpc("box_cancel_scan", { p_request: body.key, p_data: body.data, p_event: eventId ?? null })
    : domain === "boxes" && body.action === "pickup_activity"
    ? await auth.supabase.rpc("activity_pickup_from_warehouse", { p_request: body.key, p_data: body.data })
    : (domain === "boxes" && body.action === "transfer") ||
      (domain === "packing" && body.action === "receive_japan") ||
      (domain === "event" && body.action === "undo_supply")
    ? await auth.supabase.rpc("activity_box_supply", { p_request: body.key, p_action: body.action, p_data: body.data })
    : (domain === "inventory" || domain === "boxes") && body.action === "add_product"
    ? await auth.supabase.rpc("warehouse_add_product", { p_request: body.key, p_data: body.data })
    : body.action === "restore" && (domain === "inventory" || domain === "event")
    ? await auth.supabase.rpc(
        domain === "inventory" ? "restore_inventory_row" : "restore_event_count_row",
        { p_request: body.key, p_data: body.data },
      )
    : await auth.supabase.rpc(command, {
        p_request: body.key, p_action: body.action, p_data: body.data,
      });
  if (!error)
    return receiptReply(
      domain,
      auth,
      data,
      body.returnSnapshot === true,
      eventId ?? boxId ?? undefined,
      boxId ?? undefined,
    );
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
  if (error.code === "23505" && domain === "boxes" && ["create", "rename"].includes(body.action))
    return reply({ error: "這個地點已有相同箱號，請選擇清單中的箱子。" }, 409);
  if (error.code === "23505" && domain === "packing" && ["create", "rename"].includes(body.action))
    return reply({ error: "這場活動已有相同箱號，請選擇清單中的箱子。" }, 409);
  if (error.code === "23505")
    return reply(
      { error: "已有進行中的盤點，或品項已存在。請核對最新資料。" },
      409,
    );
  if (error.code === "23514" && error.message.includes("inventory_box_qty"))
    return reply({ error: "庫存總數須涵蓋已確認的箱內件數。請到該箱調整。" }, 409);
  if (/^22|^23/.test(error.code))
    return reply({ error: "欄位或數量無效，請核對後再試。" }, 422);
  return reply({ error: "儲存結果尚未確認，請重試核對。" }, 503);
}
