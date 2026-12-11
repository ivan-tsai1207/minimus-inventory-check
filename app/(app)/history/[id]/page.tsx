import { notFound } from "next/navigation";
import { snapshot } from "@/lib/warehouse/server";
import HistoryDetailClient from "./HistoryDetailClient";
export default async function HistoryDetail({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const s = await snapshot("inventory", id);
  if (!s) notFound();
  return <HistoryDetailClient session={s} />;
}
