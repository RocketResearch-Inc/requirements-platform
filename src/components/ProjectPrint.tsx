// Decorative themes use only CSS. Topic selection stays stable across sort orders.
const patterns: Record<string, string> = {
  "civic-tech": "paths", accessibility: "paths", devtools: "pulse",
  "data-tools": "pulse", react: "grid", postgres: "grid",
};

export function ProjectPrint({ topic }: { topic?: string }) {
  const pattern = topic && Object.hasOwn(patterns, topic) ? patterns[topic] : "lines";
  return <div aria-hidden="true" className="project-print" data-pattern={pattern} />;
}
