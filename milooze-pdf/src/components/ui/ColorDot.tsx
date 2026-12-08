export function ColorDot({ color, size = 10 }: { color: string; size?: number }) {
  return <span className="inline-block shrink-0 rounded-full ring-1 ring-black/15 ring-inset" style={{ width: size, height: size, background: color }} />;
}
