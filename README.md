# vscode-pdf

View and annotate PDF files directly in Visual Studio Code.

![screenshot](https://user-images.githubusercontent.com/3643499/84454816-98fcd600-ac96-11ea-822c-3ae1e1599a13.gif)

## Highlight text

1. Open a PDF in VS Code.
2. Select the **Highlight** tool in the PDF toolbar.
3. Select text in the document. Use the arrow beside **Highlight** to change its color; freehand highlights also have a thickness control.
4. Press **Ctrl+S** on Windows/Linux or **Cmd+S** on macOS to write the annotations into the PDF.

The **Highlight** and **Draw** buttons activate their tools without covering the document. Their adjacent arrows open settings only when needed. The viewer also supports freehand highlights for scanned PDFs without selectable text. PDF.js' annotation editor provides undo and deletion along with its other annotation tools. VS Code's **Save**, **Save As**, **Revert File**, hot-exit backup, and external-file reload flows are supported.

> Saving rewrites the PDF with its new annotations. Keep a backup when working with important documents or use **Save As** to preserve the original.

## Requirements

- VS Code 1.95 or newer
- Local and SSH/remote workspaces are supported

This version embeds the legacy distribution of PDF.js 6.1.200. The legacy build targets the Chromium version available in supported VS Code releases while retaining PDF.js' current annotation editor.

## Development

```sh
npm install
npm run compile
npm run lint
npm test
```

Use `npm run package` to build the VSIX.

### Upgrade PDF.js

1. Download the latest **Prebuilt (older browsers)** distribution from the [PDF.js releases page](https://github.com/mozilla/pdf.js/releases).
2. Replace `lib/build` and `lib/web` with the corresponding directories from the archive.
3. Preserve the extension integration file at `lib/web/main.mjs` and the VS Code overrides in `lib/pdf.css`.
4. Remove the sample PDF if the distribution includes one.
5. Update the version documented above, then compile, lint, test, and package the extension.

The stock `viewer.html` is loaded at runtime and adapted by `src/pdfPreview.ts`; it no longer has to be copied into a TypeScript template.

## Change log

See [CHANGELOG.md](CHANGELOG.md).

## License

See [LICENSE](LICENSE). The vendored PDF.js distribution retains its own license files under `lib`.
