"use client";

import { useState } from "react";

export default function RestoreUncounted({
  disabled,
  onRestore,
}: {
  disabled: boolean;
  onRestore: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);

  if (!confirming) {
    return (
      <button type="button" disabled={disabled} onClick={() => setConfirming(true)}>
        恢復未盤點
      </button>
    );
  }

  return (
    <div className="notice">
      <p>清除這個品項本輪的實盤件數。下次掃到它會從 1 件開始。</p>
      <div className="actions">
        <button type="button" disabled={disabled} onClick={() => void onRestore()}>
          確認恢復未盤點
        </button>
        <button type="button" disabled={disabled} onClick={() => setConfirming(false)}>
          返回修改
        </button>
      </div>
    </div>
  );
}
