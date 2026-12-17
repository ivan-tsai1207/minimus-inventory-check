import { snapshot, workspaceMember } from "@/lib/warehouse/server";
import { boxIdPattern } from "@/lib/warehouse/boxes";
import SalesClient from "./SalesClient";

export default async function SalesPage({ searchParams }: {
  searchParams: Promise<{ box?: string | string[]; sku?: string | string[] }>;
}) {
  const { memberId, role } = await workspaceMember();
  const [initial, query] = await Promise.all([snapshot("sales"), searchParams]);
  const box = typeof query.box === "string" && boxIdPattern.test(query.box) ? query.box : undefined;
  const sku = typeof query.sku === "string" && query.sku.length <= 200 ? query.sku.trim() : undefined;
  return <SalesClient actor={memberId} initial={initial} writable={role !== "viewer"}
    sourceBox={box} sourceSku={sku} />;
}
