import * as vscode from 'vscode';
import { PdfDocument } from './pdfDocument';
import { PdfPreview } from './pdfPreview';

export class PdfCustomProvider
  implements vscode.CustomEditorProvider<PdfDocument>, vscode.Disposable
{
  public static readonly viewType = 'pdf.preview';

  private readonly previews = new Set<PdfPreview>();
  private readonly onDidChangeEmitter = new vscode.EventEmitter<
    vscode.CustomDocumentContentChangeEvent<PdfDocument>
  >();

  public readonly onDidChangeCustomDocument = this.onDidChangeEmitter.event;

  constructor(private readonly extensionRoot: vscode.Uri) {}

  public openCustomDocument(
    uri: vscode.Uri,
    openContext: vscode.CustomDocumentOpenContext,
  ): Promise<PdfDocument> {
    return PdfDocument.create(uri, openContext.backupId, (document) => {
      this.onDidChangeEmitter.fire({ document });
    });
  }

  public async resolveCustomEditor(
    document: PdfDocument,
    webviewEditor: vscode.WebviewPanel,
  ): Promise<void> {
    const preview = new PdfPreview(
      this.extensionRoot,
      document,
      webviewEditor,
      () => vscode.commands.executeCommand('workbench.action.files.save'),
    );
    this.previews.add(preview);
    const viewRegistration = document.addView(preview);

    webviewEditor.onDidDispose(() => {
      viewRegistration.dispose();
      preview.dispose();
      this.previews.delete(preview);
    });
  }

  public saveCustomDocument(
    document: PdfDocument,
    cancellation: vscode.CancellationToken,
  ): Promise<void> {
    return document.save(document.uri, cancellation);
  }

  public saveCustomDocumentAs(
    document: PdfDocument,
    destination: vscode.Uri,
    cancellation: vscode.CancellationToken,
  ): Promise<void> {
    return document.save(destination, cancellation);
  }

  public revertCustomDocument(
    document: PdfDocument,
    cancellation: vscode.CancellationToken,
  ): Promise<void> {
    return document.revert(cancellation);
  }

  public backupCustomDocument(
    document: PdfDocument,
    context: vscode.CustomDocumentBackupContext,
    cancellation: vscode.CancellationToken,
  ): Promise<vscode.CustomDocumentBackup> {
    return document.backup(context.destination, cancellation);
  }

  public dispose(): void {
    this.onDidChangeEmitter.dispose();
    for (const preview of this.previews) {
      preview.dispose();
    }
    this.previews.clear();
  }
}
