import { useMemo } from "react";

const BLOCKED_TAGS =
  "script,iframe,frame,frameset,object,embed,form,input,button,textarea,select,link,meta,base,style,svg,math,video,audio,source,track";
const URL_ATTRIBUTES = ["href", "src", "action", "formaction", "poster", "background"];

function isSafeLink(value: string): boolean {
  const url = value.trim().toLowerCase();
  return url.startsWith("http://") || url.startsWith("https://") || url.startsWith("mailto:") || url.startsWith("#");
}

/**
 * Email HTML is untrusted. It is cleaned here and then rendered in a sandboxed
 * iframe without allow-scripts or allow-same-origin, so even malformed markup
 * cannot run script or reach the application DOM. Remote images are stripped to
 * avoid tracking pixels; inline data: images are kept.
 */
function prepareHtml(html: string): string {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll(BLOCKED_TAGS).forEach((node) => node.remove());

  doc.querySelectorAll("*").forEach((element) => {
    for (let index = element.attributes.length - 1; index >= 0; index -= 1) {
      const attribute = element.attributes[index];
      const name = attribute.name.toLowerCase();
      if (name.startsWith("on") || name === "srcdoc" || name === "ping" || name === "srcset" || name === "imagesrcset") {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (name === "style" && /url\s*\(|expression\s*\(|@import/i.test(attribute.value)) {
        element.removeAttribute(attribute.name);
        continue;
      }
      if (name === "src" && element.tagName === "IMG" && attribute.value.trim().toLowerCase().startsWith("data:image/")) {
        continue;
      }
      if (URL_ATTRIBUTES.includes(name) && !isSafeLink(attribute.value)) {
        element.removeAttribute(attribute.name);
      }
    }
    if (element.tagName === "A") {
      element.setAttribute("target", "_blank");
      element.setAttribute("rel", "noopener noreferrer nofollow");
    }
    if (element.tagName === "IMG") {
      const src = (element.getAttribute("src") ?? "").trim();
      const lowerSrc = src.toLowerCase();
      if (lowerSrc.startsWith("http://") || lowerSrc.startsWith("https://") || lowerSrc.startsWith("//")) {
        element.setAttribute("data-blocked-src", src);
        element.removeAttribute("src");
      }
    }
  });

  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; connect-src 'none'"><style>
    :root { color-scheme: light; }
    body { margin: 0; padding: 0; font: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #1f2430; background: #fff; overflow-wrap: anywhere; }
    img { max-width: 100%; height: auto; }
    img:not([src]) { display: inline-block; min-width: 80px; min-height: 20px; border: 1px dashed #c9ced8; color: #7b8494; }
    a { color: #1b62d6; }
    table { max-width: 100%; }
    blockquote { margin: 8px 0; padding-left: 10px; border-left: 2px solid #d8dce5; color: #5b6474; }
  </style></head><body>${doc.body.innerHTML}</body></html>`;
}

export default function EmailHtml({ html, title }: { html: string; title: string }) {
  const srcDoc = useMemo(() => prepareHtml(html), [html]);
  return (
    <iframe
      className="email-html-frame"
      title={title}
      sandbox="allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
      style={{ width: "100%", height: 320, border: 0, background: "#fff", borderRadius: 6 }}
    />
  );
}
