import { parseSafeMarkdown, type InlineToken } from "@/lib/safe-markdown";

interface RichTextProps {
  text: string;
  compact?: boolean;
  className?: string;
}

function renderInline(tokens: InlineToken[], keyPrefix: string) {
  return tokens.map((tok, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (tok.kind) {
      case "strong":
        return (
          <strong key={key} className="font-semibold text-slate-100">
            {tok.text}
          </strong>
        );
      case "em":
        return (
          <em key={key} className="italic">
            {tok.text}
          </em>
        );
      case "code":
        return (
          <code
            key={key}
            className="rich-inline-code rounded border border-slate-700/70 bg-slate-900/90 px-1.5 py-0.5 font-mono text-[0.88em] text-sky-300"
          >
            {tok.text}
          </code>
        );
      case "link":
        return (
          <a
            key={key}
            href={tok.href}
            target="_blank"
            rel="noopener noreferrer"
            className="font-medium text-sky-300 underline decoration-sky-400/40 underline-offset-2 hover:text-sky-200 hover:decoration-sky-300"
          >
            {tok.label}
          </a>
        );
      default:
        return <span key={key}>{tok.text}</span>;
    }
  });
}

export function RichText({ text, compact = false, className = "" }: RichTextProps) {
  const blocks = parseSafeMarkdown(text);
  if (blocks.length === 0) return null;

  const spacing = compact ? "space-y-1.5 text-xs leading-relaxed" : "space-y-2.5 text-sm leading-relaxed";

  return (
    <div className={`rich-text break-words ${spacing} ${className}`}>
      {blocks.map((block, idx) => {
        const key = `blk-${idx}`;
        switch (block.kind) {
          case "heading":
            return block.level === 2 ? (
              <h3 key={key} className="pt-1 text-base font-bold text-slate-100">
                {renderInline(block.tokens, key)}
              </h3>
            ) : (
              <h4 key={key} className="pt-0.5 text-sm font-semibold text-slate-100">
                {renderInline(block.tokens, key)}
              </h4>
            );
          case "blockquote":
            return (
              <blockquote
                key={key}
                className="rich-blockquote border-l-2 border-sky-400/60 bg-slate-900/60 py-1.5 pl-3 pr-2 text-slate-300"
              >
                {renderInline(block.tokens, key)}
              </blockquote>
            );
          case "ul":
            return (
              <ul key={key} className="list-disc space-y-1 pl-5 text-slate-300">
                {block.items.map((item, j) => (
                  <li key={`${key}-li-${j}`}>{renderInline(item, `${key}-li-${j}`)}</li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={key} className="list-decimal space-y-1 pl-5 text-slate-300">
                {block.items.map((item, j) => (
                  <li key={`${key}-ol-${j}`}>{renderInline(item, `${key}-ol-${j}`)}</li>
                ))}
              </ol>
            );
          case "code":
            return (
              <pre
                key={key}
                className="rich-code-block overflow-x-auto rounded-lg border border-slate-800 bg-[#07090e] p-3 font-mono text-xs leading-relaxed text-slate-200"
              >
                <code>{block.code}</code>
              </pre>
            );
          default:
            return (
              <p key={key} className="text-slate-300">
                {renderInline(block.tokens, key)}
              </p>
            );
        }
      })}
    </div>
  );
}
