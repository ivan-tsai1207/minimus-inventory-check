const paths = {
  scan: "M8 3H4a1 1 0 0 0-1 1v4m13-5h4a1 1 0 0 1 1 1v4M3 16v4a1 1 0 0 0 1 1h4m13-5v4a1 1 0 0 1-1 1h-4M7 8v8m3-8v8m4-8v8m3-8v8",
  history: "M3 5v5h5M3.8 9.5a8.5 8.5 0 1 1 .5 6M12 7v5l3 2",
  event: "M4 7.5 12 3l8 4.5v9L12 21l-8-4.5zM4 7.5l8 4.5 8-4.5M12 12v9",
  sales: "M3 5h11v14H3zM9 12h12m-4-4 4 4-4 4",
  exit: "M10 4H5v16h5m4-4 4-4-4-4m-6 4h10",
} as const;

export default function WorkIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width="20"
      height="20"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
