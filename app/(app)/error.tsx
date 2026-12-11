"use client";
export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <main className="work">
      <section className="panel">
        <h1>暫時無法讀取資料</h1>
        <p>請確認網路連線。若持續出現此訊息，請管理員核對資料庫版本。</p>
        <button onClick={reset}>重新載入</button>
      </section>
    </main>
  );
}
