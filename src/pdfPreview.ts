import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { Disposable } from './disposable';
import { PdfDocument, PdfDocumentView } from './pdfDocument';

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function toUint8Array(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) {
    return value;
  }
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value)) {
    return Uint8Array.from(value);
  }
  throw new TypeError('The PDF viewer returned invalid binary data.');
}

interface PendingDataRequest {
  readonly resolve: (data: Uint8Array) => void;
  readonly reject: (error: Error) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class PdfPreview extends Disposable implements PdfDocumentView {
  private ready = false;
  private requestId = 0;
  private readonly pendingData = new Map<number, PendingDataRequest>();

  constructor(
    private readonly extensionRoot: vscode.Uri,
    private readonly document: PdfDocument,
    private readonly webviewEditor: vscode.WebviewPanel,
    private readonly requestSave: () => Thenable<unknown>,
  ) {
    super();

    webviewEditor.webview.options = {
      enableScripts: true,
      localResourceRoots: [extensionRoot],
    };

    this._register(
      webviewEditor.webview.onDidReceiveMessage((message) => {
        this.handleMessage(message as Record<string, unknown>);
      }),
    );
    this._register(
      webviewEditor.onDidDispose(() => {
        this.ready = false;
      }),
    );

    webviewEditor.webview.html = this.getWebviewContents();
  }

  public get isReady(): boolean {
    return this.ready && !this.isDisposed;
  }

  public loadDocument(
    data: Uint8Array,
    preserveView: boolean,
  ): Thenable<boolean> {
    return this.webviewEditor.webview.postMessage({
      type: 'load-document',
      filename: path.posix.basename(this.document.uri.path),
      preserveView,
      data,
    });
  }

  public markSaved(): Thenable<boolean> {
    return this.webviewEditor.webview.postMessage({
      type: 'mark-saved',
    });
  }

  public requestDocumentData(): Promise<Uint8Array> {
    if (!this.isReady) {
      return Promise.reject(new Error('The PDF viewer is not ready to save.'));
    }

    const requestId = ++this.requestId;
    return new Promise<Uint8Array>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingData.delete(requestId);
        reject(new Error('Timed out while serializing the edited PDF.'));
      }, 120000);
      this.pendingData.set(requestId, { resolve, reject, timer });

      void this.webviewEditor.webview
        .postMessage({ type: 'request-document-data', requestId })
        .then((posted) => {
          if (!posted) {
            const pending = this.pendingData.get(requestId);
            if (pending) {
              clearTimeout(pending.timer);
              this.pendingData.delete(requestId);
              pending.reject(
                new Error('The PDF viewer is no longer available.'),
              );
            }
          }
        });
    });
  }

  public dispose(): void {
    for (const pending of this.pendingData.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error('The PDF viewer was closed before saving.'));
    }
    this.pendingData.clear();
    super.dispose();
  }

  private handleMessage(message: Record<string, unknown>): void {
    switch (message.type) {
      case 'ready':
        this.ready = true;
        this.document.viewReady(this);
        break;
      case 'document-edited':
        this.document.markEdited();
        break;
      case 'document-data':
        this.completeDataRequest(message);
        break;
      case 'document-data-error':
        this.failDataRequest(message);
        break;
      case 'save-request':
        void this.requestSave();
        break;
      case 'error':
        void vscode.window.showErrorMessage(
          `PDF viewer ${String(message.operation || 'error')}: ${String(
            message.message || 'Unknown error',
          )}`,
        );
        break;
    }
  }

  private completeDataRequest(message: Record<string, unknown>): void {
    const requestId = Number(message.requestId);
    const pending = this.pendingData.get(requestId);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    this.pendingData.delete(requestId);
    try {
      pending.resolve(toUint8Array(message.data).slice());
    } catch (error) {
      pending.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private failDataRequest(message: Record<string, unknown>): void {
    const requestId = Number(message.requestId);
    const pending = this.pendingData.get(requestId);
    if (!pending) {
      return;
    }
    clearTimeout(pending.timer);
    this.pendingData.delete(requestId);
    pending.reject(
      new Error(String(message.message || 'Could not save the PDF.')),
    );
  }

  private getWebviewContents(): string {
    const webview = this.webviewEditor.webview;
    const resolveAsUri = (...parts: string[]): vscode.Uri =>
      webview.asWebviewUri(vscode.Uri.joinPath(this.extensionRoot, ...parts));
    const withTrailingSlash = (uri: vscode.Uri): string =>
      `${uri.toString().replace(/\/$/, '')}/`;

    const webRoot = withTrailingSlash(resolveAsUri('lib', 'web'));
    const settings = {
      cMapUrl: withTrailingSlash(resolveAsUri('lib', 'web', 'cmaps')),
      standardFontDataUrl: withTrailingSlash(
        resolveAsUri('lib', 'web', 'standard_fonts'),
      ),
      iccUrl: withTrailingSlash(resolveAsUri('lib', 'web', 'iccs')),
      wasmUrl: withTrailingSlash(resolveAsUri('lib', 'web', 'wasm')),
      workerSrc: resolveAsUri('lib', 'build', 'pdf.worker.mjs').toString(),
      sandboxBundleSrc: resolveAsUri(
        'lib',
        'build',
        'pdf.sandbox.mjs',
      ).toString(),
      imageResourcesPath: withTrailingSlash(
        resolveAsUri('lib', 'web', 'images'),
      ),
      defaults: this.getDefaults(),
    };

    const csp = [
      "default-src 'none'",
      `script-src ${webview.cspSource} 'wasm-unsafe-eval'`,
      `worker-src ${webview.cspSource} blob:`,
      `style-src ${webview.cspSource} 'unsafe-inline'`,
      `img-src ${webview.cspSource} blob: data:`,
      'media-src blob:',
      `font-src ${webview.cspSource} data:`,
      `connect-src ${webview.cspSource} blob: data:`,
      `base-uri ${webview.cspSource}`,
      "form-action 'none'",
    ].join('; ');

    const viewerPath = vscode.Uri.joinPath(
      this.extensionRoot,
      'lib',
      'web',
      'viewer.html',
    ).fsPath;
    let html = fs.readFileSync(viewerPath, 'utf8');
    html = html.replace(
      /<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?\/>/i,
      `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(
        csp,
      )}" />`,
    );
    html = html.replace(
      '<head>',
      `<head>\n    <base href="${escapeAttribute(webRoot)}" />\n    <meta id="pdf-preview-config" data-config="${escapeAttribute(
        JSON.stringify(settings),
      )}" />`,
    );
    html = html.replace(
      '<link rel="stylesheet" href="viewer.css" />',
      `<link rel="stylesheet" href="viewer.css" />\n    <link rel="stylesheet" href="${escapeAttribute(
        resolveAsUri('lib', 'pdf.css').toString(),
      )}" />`,
    );
    html = html.replace(
      '<script src="viewer.mjs" type="module"></script>',
      '<script src="main.mjs" type="module"></script>\n  <script src="viewer.mjs" type="module"></script>',
    );
    return html;
  }

  private getDefaults(): Record<string, string | boolean> {
    const config = vscode.workspace.getConfiguration('pdf-preview');
    return {
      cursor: config.get<string>('default.cursor', 'select'),
      scale: config.get<string>('default.scale', 'auto'),
      sidebar: config.get<boolean>('default.sidebar', false),
      scrollMode: config.get<string>('default.scrollMode', 'vertical'),
      spreadMode: config.get<string>('default.spreadMode', 'none'),
    };
  }
}
