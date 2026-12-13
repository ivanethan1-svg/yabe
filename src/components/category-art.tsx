import { GLYPHS, TONES } from "./glyphs";

/** Illustration for a category, used until listings have real photos. */
export function CategoryArt({ category }: { category: string }) {
  const [bg, fg] = TONES[category] ?? TONES.Electronics;
  const inner = (GLYPHS[category] ?? "").replaceAll("{fg}", fg);
  return (
    <svg viewBox="0 0 256 160" preserveAspectRatio="xMidYMid meet" style={{ background: bg }} aria-hidden="true">
      <rect width="256" height="160" fill={bg} />
      <ellipse cx="128" cy="150" rx="80" ry="8" fill="#000" opacity=".08" />
      {/* Static artwork from our own code, never user input. */}
      <g dangerouslySetInnerHTML={{ __html: inner }} />
    </svg>
  );
}
