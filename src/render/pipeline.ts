import { marked } from "marked";
import DOMPurify from "dompurify";
import { processMarkdownInHtml } from "./island-markdown";

function getPurify(): typeof DOMPurify {
  if (typeof (DOMPurify as any)?.sanitize === "function") return DOMPurify;
  if (typeof (DOMPurify as any)?.default?.sanitize === "function") return (DOMPurify as any).default;
  if (typeof DOMPurify === "function") {
    const root = typeof window !== "undefined" ? window : (globalThis as any).window;
    if (root) return (DOMPurify as any)(root);
  }
  return DOMPurify;
}

/**
 * Creator-notes rendering pipeline.
 *
 * Mirrors how Lumiverse renders card HTML in chat (see the html-islands docs):
 * markdown is applied to text between tags, never to the HTML as a whole;
 * <style> blocks are pulled out, sanitised and returned separately; the
 * remaining markup is sanitised with DOMPurify.
 */

export interface RenderedNotes {
  /** Sanitised body markup (no <style> elements). */
  html: string;
  /** Ambient fixed overlay markup (e.g. rain, snow, particles). */
  ambientHtml: string;
  /** Readable card content without ambient overlay elements. */
  contentHtml: string;
  /** Sanitised author CSS, with @import / @font-face removed (see `hoisted`). */
  css: string;
  /**
   * @import (Google Fonts only) and @font-face rules. Fonts declared inside a
   * shadow root are not registered by browsers, so these must live in the
   * document stylesheet in every render mode.
   */
  hoisted: string;
}

const HAS_HTML_RE = /<\/?[a-z][\w:-]*(?:\s[^>]*)?\/?>/i;
const DOCUMENT_HTML_RE = /<(?:!doctype\b|html\b|head\b|body\b)/i;
const STYLE_TAG_RE = /<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi;
const FENCE_RE = /^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?^[ \t]*\1[`~]*[ \t]*$/gm;
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|apng|jpeg|jpg|gif|webp|avif|bmp);/i;
const FORBID_TAGS = ["script", "iframe", "frame", "object", "embed", "meta", "base", "link", "math", "style", "form"];
const FORBID_ATTR = ["srcdoc", "formaction"];
const ALLOWED_IMPORT_HOSTS = new Set(["fonts.googleapis.com"]);
const GALLERY_IMAGE_REFERENCE_PREFIX = "gallery://";
const RISU_IMG_TAG_RE = /<img="([^"]+)">/gi;

// ── Gallery & Character Asset References ────────────────────────────────────

function assetStem(name: string): string {
  const base = name.split("/").pop() || name;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(0, dot) : base;
}

function resolveGalleryImageId(source: string, assetMap: Record<string, string>): string | undefined {
  if (!source.toLowerCase().startsWith(GALLERY_IMAGE_REFERENCE_PREFIX)) return undefined;
  const normalized = GALLERY_IMAGE_REFERENCE_PREFIX + source.slice(GALLERY_IMAGE_REFERENCE_PREFIX.length);
  return assetMap[source] ?? assetMap[normalized] ?? assetMap[normalized.toLowerCase()];
}

function resolveAssetId(source: string, assetMap: Record<string, string>): string | undefined {
  const trimmed = source.trim();
  if (!trimmed) return undefined;
  const galleryId = resolveGalleryImageId(trimmed, assetMap);
  if (galleryId) return galleryId;
  const cleaned = trimmed.startsWith("embeded://") ? trimmed.slice("embeded://".length) : trimmed;
  return assetMap[cleaned] ?? assetMap[assetStem(cleaned)];
}

type ImageSourceReplacement = (match: string, before: string, quote: string, source: string, after: string) => string;

function replaceHtmlImageSources(text: string, mode: "gallery" | "asset", replace: ImageSourceReplacement): string {
  const images = /<img\b/gi;
  let image = images.exec(text);
  if (!image) return text;
  const sources = mode === "gallery"
    ? /(?=(\ssrc\s*=\s*(["'])([^"']+)\2))/gi
    : /(?=(\bsrc=(["'])([^"']+)["']))/gi;
  const nextSource = () => {
    const source = sources.exec(text);
    if (source) sources.lastIndex = source.index + 1;
    return source;
  };
  sources.lastIndex = images.lastIndex;
  let source = nextSource();
  let end = 0;
  let copied = 0;
  const output: string[] = [];
  do {
    const prefixEnd = text.indexOf(">", images.lastIndex);
    if (prefixEnd < 0) break;
    if (source && source.index < images.lastIndex) {
      sources.lastIndex = images.lastIndex;
      source = nextSource();
    }
    let selected: { source: RegExpExecArray; end: number } | undefined;
    while (source && source.index < prefixEnd) {
      const attributeEnd = source.index + source[1].length;
      if (end < attributeEnd) end = text.indexOf(">", attributeEnd);
      if (end < 0) break;
      selected = { source, end };
      if (mode === "gallery") break;
      source = nextSource();
    }
    if (selected) {
      const { source: match, end: tagEnd } = selected;
      const attributeStart = match.index + (mode === "gallery" ? 1 : 0);
      output.push(text.slice(copied, image.index), replace(
        text.slice(image.index, tagEnd + 1),
        text.slice(images.lastIndex, attributeStart),
        match[2],
        match[3],
        text.slice(match.index + match[1].length, tagEnd),
      ));
      copied = tagEnd + 1;
      images.lastIndex = copied;
    } else {
      images.lastIndex = prefixEnd + 1;
    }
    if (end < 0) break;
  } while ((image = images.exec(text)));
  return output.length ? output.join("") + text.slice(copied) : text;
}

function resolveRisuAssetTags(text: string, assetMap: Record<string, string>): string {
  if (!text.includes('<img="')) return text;
  RISU_IMG_TAG_RE.lastIndex = 0;
  return text.replace(RISU_IMG_TAG_RE, (match, assetName: string) => {
    const imageId = resolveAssetId(assetName, assetMap);
    if (imageId) return `\n\n![${assetName.replace(/[[\]]/g, "")}](/api/v1/images/${encodeURIComponent(imageId)})\n\n`;
    return match;
  });
}

function resolveGalleryImageSourcesInHtml(text: string, assetMap: Record<string, string>): string {
  // CSS url(gallery://...) in <style> blocks and inline style attributes
  text = text.replace(
    /\burl\(\s*(["']?)(gallery:\/\/[^\s"'()]+)\1\s*\)/gi,
    (match, _quote: string, source: string) => {
      const imageId = resolveGalleryImageId(source, assetMap);
      return imageId ? `url(/api/v1/images/${encodeURIComponent(imageId)})` : match;
    },
  );
  // Unquoted HTML <img src=gallery://...>
  text = text.replace(
    /(<img\b[^>]*?\ssrc\s*=\s*)(gallery:\/\/[^\s"'<>]+)(?=[\s/>])/gi,
    (match, before: string, source: string) => {
      const imageId = resolveGalleryImageId(source, assetMap);
      return imageId ? `${before}"/api/v1/images/${encodeURIComponent(imageId)}"` : match;
    },
  );
  // Quoted HTML <img src="gallery://..."> or other mapped asset sources, keeping original attributes
  return replaceHtmlImageSources(
    text,
    "gallery",
    (match, before: string, quote: string, source: string, after: string) => {
      const trimmed = source.trim();
      if (/^(?:https?:\/\/|\/|data:|blob:)/i.test(trimmed)) return match;
      const imageId = resolveAssetId(trimmed, assetMap);
      if (!imageId) return match;
      const localSource = `/api/v1/images/${encodeURIComponent(imageId)}`;
      return `<img${before}src=${quote}${localSource}${quote}${after}>`;
    },
  );
}

function resolveMarkdownImgTags(text: string, assetMap: Record<string, string>): string {
  let copied = 0;
  let cursor = 0;
  const output: string[] = [];
  while ((cursor = text.indexOf("![", cursor)) !== -1) {
    // Scan for closing `]`, respecting backslash-escaped `\[` and `\]` in alt text
    let labelEnd = -1;
    for (let i = cursor + 2; i < text.length; i++) {
      if (text[i] === "\\") {
        i++;
        continue;
      }
      if (text[i] === "]") {
        labelEnd = i;
        break;
      }
    }
    if (labelEnd === -1) break;
    if (text[labelEnd + 1] !== "(") {
      cursor = labelEnd + 1;
      continue;
    }
    const sourceEnd = text.indexOf(")", labelEnd + 2);
    if (sourceEnd === -1) break;
    if (sourceEnd === labelEnd + 2) {
      cursor = labelEnd + 1;
      continue;
    }
    const rawSrc = text.slice(labelEnd + 2, sourceEnd);
    const titleMatch = rawSrc.match(/^([\s\S]*?)(?<!\s)(\s+["'][^"']*["'])\s*$/);
    const urlPart = (titleMatch ? titleMatch[1] : rawSrc).trim().replace(/^<([^>]+)>$/, "$1");
    const titlePart = titleMatch ? titleMatch[2] : "";

    if (urlPart && !/^(?:https?:\/\/|\/|data:|blob:)/i.test(urlPart)) {
      const imageId = resolveAssetId(urlPart, assetMap);
      if (imageId) {
        const alt = text.slice(cursor + 2, labelEnd);
        output.push(text.slice(copied, cursor), `![${alt}](/api/v1/images/${encodeURIComponent(imageId)}${titlePart})`);
        copied = sourceEnd + 1;
      }
    }
    cursor = sourceEnd + 1;
  }
  return output.length ? output.join("") + text.slice(copied) : text;
}

/**
 * Rewrite `gallery://...`, `embeded://...`, `<img="...">`, and mapped character
 * asset references in non-fenced regions to `/api/v1/images/<imageId>`.
 */
export function resolveAssetReferences(raw: string, assetMap?: Record<string, string>): string {
  if (!assetMap || Object.keys(assetMap).length === 0) return raw;

  const resolveSegment = (segment: string): string => {
    let out = resolveRisuAssetTags(segment, assetMap);
    out = resolveGalleryImageSourcesInHtml(out, assetMap);
    out = resolveMarkdownImgTags(out, assetMap);
    return out;
  };

  const pieces: string[] = [];
  let cursor = 0;
  FENCE_RE.lastIndex = 0;
  for (let m = FENCE_RE.exec(raw); m; m = FENCE_RE.exec(raw)) {
    pieces.push(resolveSegment(raw.slice(cursor, m.index)));
    pieces.push(m[0]);
    cursor = m.index + m[0].length;
  }
  pieces.push(resolveSegment(raw.slice(cursor)));
  return pieces.join("");
}

// ── Markdown ────────────────────────────────────────────────────────────────

function parseBlock(markdown: string): string {
  return marked.parse(markdown, { async: false, breaks: true, gfm: true }) as string;
}

function parseInline(markdown: string): string {
  return marked.parseInline(markdown, { async: false, breaks: true, gfm: true }) as string;
}

function renderBlockText(markdown: string): string {
  const leading = markdown.match(/^\s*/)?.[0] ?? "";
  const trailing = markdown.match(/(?<!\s)\s*$/)?.[0] ?? "";
  const core = markdown.trim();
  if (!core) return markdown;

  let html = parseBlock(core);
  // A lone <p> is marked wrapping a piece of a tag-split sentence: unwrap it so
  // the sentence stays inline, unless the text was set apart by a blank line.
  const blockSeparated = /\n[^\S\n]*\n/.test(leading) || /\n[^\S\n]*\n/.test(trailing);
  const single = html.match(/^<p>([\s\S]*)<\/p>\s*$/);
  if (!blockSeparated && single && !/<\/p>\s*<p\b/i.test(html)) html = single[1];
  return `${leading}${html}${trailing}`;
}

function renderInlineText(markdown: string): string {
  const leading = markdown.match(/^\s*/)?.[0] ?? "";
  const trailing = markdown.match(/(?<!\s)\s*$/)?.[0] ?? "";
  const core = markdown.trim();
  if (!core) return markdown;
  return `${leading}${parseInline(core)}${trailing}`;
}

/** Full documents (<html>/<body>) are reduced to their <style>s + body markup. */
function normalizeDocumentHtml(html: string): string {
  if (!DOCUMENT_HTML_RE.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  const parts: string[] = [];
  for (const style of doc.head.querySelectorAll("style")) parts.push(style.outerHTML);
  const body = doc.body.innerHTML.trim();
  if (body) parts.push(body);
  return parts.length > 0 ? parts.join("\n") : html;
}

/** Apply markdown to `raw`, leaving fenced code to the markdown parser. */
function applyMarkdown(raw: string): string {
  const pieces: string[] = [];
  let cursor = 0;

  const flush = (segment: string): void => {
    if (!segment.trim()) {
      pieces.push(segment);
      return;
    }
    pieces.push(HAS_HTML_RE.test(segment) ? processMarkdownInHtml(segment, { renderBlockText, renderInlineText }) : parseBlock(segment));
  };

  FENCE_RE.lastIndex = 0;
  for (let m = FENCE_RE.exec(raw); m; m = FENCE_RE.exec(raw)) {
    flush(raw.slice(cursor, m.index));
    pieces.push(parseBlock(m[0]));
    cursor = m.index + m[0].length;
  }
  flush(raw.slice(cursor));
  return pieces.join("\n");
}

// ── CSS ─────────────────────────────────────────────────────────────────────

function sanitizeCss(css: string): string {
  return css
    .replace(/<\/style/gi, "<\\/style")
    .replace(/url\(\s*(['"]?)\s*javascript:[\s\S]*?\)/gi, "url($1about:blank)")
    .replace(/\bexpression\s*\(/gi, "x-expression(")
    .replace(/\b(?:behavior|-moz-binding)\s*:/gi, "x-blocked-property:");
}

function isAllowedImport(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl.trim());
    return url.protocol === "https:" && ALLOWED_IMPORT_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

/** Split @import (allow-listed) and @font-face out of the author CSS. */
function splitHoistedCss(css: string): { hoisted: string; rest: string } {
  const hoisted: string[] = [];

  let rest = css
    .replace(/@import\s+url\(\s*(['"]?)(.*?)\1\s*\)[^;]*;?/gi, (match, _q: string, url: string) => {
      if (isAllowedImport(url)) hoisted.push(match.trim().replace(/;?$/, ";"));
      return "";
    })
    .replace(/@import\s+(['"])(.*?)\1[^;]*;?/gi, (match, _q: string, url: string) => {
      if (isAllowedImport(url)) hoisted.push(match.trim().replace(/;?$/, ";"));
      return "";
    });

  rest = rest.replace(/@font-face\s*\{[^}]*\}/gi, (match) => {
    hoisted.push(match);
    return "";
  });

  return { hoisted: hoisted.join("\n"), rest };
}

/**
 * Re-target page-level selectors (`html`, `body`, `:root`) at a stand-in
 * element. Used when the notes are confined to the widget, where there is no
 * real <body> for card CSS such as `body { background: ... }` or
 * `body:before { position: fixed }` to hit.
 */
export function scopePageSelectors(css: string, scope: string): string {
  return css.replace(/([^{}@;]+)\{/g, (match, prelude: string) => {
    const scoped = prelude
      .replace(/:root\b/gi, scope)
      .replace(/(^|[\s,>+~(])(?:html|body)(?![\w-])/gi, `$1${scope}`);
    return scoped === prelude ? match : `${scoped}{`;
  });
}

// ── HTML ────────────────────────────────────────────────────────────────────

function isAllowedImageSrc(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (SAFE_DATA_IMAGE_RE.test(trimmed) || trimmed.startsWith("blob:")) return true;
  if (!/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(trimmed)) return true; // relative
  try {
    const url = new URL(trimmed, window.location.origin);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function sanitizeMarkup(html: string): string {
  const purify = getPurify();
  const fragment = purify.sanitize(html, {
    ADD_ATTR: (name: string) => {
      const n = name.toLowerCase();
      return n.includes("-") && !n.startsWith("data-") && !n.startsWith("aria-") && !n.includes(":");
    },
    ALLOW_DATA_ATTR: true,
    ALLOW_ARIA_ATTR: true,
    FORBID_TAGS,
    FORBID_ATTR,
    RETURN_DOM_FRAGMENT: true,
  }) as DocumentFragment;

  for (const a of fragment.querySelectorAll("a[href], area[href]")) {
    const href = a.getAttribute("href") || "";
    if (/^\s*(?:javascript|data|vbscript):/i.test(href)) {
      a.removeAttribute("href");
    } else {
      a.setAttribute("target", "_blank");
      a.setAttribute("rel", "noopener noreferrer");
    }
  }

  for (const img of fragment.querySelectorAll("img")) {
    if (!isAllowedImageSrc(img.getAttribute("src") || "")) {
      img.remove();
      continue;
    }
    img.removeAttribute("srcset");
    if (!img.hasAttribute("loading")) img.setAttribute("loading", "lazy");
  }

  const wrapper = document.createElement("div");
  wrapper.appendChild(fragment);
  return wrapper.innerHTML;
}

/**
 * Splits sanitized notes markup into ambient (position: fixed) overlay elements
 * and content elements.
 *
 * Runs completely generically against the browser's CSS cascade by evaluating
 * the markup and author CSS inside a temporary hidden container attached to
 * document.body. Elements computed with `position: fixed` (or styled inline with
 * position: fixed) are isolated into `ambientHtml` (for full-screen atmospheric
 * effects like rain, snow, mist, vignettes), while the remaining markup is
 * preserved in `contentHtml`.
 */
export function splitAmbientElements(html: string, css: string): { ambientHtml: string; contentHtml: string } {
  if (typeof document === "undefined" || !document.body || !html.trim()) {
    return { ambientHtml: "", contentHtml: html };
  }

  const temp = document.createElement("div");
  temp.style.cssText = "position: absolute !important; left: -99999px !important; top: -99999px !important; width: 0 !important; height: 0 !important; overflow: hidden !important; visibility: hidden !important;";

  const styleEl = document.createElement("style");
  styleEl.textContent = css;
  temp.appendChild(styleEl);

  const sandbox = document.createElement("div");
  sandbox.innerHTML = html;
  temp.appendChild(sandbox);

  document.body.appendChild(temp);

  const ambientNodes: HTMLElement[] = [];
  try {
    const all = Array.from(sandbox.querySelectorAll<HTMLElement>("*"));
    for (const el of all) {
      let isFixed = false;
      try {
        const computed = window.getComputedStyle(el);
        if (computed.position === "fixed") {
          isFixed = true;
        }
      } catch {
        // ignore
      }

      if (!isFixed) {
        const inline = el.getAttribute("style") || "";
        if (/\bposition\s*:\s*fixed\b/i.test(inline)) {
          isFixed = true;
        }
      }

      if (isFixed) {
        // Keep only top-level fixed elements (avoid duplicating descendants)
        if (!ambientNodes.some((existing) => existing.contains(el))) {
          ambientNodes.push(el);
        }
      }
    }

    if (ambientNodes.length === 0) {
      return { ambientHtml: "", contentHtml: html };
    }

    const ambientHtml = ambientNodes.map((el) => el.outerHTML).join("\n");
    for (const el of ambientNodes) {
      el.remove();
    }
    const contentHtml = sandbox.innerHTML;

    return { ambientHtml, contentHtml };
  } finally {
    temp.remove();
  }
}

// ── Public API ──────────────────────────────────────────────────────────────

export function renderNotes(source: string, assetMap?: Record<string, string>): RenderedNotes {
  const normalized = normalizeDocumentHtml(source.replace(/\r\n?/g, "\n"));
  const raw = resolveAssetReferences(normalized, assetMap);
  const withMarkdown = applyMarkdown(raw);

  const cssBlocks: string[] = [];
  const markup = withMarkdown.replace(STYLE_TAG_RE, (_m, css: string) => {
    const clean = sanitizeCss(css);
    if (clean.trim()) cssBlocks.push(clean);
    return "";
  });

  const { hoisted, rest } = splitHoistedCss(cssBlocks.join("\n"));
  const cleanHtml = sanitizeMarkup(markup);
  const { ambientHtml, contentHtml } = splitAmbientElements(cleanHtml, rest);

  return { html: cleanHtml, ambientHtml, contentHtml, css: rest, hoisted };
}
