import * as path from 'path';
import * as vscode from 'vscode';
import { Disposable } from './disposable';

export interface PdfDocumentView {
  readonly isReady: boolean;
  loadDocument(data: Uint8Array, preserveView: boolean): Thenable<boolean>;
  requestDocumentData(): Promise<Uint8Array>;
  markSaved(): Thenable<boolean>;
}

export class PdfDocument extends Disposable implements vscode.CustomDocument {
  private readonly views = new Set<PdfDocumentView>();
  private data: Uint8Array;
  private dirty = false;
  private selfWriteUntil = 0;
  private externalChangeWarningVisible = false;

  private constructor(
    public readonly uri: vscode.Uri,
    initialData: Uint8Array,
    private readonly onEdit: (document: PdfDocument) => void,
  ) {
    super();
    this.data = initialData;
    this.watchResource();
  }

  public static async create(
    uri: vscode.Uri,
    backupId: string | undefined,
    onEdit: (document: PdfDocument) => void,
  ): Promise<PdfDocument> {
    const source = backupId ? vscode.Uri.parse(backupId) : uri;
    const data = await vscode.workspace.fs.readFile(source);
    return new PdfDocument(uri, data, onEdit);
  }

  public addView(view: PdfDocumentView): vscode.Disposable {
    this.views.add(view);
    if (view.isReady) {
      void view.loadDocument(this.data.slice(), false);
    }
    return new vscode.Disposable(() => this.views.delete(view));
  }

  public viewReady(view: PdfDocumentView): void {
    if (!this.views.has(view)) {
      return;
    }
    void view.loadDocument(this.data.slice(), false);
  }

  public markEdited(): void {
    if (this.dirty) {
      return;
    }
    this.dirty = true;
    this.onEdit(this);
  }

  public async save(
    destination: vscode.Uri,
    cancellation: vscode.CancellationToken,
  ): Promise<void> {
    const data = await this.getCurrentData(cancellation);
    this.throwIfCancelled(cancellation);

    this.selfWriteUntil = Date.now() + 1500;
    await vscode.workspace.fs.writeFile(destination, data);
    this.acceptSavedData(data);
  }

  public async revert(cancellation: vscode.CancellationToken): Promise<void> {
    const data = await vscode.workspace.fs.readFile(this.uri);
    this.throwIfCancelled(cancellation);

    this.data = data;
    this.dirty = false;
    await this.broadcastLoad(false);
  }

  public async backup(
    destination: vscode.Uri,
    cancellation: vscode.CancellationToken,
  ): Promise<vscode.CustomDocumentBackup> {
    const data = await this.getCurrentData(cancellation);
    this.throwIfCancelled(cancellation);
    await vscode.workspace.fs.writeFile(destination, data);

    return {
      id: destination.toString(),
      delete: async (): Promise<void> => {
        try {
          await vscode.workspace.fs.delete(destination);
        } catch (error) {
          if (!(error instanceof vscode.FileSystemError)) {
            throw error;
          }
        }
      },
    };
  }

  private async getCurrentData(
    cancellation: vscode.CancellationToken,
  ): Promise<Uint8Array> {
    if (!this.dirty) {
      return this.data.slice();
    }

    let lastError: unknown;
    for (const view of this.views) {
      if (!view.isReady) {
        continue;
      }
      this.throwIfCancelled(cancellation);
      try {
        return await view.requestDocumentData();
      } catch (error) {
        lastError = error;
      }
    }

    throw new Error(
      lastError instanceof Error
        ? `Could not obtain the edited PDF: ${lastError.message}`
        : 'Could not obtain the edited PDF from the viewer.',
    );
  }

  private acceptSavedData(data: Uint8Array): void {
    this.data = data.slice();
    this.dirty = false;
    for (const view of this.views) {
      if (view.isReady) {
        void view.markSaved();
      }
    }
  }

  private async broadcastLoad(preserveView: boolean): Promise<void> {
    await Promise.all(
      Array.from(this.views, (view) =>
        view.isReady
          ? Promise.resolve(view.loadDocument(this.data.slice(), preserveView))
          : Promise.resolve(false),
      ),
    );
  }

  private watchResource(): void {
    if (this.uri.scheme === 'untitled') {
      return;
    }

    const directory = this.uri.with({
      path: path.posix.dirname(this.uri.path),
    });
    const pattern = new vscode.RelativePattern(
      directory,
      path.posix.basename(this.uri.path),
    );
    const watcher = this._register(
      vscode.workspace.createFileSystemWatcher(pattern, true, false, false),
    );

    this._register(
      watcher.onDidChange(() => {
        void this.handleExternalChange();
      }),
    );
    this._register(
      watcher.onDidDelete(() => {
        void vscode.window.showWarningMessage(
          `The PDF “${path.posix.basename(this.uri.path)}” was deleted on disk.`,
        );
      }),
    );
  }

  private async handleExternalChange(): Promise<void> {
    if (Date.now() < this.selfWriteUntil) {
      return;
    }
    if (this.dirty) {
      if (!this.externalChangeWarningVisible) {
        this.externalChangeWarningVisible = true;
        await vscode.window.showWarningMessage(
          `The PDF “${path.posix.basename(
            this.uri.path,
          )}” changed on disk while it has unsaved highlights. Revert to load the external version, or Save As to preserve both versions.`,
        );
        this.externalChangeWarningVisible = false;
      }
      return;
    }

    try {
      this.data = await vscode.workspace.fs.readFile(this.uri);
      await this.broadcastLoad(true);
    } catch (error) {
      void vscode.window.showErrorMessage(
        `Could not reload the changed PDF: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private throwIfCancelled(cancellation: vscode.CancellationToken): void {
    if (cancellation.isCancellationRequested) {
      throw new vscode.CancellationError();
    }
  }
}
