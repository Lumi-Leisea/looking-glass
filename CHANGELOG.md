# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.2.1] - 2026-12-07

### Added

- **Gallery & Character Asset Image Resolution**: Creator notes can now render portable `gallery://` image references across Markdown (`![alt](gallery://ref)`), HTML (`<img src="gallery://ref">`), and CSS (`url(gallery://ref)`), as well as mapped Risu `embeded://` and `<img="...">` character assets.
- **Live Edit Invalidation**: Subscribed to `CHARACTER_EDITED` so updates to creator notes or gallery reference mappings automatically refresh cached notes.

### Changed

- **Resource-Efficient Widget Lifecycle**: Closing the widget now unmounts its internal Shadow DOM content to release decoded gallery image bitmaps and active CSS animations while retaining lightweight parsed strings in memory until a chat switch or character edit.
- **Host Version Target**: Updated `minimum_lumiverse_version` in `spindle.json` to `1.3.0`.

### Removed

- **Legacy Phone-line Handler**: Removed the redundant `phoneline` RPC handler for character notes since Looking Glass is strictly a read-only rendering widget and Creator Notes are natively editable by LumiAgent.

## [1.2.0] - 2026-10-12

### Added

- **HTML Island Markdown Pipeline**: Replaced whole-string Markdown parsing with an HTML-island tokenizer (`src/render/island-markdown.ts`) and DOMPurify sanitization (`src/render/pipeline.ts`), matching Lumiverse's `{{charCreatorNotes}}` rendering without mangling indented card HTML or custom styles.
- **Generic Ambient Overlay Handling**: Automatically detects `position: fixed` atmospheric overlays (e.g. rain, snow, vignettes) via computed styles so they stay strictly confined inside the widget in **Widget Only** mode and render across a page-level overlay in **Global** mode (including when *Always Apply Global Styles* is enabled while the widget is closed).

### Changed

- **Widget Terminology & Host Float Surface**: Migrated the floating notes surface onto `ctx.ui.createFloatWidget` and updated settings terminology from "Window Only" to **Widget Only (Isolated)**.
- **Font Rule Hoisting**: Hoisted `@font-face` and allow-listed Google Fonts `@import` rules to the document stylesheet so custom card fonts load reliably inside the widget's Shadow DOM.

### Fixed

- **Smooth Dragging & Resizing**: Tagged the resize handle with `data-spindle-float-resize-handle` and switched drag/resize interactions to pointer capture with `requestAnimationFrame` throttling, fixing resize jitter, size-persistence snapback, and desktop window drag hijacking.

## [1.1.0] - 2026-05-30

### Added

- **Phone-line Capability**: Implemented support for the phone-line protocol (on-demand RPC handler `phoneline`), exposing active character creator notes to LumiAgent.
- **Dependency Update**: Updated `lumiverse-spindle-types` in `package.json` to version `0.5.17`.

## [1.0.0] - 2026-04-25

### Added

- Initial release of Looking Glass extension.
- Floating, resizable window to view character creator notes.
- Support for inline or global style rendering from creator notes.
