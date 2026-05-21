export default function SettingsPage() {
  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", background: "var(--bg)", overflow: "auto" }}>
      {/* Header */}
      <div style={{ padding: "28px 32px 24px", background: "var(--surface)", borderBottom: "1px solid var(--border)", flexShrink: 0 }}>
        <div className="section-eyebrow" style={{ marginBottom: 8 }}>ORGANIZATION · SETTINGS</div>
        <h1 style={{ fontSize: 26, fontWeight: 500, letterSpacing: "-0.01em", margin: 0 }}>系統設定</h1>
        <p style={{ fontSize: 13, color: "var(--ink-3)", margin: "6px 0 0", lineHeight: 1.55 }}>
          工作表連結、掃碼格式、匯出設定。
        </p>
      </div>

      <div style={{ padding: 32, maxWidth: 860 }}>
        {/* Section: About */}
        <section style={{ marginBottom: 32 }}>
          <div className="section-eyebrow" style={{ marginBottom: 12 }}>關於系統</div>
          <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
            <div style={{ display: "flex", alignItems: "flex-start", padding: "16px 20px", gap: 24 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 14, fontWeight: 500 }}>MINIMUS 庫存系統</div>
                <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 4, lineHeight: 1.55 }}>
                  服飾倉庫條碼盤點系統。資料儲存於 Supabase 雲端資料庫。
                </div>
              </div>
              <div style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--ink-4)", padding: "4px 10px", borderRadius: 999, border: "1px solid var(--border)", background: "var(--surface-2)" }}>
                v2.0
              </div>
            </div>
          </div>
        </section>

        {/* Section: Scan */}
        <section style={{ marginBottom: 32 }}>
          <div className="section-eyebrow" style={{ marginBottom: 12 }}>掃碼設定</div>
          <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
            <div style={{ padding: "16px 20px", borderBottom: "1px solid var(--border-subtle)", display: "flex", alignItems: "flex-start", gap: 24 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 14, fontWeight: 500 }}>支援的條碼格式</div>
                <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 4, lineHeight: 1.55 }}>
                  使用裝置內建的 BarcodeDetector API 進行掃描。
                </div>
              </div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                {["EAN-13", "Code 128", "QR Code", "UPC-A", "Code 39"].map((f) => (
                  <span key={f} style={{ height: 26, padding: "0 10px", display: "inline-flex", alignItems: "center", border: "1px solid var(--ink)", background: "var(--ink)", color: "#fff", borderRadius: 999, fontSize: 11, fontFamily: "var(--font-mono)" }}>
                    <span style={{ width: 5, height: 5, borderRadius: "50%", background: "#fff", marginRight: 6 }} />
                    {f}
                  </span>
                ))}
              </div>
            </div>
            <div style={{ padding: "16px 20px", display: "flex", alignItems: "flex-start", gap: 24 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 14, fontWeight: 500 }}>時區</div>
                <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 4 }}>
                  所有時間戳記固定使用 Asia/Taipei（UTC+8）。
                </div>
              </div>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6, height: 32, padding: "0 12px", background: "var(--surface-2)", border: "1px solid var(--border-strong)", borderRadius: 6, fontSize: 13, color: "var(--ink-2)" }}>
                <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--ink-4)" }} />
                Asia/Taipei · UTC+8
                <span className="mono" style={{ fontSize: 11, color: "var(--ink-4)", marginLeft: 6 }}>固定</span>
              </span>
            </div>
          </div>
        </section>

        {/* Section: Data */}
        <section style={{ marginBottom: 32 }}>
          <div className="section-eyebrow" style={{ marginBottom: 12 }}>資料與匯出</div>
          <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
            <div style={{ padding: "16px 20px", borderBottom: "1px solid var(--border-subtle)", display: "flex", alignItems: "flex-start", gap: 24 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 14, fontWeight: 500 }}>資料儲存</div>
                <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 4, lineHeight: 1.55 }}>
                  所有盤點資料永久儲存於 Supabase PostgreSQL 資料庫，支援多人即時存取。
                </div>
              </div>
              <span className="pill pill--done"><span className="dot" />Supabase</span>
            </div>
            <div style={{ padding: "16px 20px", display: "flex", alignItems: "flex-start", gap: 24 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 14, fontWeight: 500 }}>匯出格式</div>
                <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 4 }}>
                  盤點作業與歷史紀錄均可匯出為 XLSX（Excel）格式。
                </div>
              </div>
              <span style={{ fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--ink-2)", padding: "4px 10px", border: "1px solid var(--border-strong)", borderRadius: 6, background: "var(--surface-2)" }}>
                .xlsx
              </span>
            </div>
          </div>
        </section>

        {/* Section: Source */}
        <section>
          <div className="section-eyebrow" style={{ marginBottom: 12 }}>資料來源</div>
          <div style={{ background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 10, overflow: "hidden" }}>
            <div style={{ padding: "16px 20px" }}>
              <div style={{ fontSize: 14, fontWeight: 500 }}>Google Sheets 匯入</div>
              <div style={{ fontSize: 12, color: "var(--ink-3)", marginTop: 4, lineHeight: 1.55, marginBottom: 10 }}>
                在盤點作業頁貼入 Google Sheets 連結，系統將自動讀取品番、品名、顏色、尺寸、預期數量。
              </div>
              <div style={{ padding: "10px 14px", borderRadius: 6, background: "var(--surface-2)", border: "1px solid var(--border)", fontFamily: "var(--font-mono)", fontSize: 12, color: "var(--ink-3)", lineHeight: 1.8 }}>
                必要欄位：品番（barcode / product_id）、品名（name）<br />
                選填欄位：顏色（color）、尺寸（size）、預期數量（expected_qty）
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
