import { createClient } from "@/lib/supabase/server";

// The RPC validates the caller's JWT membership even on a conditional GET.
export const dynamic = "force-dynamic";

function failure(status: number) {
  return new Response(null, {
    status,
    headers: { "Cache-Control": "no-store", Vary: "Cookie, Authorization" },
  });
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const sku = params.get("sku");
  const version = params.get("v");
  if (!sku?.trim() || sku.length > 200 || !version || !/^[0-9a-f]{64}$/.test(version))
    return failure(400);

  const etag = '"' + version + '"';
  const matches = (request.headers.get("if-none-match") ?? "")
    .split(",")
    .some((value) => ["*", etag, "W/" + etag].includes(value.trim()));
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("read_product_photo", {
    p_sku: sku,
    p_version: version,
    p_metadata_only: matches,
  });
  if (error) {
    if (error.code === "42501" || error.code === "PGRST301" || error.code === "PGRST303")
      return failure(403);
    return failure(503);
  }
  if (!data) return failure(404);
  if (data.mime !== "image/webp" && data.mime !== "image/jpeg") return failure(503);

  const headers = {
    "Cache-Control": "private, no-cache, must-revalidate",
    "X-Content-Type-Options": "nosniff",
    "Content-Type": data.mime,
    ETag: etag,
    Vary: "Cookie, Authorization",
  };
  if (matches) return new Response(null, { status: 304, headers });
  if (typeof data.content !== "string") return failure(503);
  const image = new Uint8Array(Buffer.from(data.content, "base64"));
  return new Response(image, { headers });
}
