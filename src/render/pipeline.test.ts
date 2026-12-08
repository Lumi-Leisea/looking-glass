import { describe, expect, test } from "bun:test";
import { resolveAssetReferences } from "./pipeline";

describe("resolveAssetReferences", () => {
  const assetMap = {
    "gallery://image-1": "local-image-1",
    "gallery://beach-reunion": "img with space/slash",
    "banner.webp": "risu-banner-id",
    "portrait": "risu-portrait-id",
  };

  test("resolves Markdown gallery:// references including optional titles and escaped brackets", () => {
    const input = [
      "![Gallery image](gallery://image-1)",
      '![A \\[scene\\]](gallery://beach-reunion "Beach title")',
      "![Unmapped](gallery://missing)",
    ].join("\n");

    const resolved = resolveAssetReferences(input, assetMap);
    expect(resolved).toContain("![Gallery image](/api/v1/images/local-image-1)");
    expect(resolved).toContain('![A \\[scene\\]](/api/v1/images/img%20with%20space%2Fslash "Beach title")');
    expect(resolved).toContain("![Unmapped](gallery://missing)");
  });

  test("resolves HTML <img> gallery:// references while preserving attributes", () => {
    const input = [
      '<div class="frame"><img class="hero" src="gallery://beach-reunion" style="width:50%;border-radius:8px" data-slot="1"></div>',
      "<img src='gallery://image-1' alt='Single quotes'>",
      "<img src=gallery://image-1 class='unquoted'>",
      "<img src='gallery://unknown' class='keep'>",
    ].join("\n");

    const resolved = resolveAssetReferences(input, assetMap);
    expect(resolved).toContain('<img class="hero" src="/api/v1/images/img%20with%20space%2Fslash" style="width:50%;border-radius:8px" data-slot="1">');
    expect(resolved).toContain("<img src='/api/v1/images/local-image-1' alt='Single quotes'>");
    expect(resolved).toContain('<img src="/api/v1/images/local-image-1" class=\'unquoted\'>');
    expect(resolved).toContain("<img src='gallery://unknown' class='keep'>");
  });

  test("resolves CSS url(gallery://...) in <style> blocks and inline style attributes", () => {
    const input = '<style>.hero { background-image: url("gallery://beach-reunion"); }</style><div style="background:url(gallery://image-1)"></div>';
    const resolved = resolveAssetReferences(input, assetMap);
    expect(resolved).toBe(
      '<style>.hero { background-image: url(/api/v1/images/img%20with%20space%2Fslash); }</style><div style="background:url(/api/v1/images/local-image-1)"></div>',
    );
  });

  test("resolves Risu <img=\"...\"> and embeded:// asset references", () => {
    const input = '<img="banner.webp">\n![Portrait](embeded://assets/portrait.png)';
    const resolved = resolveAssetReferences(input, assetMap);
    expect(resolved).toContain("![banner.webp](/api/v1/images/risu-banner-id)");
    expect(resolved).toContain("![Portrait](/api/v1/images/risu-portrait-id)");
  });

  test("does not rewrite fenced code blocks", () => {
    const input = "```md\n![Gallery image](gallery://image-1)\n<img src=\"gallery://image-1\">\n```";
    expect(resolveAssetReferences(input, assetMap)).toBe(input);
  });
});
