"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
export default function PreviousCount() {
  const router = useRouter();
  const [saved, setSaved] = useState(""),
    [error, setError] = useState("");
  useEffect(() => {
    try {
      const records = localStorage.getItem("inventoryCheckItems"),
        products = localStorage.getItem("products");
      if ((records && records !== "[]") || (products && products !== "[]"))
        setSaved(
          JSON.stringify(
            {
              inventoryCheckItems: JSON.parse(records || "[]"),
              products: JSON.parse(products || "[]"),
            },
            null,
            2,
          ),
        );
      else router.replace("/inventory");
    } catch {
      setError("無法讀取這台裝置的舊版盤點紀錄。");
    }
  }, [router]);
  return (
    <main style={{ maxWidth: 560, margin: "2rem auto", padding: 20 }}>
      <h1>舊版裝置紀錄</h1>
      {saved && (
        <p>
          這台裝置留有舊版資料。
          <button
            className="btn"
            onClick={() => {
              const url = URL.createObjectURL(
                new Blob([saved], { type: "application/json" }),
              );
              const a = document.createElement("a");
              a.href = url;
              a.download = "MINIMUS-舊版裝置紀錄.json";
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}
          >
            下載紀錄
          </button>
        </p>
      )}
      {error && <p>{error}</p>}
      <Link href="/inventory">前往台灣倉庫盤點</Link>
    </main>
  );
}
