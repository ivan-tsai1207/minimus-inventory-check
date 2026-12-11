"use client";
type Props = {
  online: boolean;
  pending: number;
  error: string;
  message: string;
  retry: () => void;
  busy: boolean;
};
export default function SaveState({
  online,
  pending,
  error,
  message,
  retry,
  busy,
}: Props) {
  if (!online || error)
    return (
      <div className="notice warning" role="alert">
        <strong>{!online ? "目前離線，掃碼已暫停。" : error}</strong>
        {pending > 0 && <span> 有 {pending} 筆操作等待核對。</span>}
        {online && (
          <button onClick={retry} disabled={busy}>
            重新核對並繼續
          </button>
        )}
      </div>
    );
  return (
    <p className="save-state" role="status">
      {pending ? "儲存中 · " + pending + " 筆" : message}
    </p>
  );
}
